#!/usr/bin/env bash
# Project-hours database tests (supabase/schema-v11 to v23) on a throwaway Postgres in Docker.
# No Supabase project is touched. Run from Git Bash:   bash scripts/test-ph-sql.sh
# The workbook-v23 acceptance test runs only where the client workbook is on this PC (it is never committed).
set -euo pipefail
cd "$(dirname "$0")/.."
NAME=weave-ph-test
IMAGE=${PH_PG_IMAGE:-postgres:16-alpine}
export MSYS_NO_PATHCONV=1

if ! docker ps --format '{{.Names}}' | grep -qx "$NAME"; then
  docker rm -f "$NAME" >/dev/null 2>&1 || true
  docker run -d --name "$NAME" -e POSTGRES_PASSWORD=test "$IMAGE" >/dev/null
  # A new container starts Postgres twice (init, then for real): wait for the second "ready".
  for _ in $(seq 1 400); do
    [ "$(docker logs "$NAME" 2>&1 | grep -c 'ready to accept connections')" -ge 2 ] && break
  done
fi
for _ in $(seq 1 100); do docker exec "$NAME" pg_isready -U postgres -q && break; done

docker exec "$NAME" psql -U postgres -q -c 'drop database if exists phtest with (force)' -c 'create database phtest' >/dev/null   # force: a local PostgREST may hold connections
run() { docker exec -i "$NAME" psql -U postgres -d phtest -v ON_ERROR_STOP=1 -q -X -f - < "$1" >/dev/null; }

run supabase/tests/supabase-stub.sql
run supabase/schema-v11-project-hours.sql
run supabase/schema-v11-project-hours.sql   # must be safe to run again
run supabase/schema-v12-project-planning.sql
run supabase/schema-v12-project-planning.sql   # must be safe to run again
run supabase/schema-v13-weave-hours-scheduling.sql
run supabase/schema-v13-weave-hours-scheduling.sql   # must be safe to run again
run supabase/schema-v14-tv-updates.sql
run supabase/schema-v14-tv-updates.sql   # must be safe to run again
run supabase/schema-v15-plan-people.sql
run supabase/schema-v15-plan-people.sql   # must be safe to run again
run supabase/schema-v16-tv-team.sql
run supabase/schema-v16-tv-team.sql   # must be safe to run again
run supabase/schema-v17-tv-load.sql
run supabase/schema-v17-tv-load.sql   # must be safe to run again
run supabase/schema-v19-project-page.sql   # v18 is skipped on purpose (withdrawn draft)
run supabase/schema-v19-project-page.sql   # must be safe to run again
run supabase/schema-v20-mpp-import.sql
run supabase/schema-v20-mpp-import.sql   # must be safe to run again
run supabase/schema-v13-holidays.sql   # #36: Weave's holidays (from the attendance system)
run supabase/schema-v21-rencana-batch2.sql
run supabase/schema-v21-rencana-batch2.sql   # must be safe to run again
run supabase/schema-v22-rencana-batch3.sql
run supabase/schema-v22-rencana-batch3.sql   # must be safe to run again
run supabase/schema-v23-mpp-maps.sql
run supabase/schema-v23-mpp-maps.sql   # must be safe to run again
run supabase/schema-v24-person-alias.sql
run supabase/schema-v24-person-alias.sql   # must be safe to run again
run supabase/schema-v25-demo-project.sql
run supabase/schema-v25-demo-project.sql   # must be safe to run again
run supabase/schema-v26-pic-shares.sql
run supabase/schema-v26-pic-shares.sql   # must be safe to run again
run supabase/schema-v27-pic-shares-fix.sql
run supabase/schema-v27-pic-shares-fix.sql   # must be safe to run again
run supabase/schema-v28-mpp-weekly-status.sql
run supabase/schema-v28-mpp-weekly-status.sql   # must be safe to run again
run supabase/schema-v29-demo-row-fix.sql
run supabase/schema-v29-demo-row-fix.sql   # must be safe to run again
run supabase/tests/helpers.sql
run supabase/tests/ph-security.sql
run supabase/tests/ph-rules.sql
run supabase/tests/ph-plan.sql
run supabase/tests/ph-v13.sql
run supabase/tests/ph-v14.sql
run supabase/tests/ph-v15.sql
run supabase/tests/ph-v16.sql
run supabase/tests/ph-v17.sql
run supabase/tests/ph-v19.sql
run supabase/tests/ph-v20.sql
run supabase/tests/ph-v21.sql
run supabase/tests/ph-v22.sql
run supabase/tests/ph-v23-mpp-maps.sql
run supabase/tests/ph-v24-person-alias.sql
run supabase/tests/ph-v25-demo-project.sql
run supabase/tests/ph-v26-pic-shares.sql
run supabase/tests/ph-v27-pic-shares-fix.sql
run supabase/tests/ph-v28-mpp-weekly-status.sql

WORKBOOK=$(ls ms-projects/Project_Hour_Tracker_Dashboard_Automation_v23.xlsx ../dashBoc/Project_Hour_Tracker_Dashboard_Automation_v23.xlsx 2>/dev/null | head -1 || true)
if [ -n "$WORKBOOK" ] && [ -f ms-projects/ph-v23-expected.json ]; then
  PH_WORKBOOK="$WORKBOOK" PH_PAYLOAD_OUT=ms-projects/ph-v23-payload.json npx vitest run lib/projectHours/parse.test.ts -t "workbook v23" >/dev/null
  docker cp ms-projects/ph-v23-payload.json "$NAME":/tmp/ph-v23-payload.json >/dev/null
  docker cp ms-projects/ph-v23-expected.json "$NAME":/tmp/ph-v23-expected.json >/dev/null
  run supabase/tests/ph-v23.sql
else
  echo "(workbook v23 not on this PC: acceptance test skipped)"
fi

docker exec "$NAME" psql -U postgres -d phtest -X -At -F ' | ' -c \
  "select case when ok then 'ok  ' else 'FAIL' end, file, label, coalesce(replace(detail, E'\n', E'\n        '), '') from tests.results where not ok or '${PH_VERBOSE:-}' <> '' order by id"
SUMMARY=$(docker exec "$NAME" psql -U postgres -d phtest -X -At -c \
  "select format('%s passed, %s failed', count(*) filter (where ok), count(*) filter (where not ok)) from tests.results")
echo "$SUMMARY"
case "$SUMMARY" in *", 0 failed") exit 0 ;; *) exit 1 ;; esac
