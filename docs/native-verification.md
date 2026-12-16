# Native compatibility verification (not yet passed)

These are repository-local tests and manual disposable-environment steps. They are not a distributed CLI, runtime service, consumer management feature, or authorization to operate on a production server. Offline fixtures do not establish a supported Komodo version matrix. Never run these tests on a production instance, with real secrets or with deletion of unrelated resources enabled.

## 1. Build with reviewed, immutable tools

Use `npm ci --ignore-scripts` and `npm run build` with the project's exact lock. Separately provision a verified, caller-selected esbuild module (including its platform binary and dependency lock) and a verified Deno executable matching the candidate Komodo runtime. The test compares exact versions but does not install or attest the tool binaries. Supply only trusted absolute paths and versions from independently verified release artifacts. The registry is unavailable in the draft environment, so no unverified dependency or version has been added to the core package.

Set `TOOLKIT_ESBUILD_MODULE` to the installed esbuild JS module, `TOOLKIT_ESBUILD_VERSION` to its exact version, `TOOLKIT_DENO` to the installed Deno binary, and `TOOLKIT_DENO_VERSION` to its exact version. Optionally set `TOOLKIT_NATIVE_OUTPUT_DIR` to an existing empty canonical absolute directory to retain fixture outputs. From the repository root run:

```sh
node tests/native/verify-bundle.mjs
```

The test builds both synthetic Action entries twice with the actual pinned bundler, checks deterministic generation and single-file output with no unresolved imports, parses generated native TOML, and runs the read-only generated Action inside an async function body (like Core) in actual Deno without additional permissions or dependency downloads, using only a synthetic native API object. It checks the exact application-declared JSON projection and form result. The optional output directory receives the generated variable, Actions, native Procedure and existing form schema. This is not a live native Core/Periphery test. A missing tool or failed check is a failure, not a skipped success. The fixture is not bundled/executed by ordinary offline `npm test`; the offline tests use a source-passthrough callback solely to check generated resource structure.

## 2. Validate against the exact native resource schema

Komodo's v2.2.0 release notes identify `/schema/resources.json` as the native resource schema endpoint hosted by Core. See [upstream release notes](https://github.com/moghtech/komodo/releases/tag/v2.2.0). Obtain a schema from the **exact** target disposable Core version or a verified matching source artifact; do not substitute a floating latest schema. Preserve its bytes and independently verify its digest. The generated resource schema is an additional static check, not proof that the live server accepts/applies resources. For older versions without this endpoint, use that version's verified native validation mechanism instead.

In an isolated Python environment with a fully pinned and hash-verified `jsonschema` dependency closure (including `referencing`), set `TOOLKIT_JSONSCHEMA_VERSION` and `TOOLKIT_RESOURCE_SCHEMA_SHA256` to the reviewed exact version and schema hash, then run:

```sh
python3 tests/native/verify-resource-schema.py /absolute/pinned/resources.json /absolute/fixture/variables.toml /absolute/fixture/actions.toml /absolute/fixture/procedure.toml
```

The verifier requires an explicit supported JSON Schema dialect, validates the schema, uses the established validator on actual parsed TOML and blocks external reference retrieval. `python3 tests/native/test-resource-schema.py` exercises the verifier against a synthetic schema only; passing that test does not prove compatibility with the Komodo schema. Python validator dependencies are test-only and not added to the core library, utility image or default CI dependency closure. Before claiming release support, pin those dependencies in the chosen verification environment and run this gate against the actual target schema.

## 3. Verify real native behavior on disposable infrastructure

