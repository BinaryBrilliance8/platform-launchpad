package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/exec"
	"runtime"
	"strconv"
	"sync"
	"sync/atomic"
	"time"
)

type receipt struct {
	ID       int64 `json:"id"`
	Inserted bool  `json:"inserted"`
}

func post(ctx context.Context, client *http.Client, url, token, key string, p Plan) (receipt, error) {
	body, _ := json.Marshal(p)
	req, err := http.NewRequestWithContext(ctx, "POST", url+"/v1/workflows", bytes.NewReader(body))
	if err != nil {
		return receipt{}, err
	}
	req.Header.Set("Idempotency-Key", key)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := client.Do(req)
	if err != nil {
		return receipt{}, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 && resp.StatusCode != 202 {
		return receipt{}, fmt.Errorf("admission HTTP %d", resp.StatusCode)
	}
	var ack receipt
	if err = json.NewDecoder(resp.Body).Decode(&ack); err != nil {
		return receipt{}, err
	}
	if (resp.StatusCode == 202) != ack.Inserted || ack.ID <= 0 {
		return receipt{}, errors.New("invalid ack")
	}
	return ack, nil
}
func startWorker(ctx context.Context, schema string, slots int) (*exec.Cmd, error) {
	bin, err := os.Executable()
	if err != nil {
		return nil, err
	}
	cmd := exec.CommandContext(ctx, bin, "worker")
	cmd.Env = append(os.Environ(), "FLOW_SCHEMA="+schema, "LEASE_MS=900", "SLOTS="+strconv.Itoa(slots))
	cmd.Stderr = os.Stderr
	return cmd, cmd.Start()
}

func (s *Store) until(ctx context.Context, query string) error {
	for {
		var ok bool
		err := s.db.QueryRow(ctx, query).Scan(&ok)
		if err != nil || ok {
			return err
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(10 * time.Millisecond):
		}
	}
}

func benchmark(parent context.Context, url string) error {
	n, _ := strconv.Atoi(env("JOBS", "1000"))
	if n < 32 || n > 50000 {
		return errors.New("JOBS must be 32..50000")
	}
	ctx, cancel := context.WithTimeout(parent, 10*time.Minute)
	defer cancel()
	ns := "flowtest_" + randomID()
	store, err := Open(ctx, url, ns, 900*time.Millisecond)
	if err != nil {
		return err
	}
	defer store.db.Close()
	defer store.db.Exec(context.Background(), "DROP SCHEMA "+ns+" CASCADE")
	token := randomID() + randomID()
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return err
	}
	srv := server(store.Handler(token))
	go srv.Serve(listener)
	defer srv.Close()
	origin := "http://" + listener.Addr().String()
	client := &http.Client{Timeout: 20 * time.Second, Transport: &http.Transport{MaxIdleConnsPerHost: 8}}
	defer client.CloseIdleConnections()
	var children []*exec.Cmd
	defer func() {
		for _, cmd := range children {
			if cmd.ProcessState == nil {
				_ = cmd.Process.Signal(os.Interrupt)
				_ = cmd.Wait()
			}
		}
	}()
	victim, err := startWorker(ctx, ns, 1)
	if err != nil {
		return err
	}
	children = append(children, victim)
	plan := Plan{"  CRASH  ", []Spec{{"trim", 1800}, {"lower", 0}}}
	ack, err := post(ctx, client, origin, token, "kill-me", plan)
	if err != nil {
		return err
	}
	if !ack.Inserted || ack.ID != 1 {
		return errors.New("victim admission failed")
	}
	dupe, err := post(ctx, client, origin, token, "kill-me", plan)
	if err != nil {
		return err
	}
	if dupe.ID != ack.ID || dupe.Inserted {
		return errors.New("idempotent replay failed")
	}
	if err = store.until(ctx, "SELECT EXISTS(SELECT 1 FROM attempts WHERE workflow_id=1 AND generation=1 AND heartbeats>0 AND outcome='active')"); err != nil {
		return err
	}
	for i := 0; i < 2; i++ {
		worker, e := startWorker(ctx, ns, 4)
		if e != nil {
			return e
		}
		children = append(children, worker)
	}
	// Kill only after 8 committed, concurrent requests. Hold other lanes so that
	// the crash cannot accidentally occur after the final submission on small runs.
	var accepted atomic.Int64
	var wg sync.WaitGroup
	ready := make(chan struct{}, 8)
	resume := make(chan struct{})
	failures := make(chan error, 8)
	start := time.Now()
	for lane := 0; lane < 8; lane++ {
		wg.Add(1)
		go func(first int) {
			defer wg.Done()
			for i := first; i < n; i += 8 {
				p := Plan{fmt.Sprintf("  Record-%08d  ", i), []Spec{{"trim", 0}, {"lower", 0}, {"sha256", 0}}}
				result, e := post(ctx, client, origin, token, fmt.Sprintf("item-%08d", i), p)
				if e != nil || !result.Inserted {
					failures <- fmt.Errorf("new submission rejected at %d (%v)", i, e)
					return
				}
				accepted.Add(1)
				if i < 8 {
					ready <- struct{}{}
					select {
					case <-resume:
					case <-ctx.Done():
						return
					}
				}
			}
		}(lane)
	}
	defer func() { cancel(); wg.Wait() }()
	for i := 0; i < 8; i++ {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case e := <-failures:
			return e
		case <-ready:
		}
	}
	var killed time.Time
	err = store.db.QueryRow(ctx, "SELECT clock_timestamp() FROM steps WHERE workflow_id=1 AND seq=0 AND state='leased' AND generation=1").Scan(&killed)
	if err != nil {
		return fmt.Errorf("victim not leased before kill: %w", err)
	}
	if err = victim.Process.Kill(); err != nil {
		return err
	}
	close(resume)
	if victim.Wait() == nil || victim.ProcessState.ExitCode() != -1 {
		return errors.New("expected a killed worker")
	}
	wg.Wait()
	select {
	case e := <-failures:
		return e
	default:
	}
	admitted := time.Since(start)
	if accepted.Load() != int64(n) {
		return errors.New("admission count mismatch")
	}
	if err = store.until(ctx, "SELECT NOT EXISTS(SELECT 1 FROM workflows WHERE state='running')"); err != nil {
		return err
	}
	elapsed := time.Since(start)
	var dropped, duplicateReceipts, failed, stepsDone, reclaims, beats int
	var p99, recovery float64
	err = store.db.QueryRow(ctx, `SELECT
 (SELECT count(*) FROM workflows w LEFT JOIN receipts r ON r.workflow_id=w.id WHERE r.workflow_id IS NULL),
 (SELECT count(*)-count(DISTINCT workflow_id) FROM receipts),
 (SELECT count(*) FROM workflows WHERE state='dead'),
 (SELECT count(*) FROM attempts WHERE outcome='done'),
 (SELECT count(*) FROM attempts WHERE outcome='lost'),
 (SELECT heartbeats FROM attempts WHERE workflow_id=1 AND seq=0 AND generation=2),
 (SELECT percentile_disc(0.99) WITHIN GROUP(ORDER BY extract(epoch FROM claimed_at-available_at)*1000) FROM attempts WHERE workflow_id<>1 AND generation=1),
 (SELECT extract(epoch FROM claimed_at-$1::timestamptz)*1000 FROM attempts WHERE workflow_id=1 AND seq=0 AND generation=2)`, killed).
		Scan(&dropped, &duplicateReceipts, &failed, &stepsDone, &reclaims, &beats, &p99, &recovery)
	if err != nil {
		return err
	}
	if dropped+duplicateReceipts+failed != 0 || stepsDone != 3*n+2 || reclaims != 1 || beats < 1 || recovery < 0 {
		return errors.New("post-crash invariant violated")
	}
	rows, err := store.db.Query(ctx, "SELECT w.request_key,r.value FROM workflows w JOIN receipts r ON r.workflow_id=w.id ORDER BY w.request_key COLLATE \"C\"")
	if err != nil {
		return err
	}
	defer rows.Close()
	count := 0
	for rows.Next() {
		var key, value string
		if err = rows.Scan(&key, &value); err != nil {
			return err
		}
		expectedKey := fmt.Sprintf("item-%08d", count)
		expectedValue := fmt.Sprintf("%x", sha256.Sum256([]byte(fmt.Sprintf("record-%08d", count))))
		if count == n {
			expectedKey = "kill-me"
			expectedValue = "crash"
		}
		if key != expectedKey || value != expectedValue {
			return fmt.Errorf("output mismatch at %d", count)
		}
		count++
	}
	if rows.Err() != nil {
		return rows.Err()
	}
	if count != n+1 {
		return errors.New("missing terminal results")
	}
	var version string
	if err = store.db.QueryRow(ctx, "SHOW server_version").Scan(&version); err != nil {
		return err
	}
	report := map[string]any{
		"status": "passed", "load_workflows": n, "victim_workflows": 1, "verified_unique_receipts": count, "steps_completed": stepsDone,
		"worker_processes_before_kill": 3, "surviving_slots": 8, "clients": 8, "lease_ms": 900, "killed_signal": "SIGKILL",
		"lost_then_retried_attempts": reclaims, "recovered_attempt_heartbeats": beats, "dropped": dropped, "duplicate_terminal_receipts": duplicateReceipts,
		"dead": failed, "submit_seconds": admitted.Seconds(), "elapsed_seconds": elapsed.Seconds(),
		"load_workflows_per_second": float64(n) / elapsed.Seconds(), "p99_ready_to_claim_ms": p99, "kill_to_reclaim_ms": recovery,
		"go": runtime.Version(), "platform": runtime.GOOS + "/" + runtime.GOARCH, "cpu_count": runtime.NumCPU(), "postgres": version,
	}
	enc := json.NewEncoder(os.Stdout)
	enc.SetIndent("", "  ")
	return enc.Encode(report)
}
