#!/bin/sh
set -eu
cd "$(dirname "$0")"
: "${DATABASE_URL:?set DATABASE_URL to a PostgreSQL database with CREATE SCHEMA permission}"
mkdir -p results
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
go vet ./...
go test -race -count=1 -timeout 120s -v ./... >"$tmp/tests.log" 2>&1 || { cat "$tmp/tests.log"; exit 1; }
cat "$tmp/tests.log"
if grep -q '^--- SKIP:' "$tmp/tests.log"; then exit 1; fi
go build -trimpath -o "$tmp/flowline" .
"$tmp/flowline" bench >"$tmp/benchmark.json"
cat "$tmp/benchmark.json"
cp "$tmp/tests.log" results/tests.log
cp "$tmp/benchmark.json" results/benchmark.json
