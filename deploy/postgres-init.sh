#!/bin/bash
# SPDX-License-Identifier: AGPL-3.0-or-later
#
# Runs once, on an empty volume.  The API gets a role that owns its database and
# nothing else; the superuser is used here, for `vector`, and by nobody after.
set -euo pipefail

psql -v ON_ERROR_STOP=1 -v password="$LICIO_DB_PASSWORD" --username "$POSTGRES_USER" --dbname postgres <<'SQL'
CREATE ROLE licio LOGIN PASSWORD :'password' NOSUPERUSER NOCREATEDB NOCREATEROLE;
CREATE DATABASE licio OWNER licio;
REVOKE ALL ON DATABASE licio FROM PUBLIC;
SQL
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname licio -c 'CREATE EXTENSION vector'
