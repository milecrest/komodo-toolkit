#!/usr/bin/env bash
# Called only from the canonical main push job. Never rebuild in the publisher.
set -euo pipefail
image=ghcr.io/milecrest/infra-utility
# These are the files consumed by docker build and its IMAGE_VERSION argument.
inputs=$(sha256sum images/infra-utility/{Dockerfile,requirements.txt,VERSION} | sha256sum | cut -d' ' -f1)
tag="$image:inputs-$inputs"
inspect_index() {
  docker buildx imagetools inspect "$tag" --format '{{json .Manifest}}'
}

lookup() {
  local errors="$RUNNER_TEMP/utility-lookup.err"
  if inspect_index > /dev/null 2>"$errors"; then
    echo true
  elif grep -Fq "HEAD request to https://ghcr.io/v2/milecrest/infra-utility/manifests/inputs-$inputs: 403 Forbidden" "$errors"; then
    echo unknown
  elif grep -Fq "$tag: not found" "$errors" || grep -Eiq 'manifest unknown|manifest_unknown|404 Not Found' "$errors"; then
    echo false
  else
    cat "$errors" >&2
    return 1
  fi
}

access_hint() {
  echo "Check GHCR package infra-utility → Package settings → Manage Actions access. Grant milecrest/komodo-toolkit Write if the package exists. Otherwise check package creation policy and the job's Packages permission." >&2
}

case "${1:-}" in
  lookup)
    state=$(lookup)
    if [[ "$state" == unknown ]]; then
      echo "GHCR denied the initial manifest HEAD. Will stage one verified image and retry before publishing the index."
    fi
    echo "exists=$state" >> "$GITHUB_OUTPUT"
    exit 0 ;;
  release) ;;
  *) exit 2 ;;
esac

status=Reused
expected='[]'
if [[ ${EXISTS:?missing registry lookup} == false || "$EXISTS" == unknown ]]; then
  refs=()
  for arch in amd64 arm64; do
    docker image load -i "$RUNNER_TEMP/verified-utility/$arch.tar"
    actual=$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "toolkit-utility:ci-$arch")
    [[ "$actual" == "linux/$arch" ]] || { echo "Unexpected platform $actual for $arch" >&2; exit 1; }
    native="$tag-$arch"
    if [[ "$EXISTS" == unknown ]]; then
      # Never write to a release tag on the strength of a 403.
      native="$image:bootstrap-${GITHUB_RUN_ID:?}-${GITHUB_RUN_ATTEMPT:?}-$arch"
    fi
    docker image tag "toolkit-utility:ci-$arch" "$native"
    if ! docker image push --platform "linux/$arch" "$native" 2>&1 | tee "$RUNNER_TEMP/push-$arch.log"; then
      access_hint
      exit 1
    fi
    if [[ "$EXISTS" == unknown ]]; then
      EXISTS=$(lookup)
      case "$EXISTS" in
        true) break ;;  # Validate and reuse the existing index below.
        false) ;;       # The tag is now confirmed missing.
        *) access_hint; exit 1 ;;
      esac
    fi
    digest=$(sed -nE 's/.*digest: (sha256:[0-9a-f]{64}).*/\1/p' "$RUNNER_TEMP/push-$arch.log")
    [[ "$digest" =~ ^sha256:[0-9a-f]{64}$ ]] || { echo "No verified $arch digest" >&2; exit 1; }
    refs+=("$image@$digest")
    expected=$(jq -c --arg d "$digest" '. + [$d]' <<<"$expected")
  done
  if [[ "$EXISTS" == false ]]; then
    docker buildx imagetools create --tag "$tag" "${refs[@]}"
    status=Published
  fi
elif [[ "$EXISTS" != true ]]; then
  exit 2
fi

# Return the registry's index digest, never a single-platform or JSR digest.
index=$(inspect_index)
digest=$(jq -er --argjson expected "$expected" '
  select(([.manifests[].platform | .os + "/" + .architecture] | sort) == ["linux/amd64","linux/arm64"])
  | select(all(.manifests[]; .digest | test("^sha256:[a-f0-9]{64}$")))
  | select(($expected | length) == 0 or (([.manifests[].digest] | sort) == ($expected | sort)))
  | .digest | select(test("^sha256:[a-f0-9]{64}$"))
' <<<"$index") || { echo "Invalid utility image index for $tag" >&2; exit 1; }
printf 'status=%s\ntag=%s\nreference=%s@%s\n' "$status" "$tag" "$image" "$digest" >> "$GITHUB_OUTPUT"
