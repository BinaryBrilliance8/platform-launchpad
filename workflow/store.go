package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"regexp"
	"time"
)

//go:embed schema.sql
var schema string
var validSchema = regexp.MustCompile("^[a-z][a-z0-9_]{0,47}$")
var validKey = regexp.MustCompile("^[a-zA-Z0-9_.:-]{1,128}$")
var ErrConflict = errors.New("key already used for a different submission")
var ErrFenced = errors.New("lease no longer current")
var ErrInvalid = errors.New("invalid workflow")
var ErrNotDead = errors.New("workflow is not dead")

const maxAttempts = 4

type Store struct {
	db    *pgxpool.Pool
	Lease time.Duration
}
type Spec struct {
	Operation string `json:"op"`
	WorkMS    int    `json:"work_ms,omitempty"`
}
type Plan struct {
	Input string `json:"input"`
	Steps []Spec `json:"steps"`
}
type Lease struct {
	Workflow     int64
	Seq          int
	Generation   int64
	Attempt      int
	Owner, Input string
	Spec
}

func Open(ctx context.Context, url, namespace string, lease time.Duration) (*Store, error) {
	if url == "" || !validSchema.MatchString(namespace) || lease < 300*time.Millisecond || lease > 5*time.Minute {
		return nil, errors.New("invalid DATABASE_URL, FLOW_SCHEMA or LEASE_MS")
	}
	config, err := pgxpool.ParseConfig(url)
	if err != nil {
		return nil, errors.New("invalid DATABASE_URL")
	}
	config.MaxConns = 16
	config.ConnConfig.RuntimeParams["search_path"] = pgx.Identifier{namespace}.Sanitize()
	config.ConnConfig.RuntimeParams["statement_timeout"] = "10000"
	config.ConnConfig.ConnectTimeout = 5 * time.Second
	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		return nil, err
	}
	store := &Store{pool, lease}
	err = store.transaction(ctx, func(tx pgx.Tx) error {
		// Serializing DDL avoids concurrent implicit type creation on a fresh database.
		if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(723415381)"); err != nil {
			return err
		}
		// CREATE INDEX IF NOT EXISTS still takes a table lock on PostgreSQL.
		// Never run bootstrap DDL against an already initialized, live queue.
		var initialized bool
		if err := tx.QueryRow(ctx, "SELECT to_regclass($1) IS NOT NULL",
			pgx.Identifier{namespace, "flow_schema_v1"}.Sanitize()).Scan(&initialized); err != nil {
			return err
		}
		if initialized {
			return nil
		}
		if _, err := tx.Exec(ctx, "CREATE SCHEMA IF NOT EXISTS "+pgx.Identifier{namespace}.Sanitize()); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, schema)
		return err
	})
	if err != nil {
		pool.Close()
		return nil, fmt.Errorf("schema initialization: %w", err)
	}
	return store, nil
}

func (s *Store) transaction(ctx context.Context, fn func(pgx.Tx) error) error {
	return pgx.BeginFunc(ctx, s.db, fn)
}

func (s *Store) Submit(ctx context.Context, key string, p Plan) (id int64, fresh bool, err error) {
	if !validKey.MatchString(key) || len(p.Input) > 16384 || bytes.IndexByte([]byte(p.Input), 0) >= 0 || len(p.Steps) < 1 || len(p.Steps) > 32 {
		return 0, false, ErrInvalid
	}
	for _, step := range p.Steps {
		switch step.Operation {
		case "trim", "compact", "lower", "sha256", "word_count", "json":
		default:
			return 0, false, ErrInvalid
		}
		if step.WorkMS < 0 || step.WorkMS > 10000 {
			return 0, false, ErrInvalid
		}
	}
	data, err := json.Marshal(p)
	if err != nil {
		return 0, false, err
	}
	digest := sha256.Sum256(data)
	err = s.transaction(ctx, func(tx pgx.Tx) error {
		e := tx.QueryRow(ctx, "INSERT INTO workflows(request_key,digest,state) VALUES($1,$2,'running') ON CONFLICT(request_key) DO NOTHING RETURNING id", key, digest[:]).Scan(&id)
		if errors.Is(e, pgx.ErrNoRows) {
			var actual []byte
			if e = tx.QueryRow(ctx, "SELECT id,digest FROM workflows WHERE request_key=$1", key).Scan(&id, &actual); e != nil {
				return e
			}
			if !bytes.Equal(actual, digest[:]) {
				return ErrConflict
			}
			return nil
		}
		if e != nil {
			return e
		}
		fresh = true
		batch := &pgx.Batch{}
		for i, step := range p.Steps {
			batch.Queue(`INSERT INTO steps(workflow_id,seq,operation,work_ms,input,state,available_at)
      VALUES ($1,$2,$3,$4,CASE WHEN $2::integer=0 THEN $5::text END,
      CASE WHEN $2::integer=0 THEN 'ready' ELSE 'blocked' END,
      CASE WHEN $2::integer=0 THEN clock_timestamp() END)`, id, i, step.Operation, step.WorkMS, p.Input)
		}
		return tx.SendBatch(ctx, batch).Close()
	})
	return
}

