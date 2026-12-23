#!/bin/sh
# Image self-test. Runs INSIDE the utility image (build workflow and tests/utility):
#   docker run --rm -i --network none --read-only --cap-drop ALL --entrypoint sh <image> -s < utility/selftest.sh
# (the file is streamed in on stdin by the callers; it is not part of the image).
# Verifies every promised dependency exists and that nothing that must not be there is present.
set -eu
fail=0
ok() { printf 'PASS: %s\n' "$*"; }
bad() { printf 'FAIL: %s\n' "$*"; fail=1; }

python3 - <<'PY' && ok "python 3.12 with tomllib and PyYAML" || bad "python/tomllib/yaml"
import sys
assert sys.version_info[:2] == (3, 12), sys.version
import tomllib, yaml, ipaddress, json  # noqa: F401
assert yaml.__version__ == "6.0.4", yaml.__version__
assert yaml.safe_load("a: [1, 2]") == {"a": [1, 2]}
assert tomllib.loads('a = "b"') == {"a": "b"}
PY

h="$(printf 'selftest-password\n' | htpasswd -niBC 12 selftest 2>/dev/null)" || h=""
case "$h" in
  selftest:\$2y\$12\$*) ok "htpasswd produces a bcrypt (cost 12) hash" ;;
  *) bad "htpasswd bcrypt output unexpected" ;;
esac

[ "$(id -u)" != "0" ] && ok "runs as a non-root user ($(id -u))" || bad "running as root"
command -v tar >/dev/null 2>&1 && ok "tar available (input transfer)" || bad "tar missing"
command -v timeout >/dev/null 2>&1 && ok "timeout available" || bad "timeout missing"
if python3 -m pip --version >/dev/null 2>&1; then bad "pip is present in the image"; else ok "pip removed (no run-time installs)"; fi
for t in git curl node npm jq yq; do
  if command -v "$t" >/dev/null 2>&1; then bad "unexpected tool present: $t"; else ok "no $t"; fi
done
# Exercise the exported reader with no system getfacl on PATH.
acl=/opt/infra-acl
sample=$(mktemp)
chmod 600 "$sample"
if actual=$(LC_ALL=C "$acl/loader" --library-path "$acl" "$acl/getfacl" --omit-header --absolute-names -- "$sample") &&
   [ "$actual" = "$(printf 'user::rw-\ngroup::---\nother::---')" ]; then
  ok "relocatable getfacl reads mode 0600"
else
  bad "relocatable getfacl failed"
fi
rm -f "$sample"
exit "$fail"
