# Verification history — Drafts 1–3, December 7, 2026

For current status see [Implementation progress](../IMPLEMENTATION-PROGRESS.md). This file retains earlier verification evidence; earlier statements about the plan refer to the historical drafts. Revision 1.9 applied to these historical drafts. The current approved revision 1.13 is preserved unchanged in the current source archive.

## Results

- `npm test`: 11 passed, 0 failed, Node 22.16.0 / globally installed TypeScript 5.8.3.
- `sh -n images/infra-utility/selftest.sh`: passed (syntax only, not execution).
- `npm ci --offline --ignore-scripts --no-audit --no-fund`: failed, compiler 5.7.3 absent from cache (`ENOTCACHED`).
- Docker, Deno and a disposable Komodo environment unavailable. Container builds, actual terminal behavior, bundled Action compatibility and live API tests not run. No consumer baseline suite was executed.
- The supplied source snapshots had no identifiable LICENSE file. The draft incorporates adapted source at the request of the source provider; redistribution permission and final license are not established. No source archive or package has been publicly published. Do not publish until rights are confirmed.

## Shared functionality inventory

Three supplied source snapshots were inspected read-only. They showed distinct Action runtime implementations, configuration semantics, terminal workflows, Git and deployment guards, and shared test patterns. The utility image was already generic. Broad error substring matching in one runtime was unsuitable for permission-sensitive lookups; the stricter identity-specific approach was used instead. The overlapping env parsers disagree about quoting, duplicates and empty values; the draft deliberately defines a literal dialect instead of pretending these contracts are identical. Application-specific workflow logic, server names, credentials, data paths, ownership policies and deployment state are not imported.

| Approved area | Draft status / remaining work |
|---|---|
| Action basics | Initial shell/encoding/hash/redaction/timeout/argument helpers. Progress, bounded output and cleanup remain. |
| Komodo API | Narrow variable/Update helpers; native client for ordinary calls. Resource and tag identity helpers pending. |
| Terminals | Pending real capability check and scoped adapters; no confidential prompt assumption. |
| Operation safety | Wait bounds implemented; scoped locks, atomic files and cleanup pending. |
| Configuration | Literal env and scalar projection implemented; schema/defaults, structured formats and full projection pending. |
| Git | Pending extraction of generic Git/revision/checkout/PR operations; native approval stays caller-owned. |
| Resources | Pending native definition validation/rendering and reference checks. |
| Host/storage | Pending path/tool/permission/mount and safe staging helpers. |
| Docker/Compose | Pending native capability checks and inspection; no scheduler. |
| Utility execution | Dockerfile and self-test present; safe runtime invocation and verification pending. |
| Packaging/generation | Pending self-contained Action bundle, native resource output and manifest processing; no CLI. |
| Test support | Initial strict API fixture and Node tests; terminal/host/Docker fixtures and regression summaries pending. |
| Onboarding | Pending forms, manifest and minimal scaffold using the same configuration file. |

## Official contract checks

The upstream Action documentation describes an injected native client and terminal execution; the client source shows Update polling via `GetUpdate`. The documented variable entity includes name, value and `is_secret`, and the write methods return the variable. These are documentation checks, not real runtime tests or a supported-version claim.

- https://komo.do/docs/automate/procedures
- https://github.com/moghtech/komodo/blob/main/client/core/ts/src/lib.ts
- https://docs.rs/komodo_client/2.3.2/komodo_client/api/read/type.GetVariableResponse.html
- https://docs.rs/komodo_client/2.3.2/komodo_client/api/write/type.UpdateVariableValueResponse.html

The source archive is deliberately private, and version `0.1.0-draft.1` is not a stable contract. No release or compatibility gate is marked complete. Historical fixtures and independent version coexistence checks must be established before stable publication. Registry names, CI pins, public licensing, compiler lock install, image digest and real runtime matrix remain open.

## Draft 2 verification update

The earlier table is the historical draft.1 baseline; the following records current progress. The exact same approved plan continues in `IMPLEMENTATION-PLAN.md`.

- `npm test`: 24 passed, 0 failed, 0 skipped (Node 22.16.0, global TypeScript 5.8.3, Python 3.13.5, Git 2.47.3). The original 11 tests were retained. New coverage includes schema/defaults/conditions, prompts and cancellation, deterministic exact manifest outputs, real Python TOML parsing and injection-looking strings, negative bundle fixtures, host/utility argument validation, a real temporary Git repository, atomic writes and symlink refusal, terminal failure and cleanup fixtures, nested projection, bounded POSIX commands and proposed config formatting.
- `npm pack --dry-run --ignore-scripts --workspace @komodo-toolkit/core --workspace @komodo-toolkit/testkit`: succeeded for both; not a clean installed-package or registry test.
- `sh -n images/infra-utility/selftest.sh`: passed syntax only; image unchanged.
- `npm view zod version --fetch-retries=0 --fetch-timeout=2500`: failed `EAI_AGAIN`; no new dependency was added and locked compiler install remains unverified. No real esbuild, Docker, Deno or disposable Komodo environment.
- Native Resource Sync TOML, ordinary variables and Action fields were cross-checked with https://komo.do/docs/automate/sync-resources and https://docs.rs/komodo_client/latest/komodo_client/entities/action/struct.ActionConfig.html. The native terminal adapter is experimental; actual input, output, race, cancellation and cleanup semantics require live testing.

