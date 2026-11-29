#!/usr/bin/env bash
# Runs the workspace security tests against a throwaway local Postgres (never the live database).
# Needs: postgres 15+ listening on $PGHOST:$PGPORT (default /tmp:5499) and python3 + psycopg2.
set -euo pipefail
cd "$(dirname "$0")/.."
export PGHOST=${PGHOST:-/tmp} PGPORT=${PGPORT:-5499} PGUSER=${PGUSER:-postgres}
psql -q -c "drop database if exists wst" -c "create database wst"
psql -d wst -v ON_ERROR_STOP=1 -q -f tests/00_stub_supabase.sql
psql -d wst -v ON_ERROR_STOP=1 -q -f sql/36_client_workspaces.sql >/dev/null
WS_TEST_DSN="host=$PGHOST port=$PGPORT user=$PGUSER dbname=wst" python3 tests/test_workspaces.py
