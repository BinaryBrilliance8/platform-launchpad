package main

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
)

func TestStrictEncoding(t *testing.T) {
	for _, raw := range []string{
		`{"input":"x","input":"y","steps":[]}`, `{"Input":"bad","steps":[]}`,
		`{"input":"ok","steps":[{"op":"json","op":"lower"}]}`, `{"steps":[]}`,
		`{"input":"x","steps":[{"op":"json","work_ms":null}]}`, `{"input":"x","steps":null}`,
		`{"input":"x","steps":[]} {}`, `{"input":"x","steps":[],"extra":1}`,
	} {
		if _, e := strictPlan([]byte(raw)); e == nil {
			t.Fatalf("accepted %s", raw)
		}
	}
	if _, e := strictPlan([]byte(`{"input":" Hi ","steps":[{"op":"trim"},{"op":"lower","work_ms":20}]}`)); e != nil {
		t.Fatal(e)
	}
}
func TestOps(t *testing.T) {
	tests := [][3]string{{"compact", " a \n b ", "a b"}, {"word_count", "α  β", "2"}, {"json", `{ "v" : 3 }`, `{"v":3}`}, {"trim", "  x ", "x"}, {"lower", "AbC", "abc"}, {"sha256", "", "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"}}
	for _, row := range tests {
		if v, e := transform(row[0], row[1]); e != nil || v != row[2] {
			t.Fatalf("%s: %q %v", row[0], v, e)
		}
	}
	if _, e := transform("json", "{"); e == nil {
		t.Fatal("invalid input")
	}
	if backoff(1) != 100 || backoff(2) != 200 || backoff(3) != 400 || backoff(100) != 3200 {
		t.Fatal("bad backoff")
	}
}
func TestAuthAndLimit(t *testing.T) {
	token := strings.Repeat("a", 32)
	h := (&Store{}).Handler(token)
	for _, tc := range []struct {
		token, body string
		expected    int
	}{{"invalid", "{}", 401}, {token, "bad", 400}, {token, strings.Repeat("x", 65537), 413}} {
		req := httptest.NewRequest(http.MethodPost, "/v1/workflows", strings.NewReader(tc.body))
		req.Header.Set("Authorization", "Bearer "+tc.token)
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Idempotency-Key", "test")
		rr := httptest.NewRecorder()
		h.ServeHTTP(rr, req)
		if rr.Code != tc.expected {
			t.Fatal(rr.Code)
		}
	}
}
func testStore(t *testing.T) *Store {
	t.Helper()
	if os.Getenv("DATABASE_URL") == "" {
		t.Skip("integration test requires DATABASE_URL")
	}
	namespace := "flowtest_" + randomID()
	s, e := Open(context.Background(), os.Getenv("DATABASE_URL"), namespace, 3*time.Second)
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(func() {
		defer s.db.Close()
		if _, e = s.db.Exec(context.Background(), "DROP SCHEMA "+namespace+" CASCADE"); e != nil {
			t.Error(e)
		}
	})
	return s
}
func must(t *testing.T, e error) {
	t.Helper()
	if e != nil {
		t.Fatal(e)
	}
}
func TestConcurrentIdempotency(t *testing.T) {
	s := testStore(t)
	ctx := context.Background()
	var wg sync.WaitGroup
	requests := make(chan int64, 24)
	insertions := make(chan bool, 24)
	for i := 0; i < 24; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			id, fresh, e := s.Submit(ctx, "same", Plan{"hi", []Spec{{"trim", 0}}})
			if e != nil {
				t.Error(e)
				return
			}
			requests <- id
			insertions <- fresh
		}()
	}
	wg.Wait()
	close(requests)
	close(insertions)
	fresh := 0
	for ok := range insertions {
		if ok {
			fresh++
		}
	}
	if fresh != 1 {
		t.Fatal("fresh inserts", fresh)
	}
	var expected int64
	for id := range requests {
		if expected != 0 && id != expected {
			t.Fatal("different IDs")
		}
		expected = id
	}
	if _, _, e := s.Submit(ctx, "same", Plan{"other", []Spec{{"trim", 0}}}); !errors.Is(e, ErrConflict) {
		t.Fatal(e)
	}
}
func TestExclusiveClaimsAndChaining(t *testing.T) {
	s := testStore(t)
	ctx := context.Background()
	id, _, e := s.Submit(ctx, "job", Plan{"  Hi  ", []Spec{{"trim", 0}, {"lower", 0}}})
	must(t, e)
	var wg sync.WaitGroup
	leases := make(chan Lease, 12)
	for i := 0; i < 12; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			l, e := s.Claim(ctx, fmt.Sprint(i))
			if e == nil {
				leases <- l
			} else if !errors.Is(e, pgx.ErrNoRows) {
				t.Error(e)
			}
		}(i)
	}
	wg.Wait()
	close(leases)
	if len(leases) != 1 {
		t.Fatalf("claims=%d", len(leases))
	}
	l := <-leases
	must(t, s.execute(ctx, l))
	if s.Finish(ctx, l, "late", nil) != ErrFenced {
		t.Fatal("duplicate completion accepted")
	}
	next, e := s.Claim(ctx, "second")
	must(t, e)
	if next.Seq != 1 || next.Input != "Hi" {
		t.Fatalf("%+v", next)
	}
	must(t, s.execute(ctx, next))
	var result string
	must(t, s.db.QueryRow(ctx, "SELECT value FROM receipts WHERE workflow_id=$1", id).Scan(&result))
	if result != "hi" {
		t.Fatal(result)
	}
}
func TestStaleFencesAndExhaustedCrash(t *testing.T) {
	s := testStore(t)
	ctx := context.Background()
	id, _, e := s.Submit(ctx, "job", Plan{"x", []Spec{{"trim", 0}}})
	must(t, e)
	var stale Lease
	for attempt := 1; attempt <= maxAttempts; attempt++ {
		l, e := s.Claim(ctx, "same-worker")
		must(t, e)
		if attempt > 1 && s.Finish(ctx, stale, "wrong", nil) != ErrFenced {
			t.Fatal("stale completion")
		}
		must(t, s.Heartbeat(ctx, l))
		_, e = s.db.Exec(ctx, "UPDATE steps SET expires_at=clock_timestamp()-interval '1 second'")
		must(t, e)
		if s.Heartbeat(ctx, l) != ErrFenced {
			t.Fatal("revived expired lease")
		}
		stale = l
	}
	must(t, s.Reap(ctx))
	must(t, s.Redrive(ctx, id))
	if e = s.Redrive(ctx, id); e != ErrNotDead {
		t.Fatal(e)
	}
	claimed, e := s.Claim(ctx, "same-worker")
	must(t, e)
	if claimed.Generation != maxAttempts+1 || claimed.Attempt != 1 {
		t.Fatal("generation reset")
	}
	if s.Finish(ctx, stale, "wrong", nil) != ErrFenced {
		t.Fatal("stale retry")
	}
	must(t, s.execute(ctx, claimed))
}

