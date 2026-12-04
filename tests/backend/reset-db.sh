#!/usr/bin/env bash
# Recreate the local test database "sadhanasetu_test" from schema.sql (needs a local PostgreSQL).
set -euo pipefail
cd "$(dirname "$0")/../.."
DB=${PGDATABASE_TEST:-sadhanasetu_test}
psql -q -d postgres -c "select pg_terminate_backend(pid) from pg_stat_activity where datname = '$DB' and pid <> pg_backend_pid()" >/dev/null
psql -q -v ON_ERROR_STOP=1 -d postgres -c "drop database if exists $DB" -c "create database $DB"
psql -q -v ON_ERROR_STOP=1 -d "$DB" -f tests/backend/auth-stub.sql
psql -q -v ON_ERROR_STOP=1 -d "$DB" -f supabase/schema.sql 2>&1 | grep -v "^NOTIFY" || true
psql -q -d "$DB" -tAc "select count(*) || ' app functions installed' from pg_proc where proname in ('app_snapshot','claim_invite','save_draft','submit_sadhana')"
