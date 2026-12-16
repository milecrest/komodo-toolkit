#!/usr/bin/env bash
set -euo pipefail
arch=${1:?missing architecture}
log=$(mktemp)
stage=build

finish() {
  local status=$?
  trap - EXIT
  local result="Utility image linux/$arch passed"
  if (( status != 0 )); then
    result="Utility image linux/$arch failed during $stage (exit $status)"
  fi
  {
    printf '    %s\n' "$result"
    if (( status != 0 )); then
      # Prefer the package resolver or self-test diagnostics over BuildKit's
      # repeated shell command. Keep a fallback for other Docker errors.
      if grep -Eq 'unable to select packages|breaks: world|^FAIL:' "$log"; then
        grep -E 'unable to select packages|apache2-utils-[0-9]|breaks: world|^FAIL:' "$log" | awk '!seen[$0]++' | tail -10
      else
        tail -6 "$log"
      fi | cut -c1-300 | sed 's/^/    /'
    fi
  } | tee -a "${GITHUB_IMAGE_REPORT:-${GITHUB_STEP_SUMMARY:-/dev/null}}"
  rm -f "$log"
  exit "$status"
}
trap finish EXIT

docker build --platform "linux/$arch" --build-arg IMAGE_VERSION="$(cat images/infra-utility/VERSION)" --tag toolkit-utility:ci images/infra-utility 2>&1 | tee "$log"
stage="architecture check"
actual=$(docker image inspect --format '{{.Architecture}}' toolkit-utility:ci 2>"$log") || { cat "$log"; exit 1; }
if [[ "$actual" != "$arch" ]]; then
  echo "Expected $arch, found $actual" > "$log"
  exit 1
fi
stage=self-test
docker run --rm -i --network none --read-only --cap-drop ALL --security-opt no-new-privileges --user 65532:65532 --pids-limit 64 --memory 256m --tmpfs /tmp:rw,noexec,nosuid,nodev,size=32m,mode=1777 --tmpfs /work:rw,noexec,nosuid,nodev,size=64m,mode=1777 --entrypoint sh toolkit-utility:ci -s < images/infra-utility/selftest.sh 2>&1 | tee "$log"
