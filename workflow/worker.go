package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/jackc/pgx/v5"
	"log"
	"strconv"
	"strings"
	"sync"
	"time"
)

func transform(op, input string) (string, error) {
	var value string
	switch op {
	case "trim":
		value = strings.TrimSpace(input)
	case "compact":
		value = strings.Join(strings.Fields(input), " ")
	case "lower":
		value = strings.ToLower(input)
	case "sha256":
		value = fmt.Sprintf("%x", sha256.Sum256([]byte(input)))
	case "word_count":
		value = strconv.Itoa(len(strings.Fields(input)))
	case "json":
		var buf bytes.Buffer
		if err := json.Compact(&buf, []byte(input)); err != nil {
			return "", errors.New("invalid JSON input")
		}
		value = buf.String()
	default:
		return "", errors.New("unknown operation")
	}
	if len(value) > 16384 {
		return "", errors.New("step output exceeds 16 KiB")
	}
	return value, nil
}

func (s *Store) execute(ctx context.Context, l Lease) error {
	// Only the bounded simulated work phase can be long. The transformations
	// below are local, non-blocking and limited to a 16 KiB string.
	if l.WorkMS > 0 {
		tick := time.NewTicker(s.Lease / 3)
		defer tick.Stop()
		done := time.NewTimer(time.Duration(l.WorkMS) * time.Millisecond)
		defer done.Stop()
	running:
		for {
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-done.C:
				break running
			case <-tick.C:
				if err := s.Heartbeat(ctx, l); err != nil {
					return err
				}
			}
		}
	}
	value, err := transform(l.Operation, l.Input)
	return s.Finish(ctx, l, value, err)
}

func (s *Store) Work(ctx context.Context, name string, parallel int) {
	var wg sync.WaitGroup
	for i := 0; i < parallel; i++ {
		wg.Add(1)
		go func(slot int) {
			defer wg.Done()
			owner := fmt.Sprintf("%s/%d", name, slot)
			nextReap := time.Now()
			for ctx.Err() == nil {
				if slot == 0 && !time.Now().Before(nextReap) {
					if err := s.Reap(ctx); err != nil && ctx.Err() == nil {
						log.Printf("reaper unavailable: %T", err)
					}
					nextReap = time.Now().Add(s.Lease / 2)
				}
				lease, err := s.Claim(ctx, owner)
				if err != nil {
					pause := 20 * time.Millisecond
					if !errors.Is(err, pgx.ErrNoRows) && ctx.Err() == nil {
						log.Printf("claim unavailable: %T", err)
						pause = 300 * time.Millisecond
					}
					select {
					case <-ctx.Done():
						return
					case <-time.After(pause):
						continue
					}
				}
				// SIGTERM stops new claims. Existing attempts drain with a finite deadline.
				job, cancel := context.WithTimeout(context.Background(), 15*time.Second)
				err = s.execute(job, lease)
				cancel()
				if err != nil {
					log.Printf("could not publish workflow=%d generation=%d (%T)", lease.Workflow, lease.Generation, err)
				}
			}
		}(i)
	}
	wg.Wait()
}
