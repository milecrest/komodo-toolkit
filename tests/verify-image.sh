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

stage="exported ACL reader on native runner"
(
  work=$(mktemp -d)
  cid=
  trap 'if [[ -n $cid ]]; then docker rm "$cid" >/dev/null; fi; rm -rf -- "$work"' EXIT
  cid=$(docker create --network none --read-only --cap-drop ALL --security-opt no-new-privileges toolkit-utility:ci)
  docker cp "$cid:/opt/infra-acl" "$work/tools"
  docker rm "$cid" >/dev/null
  cid=
  touch "$work/sample"
  chmod 600 "$work/sample"
  reader=("$work/tools/loader" --library-path "$work/tools" "$work/tools/getfacl" --omit-header --absolute-names --)
  actual=$(LC_ALL=C "${reader[@]}" "$work/sample")
  [[ "$actual" == $'user::rw-\ngroup::---\nother::---' ]]
  # Verify access and directory default ACLs survive the exported reader.
  python3 - "$work" <<'PY'
import os, struct, sys
acl = struct.pack("<I", 2) + b"".join(struct.pack("<HHI", tag, mode, uid)
    for tag, mode, uid in [(1, 6, 0xffffffff), (2, 4, 12345), (4, 0, 0xffffffff),
                           (16, 4, 0xffffffff), (32, 0, 0xffffffff)])
os.setxattr(sys.argv[1] + "/sample", "system.posix_acl_access", acl)
os.setxattr(sys.argv[1], "system.posix_acl_default", acl)
PY
  LC_ALL=C "${reader[@]}" "$work/sample" | grep -E '^user:[^:]+:r--'
  LC_ALL=C "${reader[@]}" "$work" | grep '^default:user:'
)
