# Generic utility image — candidate contract

The extracted definition preserves the original candidate Python 3.12 Alpine digest, PyYAML wheel hashes and apache2-utils version. These are unverified inputs, not a published or validated image. The image includes no consumer scripts or settings. It runs as UID/GID 65532 and removes pip from the final image.

On a Docker-capable development host, from this directory:

```sh
docker build -t infra-utility:local-draft .
docker run --rm -i --network none --read-only --cap-drop ALL \
  --security-opt no-new-privileges --user 65532:65532 \
  --entrypoint sh infra-utility:local-draft -s < selftest.sh
```

The self-test checks Python, YAML, TOML, bcrypt, basic tools, non-root execution and the absence of several unnecessary tools. Verify both amd64 and arm64, dependency availability and licensing before release. Exact Alpine transitive dependency closure and base/build artifact reproducibility remain unverified. Consumer invocation and immutable registry digest publication are pending; do not use the local draft tag as a production pin.
