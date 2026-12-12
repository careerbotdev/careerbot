#!/usr/bin/env bash
# Copy the Convex backend's secrets to a Convex deployment. The secrets' home is Sigillo for the maintainer's
# deployments, or this shell's environment (or a plain env file) for anyone else's copy; Convex env vars are a copy.
#
#   scripts/sync-convex-env.sh dev    Sigillo env "dev", to the deployment its CONVEX_DEPLOY_KEY names (behind
#                                     dev.careerbot.dev); sign-in may also return to localhost (AUTH_REDIRECT_ORIGINS)
#   scripts/sync-convex-env.sh prod   Sigillo env "prod", to the deployment its CONVEX_DEPLOY_KEY names (behind
#                                     careerbot.dev)
#   scripts/sync-convex-env.sh env    the keys below as set in this shell's environment, to the deployment the Convex
#                                     CLI points at (CONVEX_DEPLOY_KEY, CONVEX_SELF_HOSTED_URL and
#                                     CONVEX_SELF_HOSTED_ADMIN_KEY, or .env.local). From a plain env file:
#                                     SECRETS_FILE=.env scripts/with-secrets.sh scripts/sync-convex-env.sh env
#
# dev and prod read Sigillo through with-secrets.sh (in CI with SIGILLO_TOKEN; locally, `sigillo login` and `sigillo
# setup` are enough) and refuse to run without that environment's CONVEX_DEPLOY_KEY: the Convex CLI would otherwise
# fall back to .env.local and write one environment's secrets to another deployment. Only `env` may use .env.local.
# A key that isn't set (in Sigillo or the environment) is left as it is on the deployment.
set -euo pipefail

# Every secret the Convex backend reads. Add a key here when backend code starts using it, and to compose.yaml's
# convex-setup service and .env.example, which hand it to the Docker copy. CAREERBOT_MODE=self-hosted makes a copy
# someone runs themselves (convex/allowlist.ts); careerbot.dev's deployments leave it unset.
KEYS=(SITE_URL CAREERBOT_MODE JWT_PRIVATE_KEY JWKS AUTH_GITHUB_ID AUTH_GITHUB_SECRET AUTH_GOOGLE_ID AUTH_GOOGLE_SECRET SIGNUP_ALLOWLIST MASTER_KEY_V1 GOOGLE_PICKER_KEY LIQUIDAI_API_KEY AUTH_REDIRECT_ORIGINS UPDATE_CHECK CLOUDFLARE_EMAIL_API_TOKEN CLOUDFLARE_ACCOUNT_ID)

target=${1:?usage: sync-convex-env.sh dev|prod|env}

case "$target" in
  dev | prod) SIGILLO_ENVIRONMENT=$target exec "$(dirname "$0")/with-secrets.sh" "$0" "sigillo-$target" ;;
  # Run by the line above, with the environment's secrets injected.
  sigillo-dev | sigillo-prod)
    [ -n "${CONVEX_DEPLOY_KEY:-}" ] || {
      echo "CONVEX_DEPLOY_KEY isn't set in Sigillo ${target#sigillo-}: refusing to copy its secrets to whatever deployment .env.local names." >&2
      exit 1
    }
    ;;
  env) ;;
  *)
    echo "unknown target: $target" >&2
    exit 1
    ;;
esac

tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT

for key in "${KEYS[@]}"; do
  value=${!key:-}
  value=$(printf '%s' "$value" | sed -E 's/^[[:space:]]+|[[:space:]]+$//g')
  [ -n "$value" ] || continue
  case "$value" in
    *"'"* | *$'\n'*)
      echo "$key contains a quote or newline" >&2
      exit 1
      ;;
  esac
  printf "%s='%s'\n" "$key" "$value" >>"$tmp"
done
[ -s "$tmp" ] || { echo "None of ${KEYS[*]} is set." >&2; exit 1; }
npx convex env set --force --from-file "$tmp"

