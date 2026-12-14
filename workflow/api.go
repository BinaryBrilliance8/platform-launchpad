package main

import (
	"bytes"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"github.com/jackc/pgx/v5/pgconn"
	"io"
	"log"
	"net/http"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
)

func writeJSON(w http.ResponseWriter, status int, data any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(data)
}
func reject(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, map[string]string{"error": message})
}
func number(r *http.Request) (int64, bool) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	return id, err == nil && id > 0
}

// Reject ambiguous submissions before canonicalizing their idempotency digest.
func strictPlan(data []byte) (Plan, error) {
	var p Plan
	if !utf8.Valid(data) {
		return p, ErrInvalid
	}
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&p); err != nil || decoder.Decode(&struct{}{}) != io.EOF {
		return p, ErrInvalid
	}
	d := json.NewDecoder(bytes.NewReader(data))
	var fields map[string]bool
	for {
		token, e := d.Token()
		if e == io.EOF {
			break
		}
		if e != nil {
			return p, ErrInvalid
		}
		if token == json.Delim('{') {
			if fields != nil {
				return p, ErrInvalid
			}
			fields = map[string]bool{}
			for d.More() {
				key, _ := d.Token()
				name, ok := key.(string)
				if !ok || fields[name] || (name != "steps" && name != "input") {
					return p, ErrInvalid
				}
				fields[name] = true
				var raw json.RawMessage
				if d.Decode(&raw) != nil || string(raw) == "null" {
					return p, ErrInvalid
				}
				if name == "steps" {
					var items []json.RawMessage
					if json.Unmarshal(raw, &items) != nil {
						return p, ErrInvalid
					}
					for _, item := range items {
						step := json.NewDecoder(bytes.NewReader(item))
						if open, err := step.Token(); err != nil || open != json.Delim('{') {
							return p, ErrInvalid
						}
						names := map[string]bool{}
						for step.More() {
							k, _ := step.Token()
							n, _ := k.(string)
							if names[n] || (n != "op" && n != "work_ms") {
								return p, ErrInvalid
							}
							names[n] = true
							if val, err := step.Token(); err != nil || val == nil {
								return p, ErrInvalid
							}
						}
					}
				}
			}
		}
	}
	if !fields["input"] || !fields["steps"] {
		return p, ErrInvalid
	}
	return p, nil
}

func (s *Store) Handler(token string) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		if s.db.Ping(r.Context()) != nil {
			reject(w, 503, "database unavailable")
			return
		}
		writeJSON(w, 200, map[string]bool{"ready": true})
	})
	mux.HandleFunc("POST /v1/workflows", func(w http.ResponseWriter, r *http.Request) {
		if strings.TrimSpace(strings.ToLower(strings.SplitN(r.Header.Get("Content-Type"), ";", 2)[0])) != "application/json" {
			reject(w, 415, "application/json required")
			return
		}
		if len(r.Header.Values("Idempotency-Key")) != 1 {
			reject(w, 400, "one Idempotency-Key required")
			return
		}
		data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 65536))
		if err != nil {
			reject(w, 413, "cannot read body within 64 KiB")
			return
		}
		p, err := strictPlan(data)
		if err != nil {
			reject(w, 400, "invalid workflow document")
			return
		}
		id, fresh, err := s.Submit(r.Context(), r.Header.Get("Idempotency-Key"), p)
		switch {
		case errors.Is(err, ErrConflict):
			reject(w, 409, "idempotency conflict")
			return
		case errors.Is(err, ErrInvalid):
			reject(w, 400, "invalid workflow or idempotency key")
			return
		case err != nil:
			var dbErr *pgconn.PgError
			if errors.As(err, &dbErr) {
				log.Printf("admission unavailable sqlstate=%s", dbErr.Code)
			} else {
				log.Printf("admission unavailable type=%T", err)
			}
			reject(w, 503, "unknown outcome, retry same idempotency key")
			return
		}
		code := 200
		if fresh {
			code = 202
		}
		writeJSON(w, code, map[string]any{"id": id, "inserted": fresh})
	})
	mux.HandleFunc("GET /v1/workflows/{id}", func(w http.ResponseWriter, r *http.Request) {
		id, ok := number(r)
		if !ok {
			reject(w, 400, "invalid ID")
			return
		}
		var body json.RawMessage
		err := s.db.QueryRow(r.Context(), `SELECT jsonb_build_object('id',w.id,'state',w.state,'result',r.value,
    'created_at',w.created_at,'finished_at',w.finished_at,'steps',(
      SELECT jsonb_agg(jsonb_build_object('seq',seq,'op',operation,'state',state,'attempts',attempts,
       'generation',generation,'error',error,'expires_at',expires_at) ORDER BY seq) FROM steps WHERE workflow_id=w.id))
    FROM workflows w LEFT JOIN receipts r ON r.workflow_id=w.id WHERE w.id=$1`, id).Scan(&body)
		if errors.Is(err, pgx.ErrNoRows) {
			reject(w, 404, "not found")
			return
		}
		if err != nil {
			reject(w, 503, "database unavailable")
			return
		}
		writeJSON(w, 200, body)
	})
	mux.HandleFunc("GET /v1/dlq", func(w http.ResponseWriter, r *http.Request) {
		var after int64
		if raw := r.URL.Query().Get("after"); raw != "" {
			var err error
			after, err = strconv.ParseInt(raw, 10, 64)
			if err != nil || after < 0 {
				reject(w, 400, "invalid cursor")
				return
			}
		}
		var ids []int64
		err := s.db.QueryRow(r.Context(), "SELECT ARRAY(SELECT id FROM workflows WHERE state='dead' AND id>$1 ORDER BY id LIMIT 100)", after).Scan(&ids)
		if err != nil {
			reject(w, 503, "database unavailable")
			return
		}
		writeJSON(w, 200, ids)
	})
	mux.HandleFunc("POST /v1/workflows/{id}/redrive", func(w http.ResponseWriter, r *http.Request) {
		id, ok := number(r)
		if !ok {
			reject(w, 400, "invalid ID")
			return
		}
		err := s.Redrive(r.Context(), id)
		if errors.Is(err, ErrNotDead) {
			reject(w, 409, "not dead")
			return
		}
		if err != nil {
			reject(w, 503, "unknown outcome, inspect state")
			return
		}
		writeJSON(w, 202, map[string]int64{"id": id})
	})
	mux.HandleFunc("GET /v1/stats", func(w http.ResponseWriter, r *http.Request) {
		var body json.RawMessage
		err := s.db.QueryRow(r.Context(), `SELECT jsonb_build_object(
  'running',count(*) FILTER(WHERE state='running'),'done',count(*) FILTER(WHERE state='done'),
  'dead',count(*) FILTER(WHERE state='dead'),'expired_leases',
  (SELECT count(*) FROM steps WHERE state='leased' AND expires_at<=statement_timestamp())) FROM workflows`).Scan(&body)
		if err != nil {
			reject(w, 503, "database unavailable")
			return
		}
		writeJSON(w, 200, body)
	})
	slots := make(chan struct{}, 128)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/healthz" && (len(token) < 32 || len(r.Header.Values("Authorization")) != 1 ||
			subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), []byte("Bearer "+token)) != 1) {
			reject(w, 401, "bearer token required")
			return
		}
		select {
		case slots <- struct{}{}:
			defer func() { <-slots }()
		default:
			reject(w, 503, "overloaded")
			return
		}
		mux.ServeHTTP(w, r)
	})
}
