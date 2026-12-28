#!/usr/bin/env bash
# Local-only backend, UI logic and Mini Program regression tests. Never source .env.
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077
case "${DOCKER_HOST:-$(docker context inspect --format '{{.Endpoints.docker.Host}}')}" in
  unix://*) ;;
  *) echo "Use a local Docker daemon" >&2; exit 2 ;;
esac
for image in postgres:16-alpine postgres:17-alpine; do docker image inspect "$image" >/dev/null; done
redis_server=${REDIS_SERVER:-redis-server}
command -v "$redis_server" >/dev/null || { echo "Set REDIS_SERVER to the local redis-server executable" >&2; exit 2; }
tmp=$(mktemp -d /tmp/fishroom-regression.XXXXXXXX)
pg="" redis_pid=""
cleanup() {
  if [[ -n "$redis_pid" ]]; then kill "$redis_pid" 2>/dev/null || true; wait "$redis_pid" || true; fi
  if [[ -n "$pg" ]]; then docker rm -f "$pg" >/dev/null || true; fi
  rm -rf "$tmp"
}
trap cleanup EXIT
trap 'exit 130' INT TERM
pass=$(openssl rand -hex 20)
pg=$(docker run -d --rm --pull=never --tmpfs /var/lib/postgresql/data -e POSTGRES_USER=postgres \
  -e POSTGRES_DB=fishroom_test -e POSTGRES_PASSWORD="$pass" -p 127.0.0.1::5432 postgres:17-alpine)
host=$(docker port "$pg" 5432/tcp)
[[ "$host" =~ ^127\.0\.0\.1:[0-9]+$ ]]
for attempt in {1..80}; do
  if docker exec "$pg" pg_isready -h 127.0.0.1 -U postgres -d fishroom_test >/dev/null; then break; fi
  sleep 0.25
done
for database in order_followups_test_local order_care_test_local maintenance_workbench_test_local; do
  docker exec "$pg" createdb -U postgres "$database"
done
port=$(node -e "const s=require('node:net').createServer();s.listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()})")
"$redis_server" --bind 127.0.0.1 --port "$port" --dir "$tmp" --logfile "$tmp/redis.log" --save "" --appendonly no &
redis_pid=$!
for attempt in {1..80}; do
  kill -0 "$redis_pid"
  if grep -q 'Ready to accept connections' "$tmp/redis.log" 2>/dev/null; then break; fi
  sleep 0.1
done
grep -q 'Ready to accept connections' "$tmp/redis.log"
base="postgresql://postgres:$pass@$host"
# Only explicit loopback URLs reach the child processes. No inherited application secrets.
regression() {
  env -i HOME="$HOME" PATH="$PATH" TMPDIR="${TMPDIR:-/tmp}" LANG="${LANG:-en_US.UTF-8}" \
    DOCKER_CONFIG="${DOCKER_CONFIG:-$HOME/.docker}" DOCKER_HOST="${DOCKER_HOST:-$(docker context inspect --format '{{.Endpoints.docker.Host}}')}" \
    ORDER_FOLLOWUP_TEST_DATABASE_URL="$base/order_followups_test_local" ORDER_CARE_TEST_DATABASE_URL="$base/order_care_test_local" \
    MAINTENANCE_TEST_DATABASE_URL="$base/maintenance_workbench_test_local" FISHROOM_MINI_AUTH_TEST_DATABASE_URL="$base/fishroom_test" \
    FISHROOM_BIO_TEST_DATABASE_URL="$base/fishroom_test" FISHROOM_TEST_POSTGRES_CONTAINER="$pg" \
    FISHROOM_TEST_REAL_POSTGRES=1 FISHROOM_TEST_REDIS_URL="redis://127.0.0.1:$port" "$@"
}
regression FISHROOM_BIO_STORAGE=records node --test server/bio-storage*.test.mjs \
  server/locked-state-patch.test.mjs server/transaction-projections.test.mjs \
  server/maintenance-public-visibility-postgres.integration.test.mjs server/water-quality-postgres.integration.test.mjs
regression node --test --test-concurrency=4 server/*.test.mjs src/app/components/*.test.mjs \
  src/app/utils/*.test.mjs scripts/*.test.mjs tests/*.test.mjs deploy/*/*.test.mjs
