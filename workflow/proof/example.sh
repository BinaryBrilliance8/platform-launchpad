#!/bin/sh
set -eu
base="${BASE_URL:-http://127.0.0.1:8091}"
token="${API_TOKEN:-flowline-local-development-only-000001}"
request() {
  curl --fail --silent --show-error --max-time 10 -H "Authorization: Bearer $token" "$@"
}
submit() {
 request -H 'Content-Type: application/json' -H 'Idempotency-Key: profile-demo-v1' --data '{"input":"  Flow   API  ","steps":[{"op":"compact"},{"op":"lower"},{"op":"sha256"}]}' "$base/v1/workflows"
}
first=$(submit)
echo "$first"
echo "$(submit)"
id=$(printf '%s\n' "$first" | sed -n 's/.*"id":\([0-9]*\).*/\1/p')
test -n "$id"
for i in $(seq 1 100); do
 job=$(request "$base/v1/workflows/$id")
 case "$job" in
  *'"state": "done"'*|*'"state":"done"'*)
   if printf '%s\n' "$job" | grep -Eq '"result"[[:space:]]*:[[:space:]]*"[a-f0-9]{64}"'; then echo "$job"; exit 0; fi;;
 esac
 sleep 0.1
done
echo "Timed out waiting for workflow $id" >&2
exit 1