// Claim and attempt log are inseparable. Expired jobs are considered first.
// No row lock survives the statement. Workers execute outside transactions.
func (s *Store) Claim(ctx context.Context, owner string) (Lease, error) {
	var l Lease
	l.Owner = owner
	err := s.db.QueryRow(ctx, `WITH expired AS MATERIALIZED (
   SELECT workflow_id,seq,state,expires_at FROM steps
   WHERE state='leased' AND expires_at<=statement_timestamp() AND attempts<$3
   ORDER BY expires_at,workflow_id,seq
   LIMIT 1 FOR UPDATE SKIP LOCKED
 ), ready AS MATERIALIZED (
   SELECT workflow_id,seq,state,expires_at FROM steps
   WHERE state='ready' AND available_at<=statement_timestamp()
     AND NOT EXISTS (SELECT 1 FROM expired)
   ORDER BY available_at,workflow_id,seq
   LIMIT 1 FOR UPDATE SKIP LOCKED
 ), next AS (
   SELECT * FROM expired UNION ALL SELECT * FROM ready
 ), taken AS (
   UPDATE steps s SET state='leased', owner=$1, expires_at=clock_timestamp()+$2::bigint*interval '1 millisecond',
       generation=s.generation+1, attempts=s.attempts+1,
       available_at=CASE WHEN n.state='leased' THEN n.expires_at ELSE s.available_at END
     FROM next n WHERE s.workflow_id=n.workflow_id AND s.seq=n.seq
     RETURNING s.*,n.state AS previous
 ), lost AS (
   UPDATE attempts a SET outcome='lost' FROM taken t
    WHERE t.previous='leased' AND a.workflow_id=t.workflow_id AND a.seq=t.seq AND a.generation=t.generation-1
 ), logged AS (
   INSERT INTO attempts(workflow_id,seq,generation,owner,available_at)
   SELECT workflow_id,seq,generation,owner,available_at FROM taken
 )
 SELECT workflow_id,seq,generation,attempts,input,operation,work_ms FROM taken`, owner, s.Lease.Milliseconds(), maxAttempts).Scan(&l.Workflow, &l.Seq, &l.Generation, &l.Attempt, &l.Input, &l.Operation, &l.WorkMS)
	return l, err
}

// A crash on the last allowed attempt must not leave the workflow leased forever.
func (s *Store) Reap(ctx context.Context) error {
	_, err := s.db.Exec(ctx, `WITH victims AS (
   SELECT workflow_id,seq FROM steps WHERE state='leased' AND attempts>=$1 AND expires_at<=statement_timestamp()
   ORDER BY expires_at LIMIT 32 FOR UPDATE SKIP LOCKED
 ), expired AS (
   UPDATE steps s SET state='dead',owner=NULL,expires_at=NULL,error='lease expired at retry limit'
   FROM victims v WHERE (v.workflow_id,v.seq)=(s.workflow_id,s.seq) RETURNING s.workflow_id,s.seq,s.generation
 ), closed AS (
   UPDATE attempts a SET outcome='dead' FROM expired e
   WHERE (a.workflow_id,a.seq,a.generation)=(e.workflow_id,e.seq,e.generation)
 )
 UPDATE workflows w SET state='dead',finished_at=clock_timestamp() FROM expired e WHERE e.workflow_id=w.id`, maxAttempts)
	return err
}

