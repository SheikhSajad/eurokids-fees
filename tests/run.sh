#!/bin/bash
# Runs the migrations + scenario tests on a throwaway local Postgres database
set -e
D=$(cd "$(dirname "$0")/.." && pwd)
rm -rf /tmp/ekk && mkdir -p /tmp/ekk && cp -r "$D/tests" "$D/supabase" /tmp/ekk/ && chmod -R a+rX /tmp/ekk
su postgres -c "dropdb --if-exists ekk_test && createdb ekk_test"
for f in tests/00_supabase_stubs.sql supabase/migrations/20261210000001_schema.sql \
         supabase/migrations/20261210000002_fee_logic.sql supabase/seed.sql supabase/migrations/20261212000001_kit_fee.sql supabase/migrations/20261212000002_fee_agent.sql supabase/migrations/20261212000004_past_months_and_reprice.sql supabase/migrations/20261212000005_collection_summary.sql tests/10_scenarios.sql; do
  echo "== $f"
  su postgres -c "psql -d ekk_test -v ON_ERROR_STOP=1 -q -f /tmp/ekk/$f"
done