Prepare a fresh isolated Core, database and Periphery using the official instructions and immutable image/binary pins for the exact versions being verified. Do not use an existing instance, host root mount, production Docker socket or live credentials. Record exact Core, Periphery, Deno, OS, shell, Docker/Compose, image and schema versions/digests. [Native resources](https://komo.do/docs/automate/sync-resources), [Procedures and Actions](https://komo.do/docs/automate/procedures), and [native TypeScript client](https://github.com/moghtech/komodo/blob/main/client/core/ts/src/lib.ts) are reference material, not runtime test evidence.

- In the disposable instance, register a test server named `toolkit-native-fixture-server` (the name is declared in `tests/native/settings.env`). Use a test account with only the permissions needed for these fixtures. Do not apply fixtures to any other environment. Review generated files; configure a native Resource Sync for only the three generated TOML files, with unmatched-resource deletion and automatic deployment disabled. Configure one variable writer (the sync). Check that the variable is ordinary and exactly `{"port":8080,"server":"toolkit-native-fixture-server"}`; the source `NAME` must be absent. Native sync is caller-controlled, not invoked by any script here.
- Explicitly run `toolkit-native-fixture-procedure`. Its only stage runs the read-only Action. Require a successful native Update and `TOOLKIT_NATIVE_ACTION_OK` in the output. Verify no extra variables/resources or filesystem changes.
- Explicitly run `toolkit-native-fixture-terminal`. It exercises real shell argv/stdin, separate UTF-8 output and nonzero exit code, then opens a separate public-input form. Open the named test-server terminal; enter `:default`, then `yes`. Require `TOOLKIT_NATIVE_TERMINAL_OK`, original variable contents, and both uniquely allocated temporary terminals removed. Repeat independently with cancellation, an invalid input, timeout and denied terminal permission; require accurate failure/cancellation and verify actual cleanup. A terminal deletion request is not proof of process termination. Investigate any remaining terminal or process before repeating. Confidential input remains unsupported until verified; do not enter real secrets.
- In separate isolated cases, verify ordinary variable create/update/absence, permission errors, guarded create and update with an explicit description, refusal to touch a foreign/unmarked/secret variable, duplicate native create behavior, invalid variable names, the exact 500-character name and 10,000-character value boundaries (including multibyte text), and verify the variable description and JSON content afterward. Test native Resource Sync separately with collision preflight; do not assume native sync enforces the helper. Verify Update polling, actual Docker execution and restrictive flags, pinned image distribution, ACL/mount/checkout trust and cleanup. Record raw evidence. Tear down only the disposable test environment after review. A successful fixture run does not replace all mandatory release gates in the approved plan.

Draft 12 exercised the supplied actual Periphery 2.3.4 binary through its native authenticated WebSocket and terminal RPCs (see section 5), using a test-only bridge rather than Core. The full Core-mediated integration described above has not been run. The inspected native TypeScript terminal client returns after its exit callback; malformed completion sequences are rejected in the offline adapter tests. Upstream terminal framing reports (https://github.com/moghtech/komodo/issues/1289) reinforce the need to test the exact supported Core/Periphery versions, not to assume a workaround or retry is safe. Do not record a passed runtime version until these checks actually succeed.


## 4. Verify the actual digest-pinned utility helper

In a disposable Docker-capable environment, use a reviewed immutable utility image already present in the local Docker image store. The test is deliberately not a tag-based substitute for the package's immutable digest requirement. Do not use a production daemon. Confirm the selected local context and unset Docker endpoint overrides. Run the repository-local test:

```sh
TOOLKIT_NATIVE_DISPOSABLE_DOCKER=yes \
TOOLKIT_NATIVE_DOCKER_CONTEXT=YOUR_DISPOSABLE_CONTEXT \
TOOLKIT_NATIVE_UTILITY_IMAGE=REGISTRY/UTILITY@sha256:YOUR_VERIFIED_DIGEST \
node tests/native/verify-utility.mjs
```

It checks the local context, immutable repository digest, real `runUtility` invocation, literal public stdin, exact Python 3.12, non-root UID/GID, no effective capabilities, no-new-privileges, read-only root and input mount, no network except loopback, temporary writable directories and unchanged host input. It creates only a temporary synthetic file and a caller-authorized disposable container. The image's separate self-test checks the pinned PyYAML version and expected tools. Neither the digest-pinned execution test nor the image self-test has been run locally in Draft 6. Actual container timeout/late-create cleanup, real supported architectures and full dependency closure remain additional gates.

## 5. Supplied native binaries and local Linux PTY

The repository-local `tests/native/verify-periphery.mjs` test requires executable, independently trusted artifacts at canonical absolute paths. Set `TOOLKIT_NATIVE_KOMODO_VERSION`, `TOOLKIT_NATIVE_PERIPHERY`, `TOOLKIT_NATIVE_PERIPHERY_SHA256`, `TOOLKIT_NATIVE_KM` and `TOOLKIT_NATIVE_KM_SHA256`, then run `node tests/native/verify-periphery.mjs` after building. Run only in an isolated environment without production resources. It checks hashes and executable version output, creates a temporary loopback-only Periphery instance, tests its version endpoint and toolkit TCP/readiness helpers, and cleans up. Draft 12 passed with supplied x86-64 version 2.3.4 binaries. For exactly v2.3.4 the test additionally uses a test-only bridge to the native Periphery wire protocol, authenticating using an isolated synthetic legacy passkey. It invokes GetVersion, creates real server terminals, executes the toolkit’s command runner and public form adapter, forwards synthetic operator input, and verifies exact cleanup while preserving an unrelated fixture terminal. The bridge is not a production client and is not exported or packaged. It is not a test of the Core HTTP API, native Action runtime, PKI login, Core permissions or real browser input. Other versions receive only the original smoke check with an explicit NOT RUN message for the unreviewed wire protocol. The `km` executable is a client, not a Core server. It does not substitute for section 3. The actual binaries are not shipped.

The ordinary Linux regression suite also runs a real local PTY using Python's standard library, modelling the version 2.3.4 single-line native command wrapper. This regression exercises long UTF-8 input with separate output streams and native exit-code framing, but simulates Core callbacks. A real Core-mediated terminal test remains required.

Draft 12 protocol references (v2.3.4): [connection server](https://github.com/moghtech/komodo/blob/v2.3.4/bin/periphery/src/connection/server.rs), [transport envelopes](https://github.com/moghtech/komodo/tree/v2.3.4/client/periphery/rs/src/transport), [terminal RPC](https://github.com/moghtech/komodo/blob/v2.3.4/bin/periphery/src/api/terminal.rs), [terminal message types](https://github.com/moghtech/komodo/blob/v2.3.4/client/core/rs/src/entities/terminal.rs), and [encoding](https://github.com/moghtech/komodo/tree/v2.3.4/lib/encoding/src). The test bridge is independently written against these wire contracts; no upstream implementation code or executable is redistributed.

## 6. Verify the supplied matching source checkout

Draft 13 adds two repository-local checks, not distributed library functionality. Supply a trusted canonical absolute directory containing the matching upstream source checkout. Independently verify the source archive and schema hash; do not download or execute arbitrary source. Build the toolkit first.

```sh
TOOLKIT_NATIVE_SOURCE=/absolute/verified/komodo-2.3.4 \
node tests/native/verify-source-client.mjs

TOOLKIT_NATIVE_SOURCE=/absolute/verified/komodo-2.3.4 \
TOOLKIT_JSONSCHEMA_VERSION=YOUR_PINNED_VERSION \
TOOLKIT_RESOURCE_SCHEMA_SHA256=YOUR_VERIFIED_SCHEMA_DIGEST \
node tests/native/verify-source-schema.mjs
```

The first compiles the actual upstream TypeScript client with the toolkit's declarations and executes that client against isolated loopback fixture endpoints. Only the unrelated authentication dependency is stubbed; no login/auth server is exercised. It checks exact HTTP operations, guarded variable writes/refusals, Update polling, and actual upstream terminal-stream parsing. `TOOLKIT_TSC` can select a separately verified compiler. The second validates generated example/fixture resources and the native Procedure using the supplied `ui/public/schema/resources.json` and the existing digest-checked schema verifier. The native source schema exposes singular resource collection names while the Rust deserializer also accepts plural names; the verifier canonicalizes those known aliases and rejects conflicting aliases before validating. It also tests invalid native field types. Action source is passed through deliberately for static resource validation; no actual bundler or Deno is used.

Both checks passed using the supplied 2.3.4 source archive; they do not substitute for real Core execution or release-pinned tools. Source paths used in the audit: `client/core/ts/src/{lib,terminal,types}.ts`, `client/core/rs/src/entities/{mod,toml,update,user,variable}.rs`, `bin/core/src/api/{read/variable,write/variable,write/terminal,execute/action,terminal}.rs`, `bin/core/src/helpers/{query,terminal,validations}.rs`, `bin/core/src/resource/{mod,stack,build,deployment,repo}.rs`, `bin/core/src/sync/variables.rs`, `lib/interpolate/src/lib.rs`, and `xtask/src/generate/resource_schema.rs`. No upstream GPL source or schema is redistributed with the toolkit; the tests read the supplied source in temporary storage only.


Draft 14 extends these existing tests with a sustained-output case against the actual Periphery binary (355,000 bytes of combined stdout/stderr, including literal native protocol sentinels and UTF-8), native provider account and tag response shapes through the actual upstream TypeScript client and synthetic HTTP endpoints, and rejection of unknown top-level native resource collection names. The schema verifier deliberately applies a stricter root-key check to the supplied complete native schema: Rust ignores unknown root keys and the generated schema does not forbid them. This catches misspellings; it does not make the schema a complete semantic validator. All of these checks passed locally with the supplied 2.3.4 artifacts; no Core runtime test or real esbuild/Deno execution is implied.


Draft 15 reproduced an actual Periphery failure when a generated form label began with the native exit-marker prefix. After the correction, the same fixture passed with a reserved-marker label and all three literal reserved-marker answers entered after prompt display. The actual upstream TypeScript client also accepted the corrected form output through synthetic HTTP streaming. These are distinct checks; Core-to-Periphery mediation and real browser timing remain unverified. The marker regression is included in the ordinary Node suite.

Draft 16 extends the native Periphery fixture with actual remote atomic file publication, exact UTF-8 bytes and permissions, existing-file and directory refusal, explicit replacement and missing-tool diagnostics. The upstream client fixture compiles the new resource-preflight and verified-pull interfaces and exercises their request/Update shapes against synthetic endpoints. The optional pinned utility test additionally exercises multi-file archive extraction with more than 24 KiB; it requires a real disposable Docker daemon and was not run in this environment. Actual Core, Action interpolation/bundling and Docker remain release gates. See the implementation progress report for precise results.


## 7. Real read-only network checks on disposable Docker

Draft 17 adds a repository-local gate for the new network convenience functions. Build first, then use an independently verified **disposable local Unix-socket Docker daemon**, with IPv4 and IPv6 bridge support, and no production workloads or Docker endpoint environment overrides:

```sh
TOOLKIT_NATIVE_DISPOSABLE_DOCKER=yes \
TOOLKIT_NATIVE_DOCKER_CONTEXT=YOUR_DISPOSABLE_CONTEXT \
node tests/native/verify-networks.mjs
```

The fixture refuses pre-existing conflicts, creates one labelled isolated dual-stack network using the documented test CIDRs, checks live daemon identity and fresh read-only inspection, overlaps, exact exclusions and property mismatch rejection, and attempts cleanup only of its verified full-ID fixture. The test harness creates/deletes its own fixture; the distributed networking functions do not. Run only on a fresh disposable daemon. If creation or cleanup is ambiguous, inspect the disposable environment before repeating. This gate is syntax-checked but not executed locally in Draft 17 because Docker is unavailable. It does not establish support for every Docker driver or remote Docker configuration.

The Draft 17 native Periphery test additionally exercises filesystem-only Git metadata validation through the real terminal transport (including NUL-delimited output, hard-linked config rejection and external alternates) and shared hostname validator retry. The read-only generated Action fixture now exercises enhanced redaction and a selected hostname validator. The actual bundler gate conservatively rejects unintended double-opening-bracket interpolation delimiters in these synthetic bundles; this is not a replacement for real Core interpolation and Deno execution. No intentional native substitutions appear in these fixture Actions. The real bundler gate remains unexecuted in this environment.


## 8. Actual Compose and GitHub read verification

Build first. The Compose gate needs an installed Compose version 2 or newer; it checks explicit and Periphery-aligned selection, rejects an incompatible minimum without fallback, and validates a synthetic native Compose file (config only). Run separately for each installed implementation:

```sh
TOOLKIT_NATIVE_COMPOSE_MODE=plugin node tests/native/verify-compose.mjs
TOOLKIT_NATIVE_COMPOSE_MODE=standalone node tests/native/verify-compose.mjs
```

No container, network, image pull or Compose deployment is created. The image reference is an inert synthetic digest.

For the live read-only GitHub gate, use a trusted, reviewed local toolkit Git checkout and set `TOOLKIT_NATIVE_GITHUB_REPOSITORY` (owner/repository), `TOOLKIT_NATIVE_GITHUB_BRANCH`, `TOOLKIT_NATIVE_GITHUB_COMMIT` (the full SHA of the reviewed local commit) and `TOOLKIT_NATIVE_GITHUB_TOKEN` (a caller-provided read-only repository token via a secure environment mechanism). Do not paste credentials into source, terminal recordings or command arguments. Then run:

```sh
node tests/native/verify-github.mjs
```

It independently reads a tracked fixture and its directory listing from local Git at the specified commit, resolves the selected remote branch, retrieves the same file and listing from that exact remote commit, and compares the bytes and complete path list. A branch may move during a run; its resolved SHA is not used as a substitute for the reviewed commit. It never executes remote content, writes to GitHub or prints downloaded contents or the token. CI invokes this gate only on main pushes, with its own read-only repository token; branch protection/review still must be configured by the maintainer. The Compose, Docker network and live GitHub gates are wired into validation-only CI but unexecuted locally in Draft 18.

The native Periphery fixture also checks rejection of Git-recognized inline worktree assignments and BOM-prefixed include sections. These are distinct from full Git configuration sandboxing, which is outside scope.

The Draft 18 native Periphery gate additionally runs actual host-side archive staging via the supplied binary, using a deliberately synthetic Docker endpoint that executes the real Python extractor against a separate fixture directory. With the original 64 KiB terminal runner it reproduced a file-size-limit failure; the corrected helper rejects the archive before transfer and succeeds with the separately configured 1 MiB runner. The fixture transfers more than 24 KiB without sending those file bytes through the Core-style command input. This does not verify real Docker isolation, daemon paths, pinned image execution, or the larger maximum staging size. The actual source-client fixture now exercises the exact native Get request forms for all six resource kinds and synthetic absence/denial responses.

## 9. Actual utility staging across separate agent and daemon filesystems

The Draft 19 repository-local gate uses an explicitly approved disposable **rootful** Docker daemon and two already present, independently reviewed immutable repository-digest image references. The tools image is a caller-supplied test fixture with the Docker CLI, POSIX shell, GNU coreutils, GNU tar, and the usual host tools used by staging. It is not a new toolkit deliverable or runtime dependency. It must be trusted: the dedicated fixture agent has access to the disposable daemon's Unix socket, which grants daemon authority even with a read-only mount. Never run this test against production or a shared daemon. It does not pull images, mount the host root, or require Python in the agent.

```sh
TOOLKIT_NATIVE_DISPOSABLE_DOCKER=yes \
TOOLKIT_NATIVE_DOCKER_CONTEXT=YOUR_DISPOSABLE_CONTEXT \
TOOLKIT_NATIVE_UTILITY_IMAGE=REGISTRY/UTILITY@sha256:YOUR_VERIFIED_DIGEST \
TOOLKIT_NATIVE_AGENT_TOOLS_IMAGE=REGISTRY/TOOLS@sha256:YOUR_VERIFIED_DIGEST \
node tests/native/verify-utility-disjoint.mjs
```

The fixture verifies the same daemon ID from the agent and the host, creates public test files in the agent's private tmpfs, and requires native Docker to reject a bind mount because the source does not exist on the daemon filesystem. It then invokes the actual toolkit staging helper through Docker exec, using its existing archive transfer mechanism, and verifies exact file content, non-root execution, read-only root, no external networking, size-limit rejection and intact source data. The fixture only removes its positively identified labelled agent; uncertain cleanup is a failure requiring review. No upstream Periphery binary or Core is embedded in this fixture. Pair this test with the real Periphery terminal fixture to establish both separate pieces of evidence; a complete Core-mediated deployment test still remains. Syntax checked only in Draft 19; real Docker is unavailable locally.
