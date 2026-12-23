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

## Relocatable ACL reader

The image exports Alpine getfacl, libacl and the matching musl loader under
`/opt/infra-acl`. The native amd64 and arm64 image jobs exercise the reader.
Consumers must pin a reviewed image digest before executing its tools.
Copy this directory from a stopped container into a private temporary directory,
then invoke the loader with `--library-path` pointing there. This lets the reader
inspect the caller's actual filesystem and preserves extended and default ACL
reporting. No host root mount or Docker socket inside the utility is needed.
Remove the container and temporary files after inspection.

The verification workflow builds local images only. Publish the reviewed
multi-architecture image through the normal image release process and record
its index digest for the consumer. The JSR package is unchanged.
