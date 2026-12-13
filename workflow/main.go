package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"syscall"
	"time"
)

func randomID() string {
	b := make([]byte, 8)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return hex.EncodeToString(b)
}
func env(name, fallback string) string {
	if s := os.Getenv(name); s != "" {
		return s
	}
	return fallback
}
func server(handler http.Handler) *http.Server {
	return &http.Server{Addr: env("ADDR", "127.0.0.1:8091"), Handler: handler,
		ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 12 * time.Second, WriteTimeout: 20 * time.Second,
		IdleTimeout: 30 * time.Second, MaxHeaderBytes: 8192}
}
func run(ctx context.Context) error {
	if len(os.Args) != 2 {
		return errors.New("usage: flowline serve | worker | bench")
	}
	url := os.Getenv("DATABASE_URL")
	if os.Args[1] == "bench" {
		return benchmark(ctx, url)
	}
	token := os.Getenv("API_TOKEN")
	ms, _ := strconv.Atoi(env("LEASE_MS", "5000"))
	db, err := Open(ctx, url, env("FLOW_SCHEMA", "flowline"), time.Duration(ms)*time.Millisecond)
	if err != nil {
		return err
	}
	defer db.db.Close()
	switch os.Args[1] {
	case "serve":
		if len(token) < 32 || len(token) > 256 {
			return errors.New("API_TOKEN must contain 32..256 bytes")
		}
		srv := server(db.Handler(token))
		done := make(chan error, 1)
		go func() { done <- srv.ListenAndServe() }()
		select {
		case <-ctx.Done():
			stop, cancel := context.WithTimeout(context.Background(), 15*time.Second)
			defer cancel()
			return srv.Shutdown(stop)
		case err := <-done:
			return err
		}
	case "worker":
		n, e := strconv.Atoi(env("SLOTS", "4"))
		if e != nil || n < 1 || n > 16 {
			return errors.New("SLOTS must be 1..16")
		}
		db.Work(ctx, "worker-"+randomID(), n)
		return nil
	default:
		return fmt.Errorf("unknown command %q", os.Args[1])
	}
}
func main() {
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	if err := run(ctx); err != nil {
		log.Fatal(err)
	}
}
