#!/usr/bin/env bash
# Compare the whole push, including deletions. An absent base (new branch or
# force push) falls back to checking the built package against the registry.
set -euo pipefail
base=${1:?base revision}
if ! git rev-parse --verify --quiet "$base^{commit}" >/dev/null; then
  echo changed=true
elif git diff --quiet "$base" HEAD -- \
  ':(glob)packages/core/src/**/*.ts' ':(glob)packages/core/src/**/*.js' \
  packages/core/native/acl-reader.zig packages/core/package.json packages/core/tsconfig.json scripts/jsr/package-lock.json scripts/jsr/package.json \
  package.json package-lock.json scripts/jsr-package.mjs; then
  echo changed=false
else
  status=$?
  if (( status != 1 )); then exit "$status"; fi
  echo changed=true
fi