| Area | Current status / remaining work |
| --- | --- |
| Action basics | Existing primitives, terminal output limit and POSIX runner. Progress/cleanup refinements and real runtime pending. |
| Komodo API | Existing variable/Update helpers; resource identity, tags, and validated JSON read contracts remain. |
| Terminals | Noninteractive command adapter mocked; generated text prompts use supplied line transport. Actual interactive Komodo transport and confidential input not implemented. |
| Operation safety | Atomic file writes in trusted directories, command limits; locks and real remote cleanup pending. |
| Configuration | Scalar schema, forms, env/JSON proposed contents, flat/nested projection. Duplicate-safe JSON, YAML/TOML parsing and established schema validator pending. |
| Git | Exact revision reads and GitHub identity; trusted checkout ACL/metadata and PR helpers pending. |
| Resources | Native Action/variable serialization and explicit scalar TOML templates. Full native/reference validation pending. |
| Host/storage | Canonical path/owner/mode checks via caller adapter; actual ACL/mount validation and safe script execution pending. |
| Docker/Compose | Capability selection and inspect helpers mocked; daemon/context, pull/digest, network and readiness checks pending. |
| Utility execution | Restrictive argv and stdin helper; actual image build and container behavior pending. |
| Packaging/generation | Versioned manifest and pure output, bundler adapter tested with fixture. Actual bundle, artifact installation and native validation pending. |
| Test support | API and command fixtures; native terminal/Periphery/container fixtures and concise regression reporting remain. |
| Onboarding | Generic example, form engine and manifest; fuller minimal scaffold and native workflow examples remain. |

Known limitations: manifest input JSON uses native JSON.parse (duplicate keys not rejected); trusted templates are not full native schema validation; the form IO adapter is not a Komodo terminal transport; terminal cleanup/ownership races and Docker remote cleanup are not proven safe on a live system; trusted path checks alone do not verify ACLs or prevent races in attacker-controlled directories. Exact pinned package and image build, actual bundle, real integration, protected CI, licensing and release compatibility gates remain open. No phase is complete and no public release is authorized. No consumer repository was modified.

## Draft 3 verification update (supersedes prior pending-status tables)

- `npm test`: 42 passed, 0 failed, 0 skipped, including the 24 unchanged historical tests. Node 22.16.0, global TypeScript 5.8.3, Python 3.13.5, PyYAML 6.0.3, Git 2.47.3. New tests exercised real Git, Linux flock, Python data-only parsing, POSIX terminal-question shell, canonical file reads and offline GitHub/Komodo/Docker request fixtures. Exact projection and no hidden writes remain tested. See [test output](draft-3-test-results.txt).
- `sh tests/package-smoke.sh`: both actual draft.3 npm tarballs packed, installed into a fresh offline consumer and imported via package exports; passed. Separately rebuilt draft.2, packed both versions, installed each in a different temporary consumer root and imported both in one Node process; exact nested projection passed for both and the newer API remained absent from draft.2. This is a limited pre-release coexistence check, not protected stable-contract or published-registry verification.
- Shell syntax checks for utility self-test and package smoke passed. CI YAML parsed locally; no hosted CI job was executed. Validation workflow has read-only permissions, pinned action commits and a hashed Python test-only wheel. No publishing path is enabled. The hosted runner is not a completely pinned reproducible environment.
- Locked compiler installation remains blocked: offline npm cache lacks the exact 5.7.3 artifact. Docker, Deno, real esbuild and a disposable Komodo server are unavailable. No real native terminal/API, Docker/container, amd64/arm64 image build, bundle, live Resource Sync or release-integrity test was performed. `getfacl` was unavailable, so ACL checks are fixture-only. No consumer baseline suite was run. Licensing and final package ownership remain unverified.

| Area | Draft 3 current implementation / remaining |
| --- | --- |
| Action/API | Exact JSON variable validation, identity checks, prior polling/redaction/timeout helpers. Real API, progress/error contract and native cancellation verification remain. |
| Terminal | Native public-input adapter and local POSIX script tested through mocked callbacks. Actual PTY, cleanup races and confidential input remain unverified; no secret entry supported. |
| Operation safety | Scoped flock, canonical trusted reads, atomic writes; real remote cleanup and hostile path race/ACL protections remain caller/environment-dependent. |
| Configuration | Strict JSON, scalar schema, env/JSON generation, standalone data-only YAML/TOML parser. Direct YAML/TOML manifest generation/editing and established schema validator evaluation remain. |
| Git | Exact approved blob, trusted checkout probe, bounded same-repo GitHub PR lookup/create/edit. Real API permissions, full host trust proof and live tests pending. |
| Resources | Native TOML output and explicit parsed-resource identity/reference/tag checks. Full version-specific native schema validation and actual Resource Sync pending. |
| Host/storage | Tools, canonical path, mode, mount and POSIX ACL probes; NFSv4, actual ACL and staging/script trust checks remain. |
| Docker/utility | Native context, Compose config, exact digest verification, CIDR overlap and ownership-labelled cleanup on failure. Actual Docker, network discovery and readiness/connectivity, daemon overrides and late-create risks remain. |
| Packaging/onboarding | Minimal scaffold and safe reader; bundle adapter only mocked. Actual bundling, native integration fixture, richer documented composition remain. |
| Test/release | Prompt mock, 42 tests, local tarball installation/coexistence and non-publishing CI definition. Protected compatibility baselines, real supported runtime matrix, image verification, release/publish integrity and licensing still block release. |

All source artifacts remain private draft candidates, not stable releases. No consumer repository is modified. No phase has completed its full mandatory gate.
