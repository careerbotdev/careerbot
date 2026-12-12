#!/bin/sh
# Runs a command with the secrets of one environment, for deploy steps. From Sigillo (the maintainer's CI, with a
# token that reads only that environment):
#   SIGILLO_TOKEN=… SIGILLO_API_URL=… SIGILLO_PROJECT=… SIGILLO_ENVIRONMENT=dev scripts/with-secrets.sh npx convex deploy -y
# The command gets that environment's secrets but not the Sigillo token. Its output has the secrets' values blanked out.
# Locally, after `sigillo login` and `sigillo setup` in this folder, only SIGILLO_ENVIRONMENT is needed.
# Or, with no Sigillo, from a plain env file, read as Docker Compose reads .env (KEY=value lines, # comments, a value
# optionally in quotes; nothing in it is run):
#   SECRETS_FILE=.env scripts/with-secrets.sh npx convex deploy -y
set -eu
if [ -n "${SECRETS_FILE:-}" ]; then
  while IFS= read -r line || [ -n "$line" ]; do
    line=${line#export }
    case "$line" in '' | '#'*) continue ;; esac
    key=${line%%=*}
    value=${line#*=}
    case "$key" in '' | *[!A-Za-z0-9_]*) continue ;; esac
    case "$value" in
      \"*\") value=${value#\"} value=${value%\"} ;;
      \'*\') value=${value#\'} value=${value%\'} ;;
    esac
    export "$key=$value"
  done <"$SECRETS_FILE"
  exec "$@"
fi
# Pass the login through the environment, never argv. The absolute env also strips it on older packaged CLIs
# that predate the fix in sigillo run, before any project command or dependency starts.
exec sigillo run ${SIGILLO_PROJECT:+--project "$SIGILLO_PROJECT"} -c "${SIGILLO_ENVIRONMENT:?SIGILLO_ENVIRONMENT must be set (dev or prod)}" -- /usr/bin/env -u SIGILLO_TOKEN "$@"
