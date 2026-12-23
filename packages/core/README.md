# Komodo Toolkit

Development builds of the core library for Komodo integrations. Select an exact prerelease on the Versions tab. Use the root module for Action helpers and subpaths such as `/json` or `/manifest` for individual modules. The `/local-command` and `/files` modules are for trusted build environments.

See the [source repository](https://github.com/milecrest/komodo-toolkit) for the API guides, usage examples and verification limitations. This is a development preview.

The optional `/truenas` subpath targets TrueNAS SCALE 25.10.8 (API v25.10.5) and 25.04.2.6 (API v25.04.2). Read the [provisioning guide](https://github.com/milecrest/komodo-toolkit/blob/main/docs/truenas.md) before enabling it. The managed operation checks the intended dataset at runtime. Verify deployment-specific workload access separately.

The JSR subpath `@milecrest/komodo-toolkit/acl-reader` exports `verifyProtectedPathAcl` with the same policy and result as the root helper. It supplies a static Linux x86-64 or ARM64 POSIX ACL reader instead of requiring getfacl. The runner needs an executable root-owned /tmp (1777), uname, mktemp, base64, sha256sum, chmod, rm and rmdir. The helper verifies the reader digest before execution and removes its private temporary directory on exit. Unsupported or unverifiable ACLs block the check. ZFS still requires the existing dataset ACL-type checks.
