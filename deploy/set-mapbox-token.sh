#!/usr/bin/env bash
# Sets the Mapbox token the hosted MCP server's map_snapshot tool uses (the stack's
# MapboxStaticToken parameter, MAPBOX_STATIC_TOKEN in the function) without a new build.
# The token is read without echo and never appears on screen, in shell history or in a process
# list; the one file that holds it is private to you and deleted as soon as AWS has it.
#   deploy/set-mapbox-token.sh            (STACK and REGION default to boston-site-gis, us-east-2)
set -euo pipefail

STACK="${STACK:-boston-site-gis}"
REGION="${REGION:-us-east-2}"
DEPLOY_DIR="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=update-stack-parameter.sh
source "$DEPLOY_DIR/update-stack-parameter.sh"

read -r -s -p 'Mapbox token for map_snapshot (input hidden): ' MAPBOX_STATIC_TOKEN
echo
export MAPBOX_STATIC_TOKEN

echo 'Checking it with Mapbox...'
(cd "$DEPLOY_DIR/../mcp" && bun run src/scripts/check-mapbox-token.ts)

PARAMETER_VALUE="$MAPBOX_STATIC_TOKEN" update_stack_parameter MapboxStaticToken
unset MAPBOX_STATIC_TOKEN
