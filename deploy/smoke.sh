#!/bin/bash
# SPDX-License-Identifier: AGPL-3.0-or-later
#
# Checks a running deployment from outside: deploy/smoke.sh https://licio.example
# CURL_OPTS=--insecure accepts the private certificate of a trial on localhost.
set -euo pipefail

origin="${1:?usage: deploy/smoke.sh https://your-origin}"
read -ra opts <<< "${CURL_OPTS:-}"
fetch() { curl --silent --show-error --max-time 15 ${opts[@]+"${opts[@]}"} "$@"; }
status() { fetch --output /dev/null --write-out '%{http_code}' "$1"; }
header() { fetch --dump-header - --output /dev/null "$1" | tr -d '\r' | sed -n "s/^$2: //Ip"; }
check() { # what, expected, actual
  if [ "$2" != "$3" ]; then
    printf 'FAIL  %s\n  expected: %s\n  got:      %s\n' "$1" "$2" "$3" >&2
    exit 1
  fi
  echo "ok    $1"
}

check 'Postgres and Redis answer through the edge' 200 "$(status "$origin/health/ready")"
check 'the home page loads' 200 "$(status "$origin/")"
check 'a page address gets the app' 200 "$(status "$origin/settings/privacy")"
story="$origin/stories/00000000-0000-4000-8000-000000000000"
check 'an unknown story gets the plain page' "$(fetch "$origin/" | sha256sum)" "$(fetch "$story" | sha256sum)"
# Only the API sends Report-To, so this tells its answer from the fallback.
check 'and the API is what answered' yes "$([ -n "$(header "$story" report-to)" ] && echo yes)"
check 'an unknown API path is not given the app' 404 "$(status "$origin/v1/no-such-route")"
check 'a missing asset is a 404' 404 "$(status "$origin/assets/none-00000000.js")"

# Sign-up's puzzle: a POST that is refused unless it comes from the site itself.
post_from() { fetch --output /dev/null --write-out '%{http_code}' --request POST --header "Origin: $1" "$origin/v1/auth/captcha/challenge"; }
check 'the API accepts a request from the site' 200 "$(post_from "$origin")"
check 'and refuses one from another site' 403 "$(post_from https://other.example)"

asset="$(fetch "$origin/" | grep -oE '/assets/[A-Za-z0-9_.-]+\.js' | head -1)"
check 'a hashed asset is cached for good' 'public, max-age=31536000, immutable' "$(header "$origin$asset" cache-control)"
check 'the service worker is not' no-cache "$(header "$origin/sw.js" cache-control)"

for name in content-security-policy strict-transport-security permissions-policy x-frame-options; do
  sent="$(header "$origin/health" "$name")"
  check "the API sends $name" yes "$([ -n "$sent" ] && echo yes)"
  check "the site sends the same $name" "$sent" "$(header "$origin/" "$name")"
done
