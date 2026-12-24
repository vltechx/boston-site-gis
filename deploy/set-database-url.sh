#!/usr/bin/env bash
# Sets the hosted API's DATABASE_URL (the stack's DatabaseUrl parameter) without a new build.
# The connection string is read without echo and never appears on screen, in shell history or in
# a process list; the one file that holds it is private to you and deleted as soon as AWS has it.
#   deploy/set-database-url.sh            (STACK and REGION default to boston-site-gis, us-east-2)
set -euo pipefail

STACK="${STACK:-boston-site-gis}"
REGION="${REGION:-us-east-2}"
SERVER_DIR="$(cd "$(dirname "$0")/../server" && pwd)"

read -r -s -p 'Pooled app_readonly connection string (input hidden): ' DATABASE_URL
echo
export DATABASE_URL

echo 'Checking it...'
(cd "$SERVER_DIR" && bun run src/scripts/check-database-url.ts)

echo "Updating DatabaseUrl on stack $STACK (other parameters and the code stay as they are)..."
KEYS="$(aws cloudformation describe-stacks --region "$REGION" --stack-name "$STACK" \
  --query 'Stacks[0].Parameters[].ParameterKey' --output text)"
# The AWS CLI reads --cli-input-json only from a regular file, so the request goes to a file that only
# you can read, in a private folder, deleted on exit even if a step fails.
umask 077
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
KEYS="$KEYS" STACK="$STACK" bun -e '
  const params = process.env.KEYS.split(/\s+/).filter(Boolean).map((key) =>
    key === "DatabaseUrl"
      ? { ParameterKey: key, ParameterValue: process.env.DATABASE_URL.trim() }
      : { ParameterKey: key, UsePreviousValue: true });
  console.log(JSON.stringify({
    StackName: process.env.STACK,
    UsePreviousTemplate: true,
    Parameters: params,
    Capabilities: ["CAPABILITY_IAM", "CAPABILITY_AUTO_EXPAND"],
  }));
' > "$WORK/update.json"
unset DATABASE_URL
aws cloudformation update-stack --region "$REGION" --cli-input-json "file://$WORK/update.json" \
  --query StackId --output text >/dev/null
rm -rf "$WORK"

aws cloudformation wait stack-update-complete --region "$REGION" --stack-name "$STACK"
API_URL="$(aws cloudformation describe-stacks --region "$REGION" --stack-name "$STACK" \
  --query "Stacks[0].Outputs[?OutputKey=='ApiUrl'].OutputValue" --output text)"
echo "Stack updated. Health check: ${API_URL}api/health"
curl -sS --max-time 30 "${API_URL}api/health"
echo