func TestBackoffAndDLQ(t *testing.T) {
	s := testStore(t)
	ctx := context.Background()
	id, _, e := s.Submit(ctx, "poison", Plan{"{", []Spec{{"json", 0}, {"trim", 0}}})
	must(t, e)
	for i := 1; i <= maxAttempts; i++ {
		start := time.Now()
		l, e := s.Claim(ctx, "A")
		must(t, e)
		must(t, s.execute(ctx, l))
		if i < maxAttempts {
			var delay float64
			must(t, s.db.QueryRow(ctx, "SELECT extract(epoch FROM s.available_at-a.claimed_at)*1000 FROM steps s JOIN attempts a USING(workflow_id,seq,generation) WHERE s.seq=0").Scan(&delay))
			if delay < float64(backoff(i)) {
				t.Fatalf("early retry after %f ms; %v", delay, time.Since(start))
			}
			_, e = s.db.Exec(ctx, "UPDATE steps SET available_at=clock_timestamp() WHERE state='ready'")
			must(t, e)
		}
	}
	var state string
	must(t, s.db.QueryRow(ctx, "SELECT state FROM workflows WHERE id=$1", id).Scan(&state))
	if state != "dead" {
		t.Fatal(state)
	}
	if _, e = s.Claim(ctx, "B"); !errors.Is(e, pgx.ErrNoRows) {
		t.Fatal("claimed blocked child")
	}
}

func TestJoinWhileProducerHoldsLocks(t *testing.T) {
	s := testStore(t)
	ctx := context.Background()
	tx, err := s.db.Begin(ctx)
	must(t, err)
	defer tx.Rollback(ctx)
	var ns string
	must(t, tx.QueryRow(ctx, "SELECT current_schema()").Scan(&ns))
	_, err = tx.Exec(ctx, "LOCK TABLE workflows, steps IN ROW EXCLUSIVE MODE")
	must(t, err)
	deadline, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	joined, err := Open(deadline, os.Getenv("DATABASE_URL"), ns, 3*time.Second)
	must(t, err)
	joined.db.Close()
}

func TestReclaimPriorityAndLockedHead(t *testing.T) {
	s := testStore(t)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	plan := Plan{"x", []Spec{{"trim", 0}}}
	old, _, err := s.Submit(ctx, "old", plan)
	must(t, err)
	_, err = s.Claim(ctx, "crashed")
	must(t, err)
	ready, _, err := s.Submit(ctx, "ready", plan)
	must(t, err)
	_, _, err = s.Submit(ctx, "spare", plan)
	must(t, err)
	_, err = s.db.Exec(ctx, "UPDATE steps SET expires_at=clock_timestamp()-interval '1 second' WHERE workflow_id=$1", old)
	must(t, err)
	// Lock from an independent connection must not block fresh work.
	tx, err := s.db.Begin(ctx)
	must(t, err)
	defer tx.Rollback(context.Background())
	_, err = tx.Exec(ctx, "SELECT 1 FROM steps WHERE workflow_id=$1 FOR UPDATE", old)
	must(t, err)
	l, err := s.Claim(ctx, "a")
	must(t, err)
	if l.Workflow != ready {
		t.Fatalf("expected unlocked ready step, got %+v", l)
	}
	must(t, tx.Rollback(ctx))
	recovered, err := s.Claim(ctx, "b")
	must(t, err)
	if recovered.Workflow != old || recovered.Generation != 2 {
		t.Fatalf("expected expired first, got %+v", recovered)
	}
	var remaining int
	must(t, s.db.QueryRow(ctx, "SELECT count(*) FROM steps WHERE state='ready'").Scan(&remaining))
	if remaining != 1 {
		t.Fatal("one claim must not acquire both rows")
	}
}
