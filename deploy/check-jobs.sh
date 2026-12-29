#!/bin/bash
# SPDX-License-Identifier: AGPL-3.0-or-later
#
# Checks that the worker, and no other process, runs the background jobs.
set -euo pipefail
export COMPOSE_FILE="${COMPOSE_FILE:-$(dirname "$0")/compose.yml}"

worker="$(docker compose exec -T worker hostname)"
# A lease names the process that took it: host, process id, a random part.  The
# `seed:` ones are first-boot steps, not jobs.
leases="$(docker compose exec -T postgres psql -U licio -d licio -Atc \
  "SELECT split_part(holder, ':', 1), job_name FROM job_leases
   WHERE locked_until > now() AND job_name NOT LIKE 'seed:%' ORDER BY job_name")"
echo "$leases"
[ -n "$leases" ] || { echo 'FAIL  no job has a live lease' >&2; exit 1; }
if others="$(grep -v "^$worker|" <<< "$leases")"; then
  printf 'FAIL  not run by the worker (%s):\n%s\n' "$worker" "$others" >&2
  exit 1
fi
echo "ok    the worker runs $(wc -l <<< "$leases") jobs"
