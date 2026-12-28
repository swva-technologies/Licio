#!/bin/bash
# SPDX-License-Identifier: AGPL-3.0-or-later
#
# Writes deploy/.env with fresh secrets, and deploy/api.env to fill in:
#   deploy/init.sh licio.example
# It never touches a file that exists: replacing the secrets of a running
# deployment would lock the API out of its own database.
set -euo pipefail

domain="${1:?usage: deploy/init.sh your-domain (without https://)}"
[[ "$domain" =~ ^[A-Za-z0-9.-]+$ ]] || { echo "not a domain name: $domain" >&2; exit 1; }
cd "$(dirname "${BASH_SOURCE[0]}")"
umask 077

if [ -e .env ]; then
  echo 'deploy/.env exists; left as it is'
else
  settings="$(while IFS= read -r line; do
    case "$line" in
      LICIO_DOMAIN=) echo "$line$domain" ;;
      *_SECRET= | *_PASSWORD=) echo "$line$(openssl rand -hex 32)" ;;
      *) echo "$line" ;;
    esac
  done < .env.example)"
  printf '%s\n' "$settings" > .env
  echo 'wrote deploy/.env'
fi
if [ -e api.env ]; then
  echo 'deploy/api.env exists; left as it is'
else
  cp api.env.example api.env
  echo 'wrote deploy/api.env: fill in the email group'
fi
