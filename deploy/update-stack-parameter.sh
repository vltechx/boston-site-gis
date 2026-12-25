# Sourced by set-database-url.sh and set-mapbox-token.sh, not run on its own.
#
# update_stack_parameter KEY: sets one parameter of the stack to the value in the PARAMETER_VALUE
# environment variable, without a new build. Every other parameter keeps its value
# (UsePreviousValue) and the deployed template stays as it is. Waits for the update, then prints
# the API's health check. Needs STACK and REGION.
#
# The value never appears on screen or in a process list. The AWS CLI reads --cli-input-json only
# from a regular file, so the request goes to a file only you can read, in a private folder that
# is deleted as soon as AWS has it (and on exit, even if a step fails).

update_stack_parameter() {
  local key="$1" keys api_url
  keys="$(aws cloudformation describe-stacks --region "$REGION" --stack-name "$STACK" \
    --query 'Stacks[0].Parameters[].ParameterKey' --output text)"
  case " $(echo $keys) " in
    *" $key "*) ;;
    *)
      echo "The stack has no $key parameter yet: deploy the current template first (see DEPLOY.md)." >&2
      return 1
      ;;
  esac

  echo "Updating $key on stack $STACK (other parameters and the code stay as they are)..."
  UPDATE_WORK_DIR="$(umask 077 && mktemp -d)"
  trap 'rm -rf "${UPDATE_WORK_DIR:-}"' EXIT
  (umask 077 && KEYS="$keys" KEY="$key" STACK="$STACK" bun -e '
    const params = process.env.KEYS.split(/\s+/).filter(Boolean).map((k) =>
      k === process.env.KEY
        ? { ParameterKey: k, ParameterValue: process.env.PARAMETER_VALUE.trim() }
        : { ParameterKey: k, UsePreviousValue: true });
    console.log(JSON.stringify({
      StackName: process.env.STACK,
      UsePreviousTemplate: true,
      Parameters: params,
      Capabilities: ["CAPABILITY_IAM", "CAPABILITY_AUTO_EXPAND"],
    }));
  ' > "$UPDATE_WORK_DIR/update.json")
  aws cloudformation update-stack --region "$REGION" --cli-input-json "file://$UPDATE_WORK_DIR/update.json" \
    --query StackId --output text >/dev/null
  rm -rf "$UPDATE_WORK_DIR"

  aws cloudformation wait stack-update-complete --region "$REGION" --stack-name "$STACK"
  api_url="$(aws cloudformation describe-stacks --region "$REGION" --stack-name "$STACK" \
    --query "Stacks[0].Outputs[?OutputKey=='ApiUrl'].OutputValue" --output text)"
  echo "Stack updated. Health check: ${api_url}api/health"
  curl -sS --max-time 30 "${api_url}api/health"
  echo
}