func (s *Store) Heartbeat(ctx context.Context, l Lease) error {
	tag, err := s.db.Exec(ctx, `WITH extended AS (
  UPDATE steps SET expires_at=clock_timestamp()+$5::bigint*interval '1 millisecond'
  WHERE workflow_id=$1 AND seq=$2 AND generation=$3 AND owner=$4 AND state='leased' AND expires_at>clock_timestamp()
  RETURNING workflow_id,seq,generation
 ) UPDATE attempts a SET heartbeats=heartbeats+1 FROM extended e
 WHERE (a.workflow_id,a.seq,a.generation)=(e.workflow_id,e.seq,e.generation)`, l.Workflow, l.Seq, l.Generation, l.Owner, s.Lease.Milliseconds())
	if err == nil && tag.RowsAffected() != 1 {
		return ErrFenced
	}
	return err
}

func backoff(attempt int) int64 { return 100 << min(5, max(0, attempt-1)) }

func (s *Store) Finish(ctx context.Context, l Lease, output string, failure error) error {
	return s.transaction(ctx, func(tx pgx.Tx) error {
		state, outcome := "done", "done"
		var message *string
		if failure != nil {
			msg := failure.Error()
			message = &msg
			state, outcome = "ready", "retry"
			if l.Attempt >= maxAttempts {
				state, outcome = "dead", "dead"
			}
		}
		// Compare the entire fence inside the mutation. Stale attempts cannot unblock children.
		tag, err := tx.Exec(ctx, `UPDATE steps SET state=$5,owner=NULL,expires_at=NULL,error=$6,
     available_at=CASE WHEN $5::text='ready' THEN clock_timestamp()+$7::bigint*interval '1 millisecond' ELSE available_at END
     WHERE workflow_id=$1 AND seq=$2 AND generation=$3 AND owner=$4 AND state='leased' AND expires_at>clock_timestamp()`,
			l.Workflow, l.Seq, l.Generation, l.Owner, state, message, backoff(l.Attempt))
		if err != nil {
			return err
		}
		if tag.RowsAffected() != 1 {
			return ErrFenced
		}
		_, err = tx.Exec(ctx, "UPDATE attempts SET outcome=$4 WHERE workflow_id=$1 AND seq=$2 AND generation=$3", l.Workflow, l.Seq, l.Generation, outcome)
		if err != nil {
			return err
		}
		switch state {
		case "ready":
			return nil
		case "dead":
			_, err = tx.Exec(ctx, "UPDATE workflows SET state='dead',finished_at=clock_timestamp() WHERE id=$1", l.Workflow)
			return err
		}
		tag, err = tx.Exec(ctx, `UPDATE steps SET state='ready',input=$3,available_at=clock_timestamp()
   WHERE workflow_id=$1 AND seq=$2 AND state='blocked'`, l.Workflow, l.Seq+1, output)
		if err != nil || tag.RowsAffected() == 1 {
			return err
		}
		if _, err = tx.Exec(ctx, "INSERT INTO receipts VALUES($1,$2)", l.Workflow, output); err != nil {
			return err
		}
		_, err = tx.Exec(ctx, "UPDATE workflows SET state='done',finished_at=clock_timestamp() WHERE id=$1", l.Workflow)
		return err
	})
}

func (s *Store) Redrive(ctx context.Context, id int64) error {
	return s.transaction(ctx, func(tx pgx.Tx) error {
		// Preserve the generation and attempt ledger. Reset only this retry window.
		tag, err := tx.Exec(ctx, "UPDATE steps SET state='ready',attempts=0,error=NULL,available_at=clock_timestamp() WHERE workflow_id=$1 AND state='dead'", id)
		if err != nil {
			return err
		}
		if tag.RowsAffected() != 1 {
			return ErrNotDead
		}
		_, err = tx.Exec(ctx, "UPDATE workflows SET state='running',finished_at=NULL WHERE id=$1", id)
		return err
	})
}
