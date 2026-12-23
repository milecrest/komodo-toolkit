# Generic utility image — candidate contract

The extracted definition preserves the original candidate Python 3.12 Alpine digest, PyYAML wheel hashes and apache2-utils version. These are unverified inputs, not a published or validated image. The image includes no consumer scripts or settings. It runs as UID/GID 65532 and removes pip from the final image.

On a Docker-capable development host, from this directory:

```sh
docker build -t infra-utility:local-draft .
docker run --rm -i --network none --read-only --cap-drop ALL \
  --security-opt no-new-privileges --user 65532:65532 \
  --entrypoint sh infra-utility:local-draft -s < selftest.sh
```

The self-test checks Python, YAML, TOML, bcrypt, basic tools, non-root execution and the absence of several unnecessary tools. Verify both amd64 and arm64, dependency availability and licensing before release. Exact Alpine transitive dependency closure and base/build artifact reproducibility remain unverified. Use the published index digest for production.

## Relocatable ACL reader

The image exports Alpine getfacl, libacl and the matching musl loader under
`/opt/infra-acl`. The native amd64 and arm64 image jobs exercise the reader.
Consumers must pin a reviewed image digest before executing its tools.
Copy this directory from a stopped container into a private temporary directory,
then invoke the loader with `--library-path` pointing there. This lets the reader
inspect the caller's actual filesystem and preserves extended and default ACL
reporting. No host root mount or Docker socket inside the utility is needed.
Remove the container and temporary files after inspection.

## GHCR publication

After package and both native image checks pass on a push to the canonical
repository's `main` branch, the publisher loads the verified images and publishes
one Linux amd64/arm64 index at `ghcr.io/milecrest/infra-utility`. Pull requests
and manual verification runs cannot publish. JSR publication remains independent.

The `inputs-<hash>` tag identifies the Dockerfile, requirements.txt and VERSION.
Update that input list in `scripts/publish-utility.sh` if the build starts
consuming more files. An existing valid index is reused. The workflow does
not move `stable` or `latest`. Copy the full **GHCR image pin** from the final
summary. The per-architecture staging tags and JSR code hash are separate.

The job uses the repository's GitHub token. If the package already exists,
grant the Toolkit repository write access under its Actions access settings.
Check package visibility or registry pull credentials before deploying.

If GHCR denies the initial manifest HEAD with HTTP 403, the publisher pushes
the verified amd64 image under a unique `bootstrap-<run>-<attempt>-amd64`
tag and retries the lookup. This tag remains in GHCR. Only a confirmed missing
index permits publication. An existing index is validated and reused.
If the push or retry is denied, check **Package settings → Manage Actions access**
for `milecrest/komodo-toolkit` with Write access and check package creation policy.
