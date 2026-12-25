#!/usr/bin/env bash
# Sets the hosted API's DATABASE_URL (the stack's DatabaseUrl parameter) without a new build.
# The connection string is read without echo and never appears on screen, in shell history or in
# a process list; the one file that holds it is private to you and deleted as soon as AWS has it.
#   deploy/set-database-url.sh            (STACK and REGION default to boston-site-gis, us-east-2)
set -euo pipefail

STACK="${STACK:-boston-site-gis}"
REGION="${REGION:-us-east-2}"
DEPLOY_DIR="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=update-stack-parameter.sh
source "$DEPLOY_DIR/update-stack-parameter.sh"

read -r -s -p 'Pooled app_readonly connection string (input hidden): ' DATABASE_URL
echo
export DATABASE_URL

echo 'Checking it...'
(cd "$DEPLOY_DIR/../server" && bun run src/scripts/check-database-url.ts)

PARAMETER_VALUE="$DATABASE_URL" update_stack_parameter DatabaseUrl
unset DATABASE_URL
