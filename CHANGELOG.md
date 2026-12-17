# Changelog

## Development draft 37 — TrueNAS 25.10.8

- Accept API v25.10.5 for TrueNAS 25.10.8 and retain v25.04.2 for 25.04.2.6. Reject mismatched pairs before storage access.
- Exercise provisioning and reuse on both version pairs. See [the endpoint guide](docs/truenas.md) before upgrading.

## Development draft 36 — optional TrueNAS provisioning

- Add the separate `/truenas` import for exact inspection, verification, authorized child creation, new-root POSIX initialization and namespace access checks.
- Include failure and TLS tests plus a JSR subpath check. Existing imports and consumers stay unchanged.
- See [the guide](docs/truenas.md) for the restricted version, role review and outstanding live checks.

## Development draft 35 — JSR publishing

- Replace GitHub Packages publication with JSR publishing through GitHub Actions OIDC.
- Compare compiled exports, JavaScript and TypeScript declarations with JSR development versions. Keep documentation out of version decisions.
- Dry-run the package with locked Deno and verify its exports before upload.

## Development draft 34 — GitHub Packages

- Build and test the core as `@milecrest/komodo-toolkit` and publish changed development versions on verified main pushes.
- Skip documentation-only pushes, unchanged builds and repeated versions. Include publication status in the final summary.
- Preserve private workspace names, the historical compatibility contract and the existing utility image.

## 0.1.0-draft.33 — portable Git checks and consolidated CI reporting

- Match literal brackets in Git configuration with POSIX bracket expressions for GNU awk and mawk. Exercise both when installed.
- End npm test with overall totals, elapsed time, failure messages and relevant stack frames.
- Collect package checks and both native image results in one final GitHub Actions summary, including failed and skipped checks.

## Development draft 32 — verification and utility image

- Add end-of-log and GitHub job summaries for test failures and native image checks.
- Isolate Git fixtures from inherited environment overrides and verify rejection of an explicit override. Core and testkit packages are unchanged.
- Pin apache2-utils to 2.4.72-r0 for utility image 0.1.0-draft.2.

## 0.1.0-draft.31 — approved ACL verification and structured Update outcomes

- Add opt-in read-only `verifyProtectedPathAcl` with explicit filesystem allowlist, owner policy and conservative ZFS/POSIX evidence checks. No dataset or ACL mutation.
- Add opt-in `awaitUpdateOutcome` distinguishing verified success, verified failure with bounded sanitized details, and unknown completion. Retain historical `awaitUpdate` and its exceptions.
- Approved revision 1.15; no new dependency, service or automatic retries.

## 0.1.0-draft.30 — approved diagnostic and exclusive ownership improvements

- Extend enhanced diagnostic redaction for inline credential-name suffixes and malformed or quoted scheme-less Git remote credentials. Historical `redact` is unchanged.
- Add the opt-in `exclusiveOwnerTag` declaration to existing resource preflight and the pure shared `checkExclusiveTagPrefix` predicate. Other tags and the historical required-tag subset contract are unchanged.
- Approved revision 1.14; no new composed workflow, dependency or deliverable.

## 0.1.0-draft.29 — effective Git origin and remote credential diagnostics

- Verify the effective fetch origin as well as the stored origin, rejecting URL rewrites to a different identity while allowing equivalent GitHub HTTPS/SSH identities. No Git configuration or checkout mutation.
- Extend opt-in diagnostic redaction for scheme-less credential-bearing Git remotes. Historical redaction remains unchanged.
- Add focused ordinary and native terminal regression checks. No new public interface, dependency, deliverable or plan amendment.

## 0.1.0-draft.28 — published-file verification and encryption-key diagnostics

- Verify the published file identity, requested mode, byte length and hash after exact-destination publication. Retain a read descriptor so non-readable modes still work; never delete or roll back a destination on verification failure.
- Extend opt-in enhanced redaction to encryption-key assignments, preserving historical `redact`. Document the existing subset ownership-tag contract.
- Add focused regressions; no new public interfaces, dependencies, deliverables or plan change.

## 0.1.0-draft.27 — trusted checkout and approved script safety

- Require ordinary, verifiable Git index entries before accepting a clean status. Reject assume-unchanged and skip-worktree entries without clearing flags, and disable optional Git index writes during checkout verification.
- Capture and validate literal script arguments before approved blob retrieval; keep exact Git blob verification and existing shell argument behavior.
- Add real Git regression cases and extend the isolated native Periphery fixture. No new public interfaces, dependencies, deliverables or plan change.

## 0.1.0-draft.26 — exact pull-request and native Update diagnostics

- Preserve initial GitHub pull-request identity, credentials, transport and response limits across lookup, creation and editing. Retain explicit mutation, same-repository identity checks and per-request deadlines.
- Prefer explicitly failed stages of the exact, confirmed completed native image-pull Update; retain the historical nonempty stderr fallback for older log records without a success flag when no explicit failed stage exists. Reject mismatched Update identity before using its logs. Preserve redaction, output bounds and one pull request.
- Add focused regressions. No new public interfaces, dependencies, deliverables or plan change.

## 0.1.0-draft.25 — normalized staging archives and cleanup evidence

- Normalize staged USTAR ownership fields with GNU tar without restoring them inside the container or changing source permissions. Preserve byte and archive bounds.
- When staged container removal fails or is unconfirmed, perform one fresh read-only query using its verified immutable ID and remaining cleanup budget. Preserve the original error and distinguish observed absence from acknowledged removal.
- Add focused ordinary and native-fixture regression checks. No new public interfaces, dependencies, deliverables or plan change.

## 0.1.0-draft.24 — ingress-consumer staging prerequisites and cleanup evidence

- Check all required host tools before staging, report exact missing prerequisites, and avoid archive allocation or Docker cleanup on positively identified preflight failure.
- After a positively owned staged container is removed by immutable ID, confirm absence with a fresh exact-ID query in the same bounded cleanup allowance. Preserve the original failure and report uncertainty when confirmation fails.
- Add targeted regression tests. No new public interface, runtime dependency, deliverable or plan change. Existing direct utility execution contract is unchanged; real Docker acceptance remains pending.

## 0.1.0-draft.23 — ingress-consumer comparison and utility safety

- Require per-invocation utility completion evidence, add an independent in-container command watchdog using existing Python, and disable retained Docker logs for staged execution. Preserve exact successful output, archive integrity and owned cleanup; never return partial output after ambiguous completion.
- Use sanitized failed native stage stdout when stderr is absent; exclude successful stages from failure details.
- Add targeted regression cases and document why stricter digest pins, network checks and caller-controlled configuration should remain. No public interface, dependency, extra deliverable or plan change. Real Docker acceptance remains pending.

## 0.1.0-draft.22 — stable form and host-operation authorization

- Preserve the original configuration schema, current values, custom validators, confirmation requirement and timeout/cancellation settings for one form operation. Prompt adapters receive separate field declarations.
- Preserve authorized owner lists through protected-path and Git metadata checks; compare missing-tool results against the original requested tools.
- Preserve terminal output limits and supplied literal redaction values; report original command/form failure together with unconfirmed cleanup and omit arbitrary native form request errors.
- Add focused regression cases without changing public types, dependencies or approved plan revision 1.13. No publication.

## 0.1.0-draft.21 — immutable operation inputs

- Snapshot all selected preflight targets, server requirements and native ownership-tag evidence before asynchronous lookups. Reject sparse or accessor-backed declarations without executing getters.
- Preserve the caller’s initial GitHub read credentials, transport and response budget across exact-commit requests; preserve the initial remote-file owner authorization across asynchronous hashing.
- Add focused regression cases. No new public operation, dependency, package, management system or publication. Approved revision 1.13 unchanged.

## 0.1.0-draft.20 — bounded identity checks and historical compatibility

- Snapshot data-only network expectations, proposed subnets, explicit exclusions and native pull daemon evidence before asynchronous inspection; reject sparse and malformed declarations. Require exact native Update ObjectId for verified image pulls.
- Share one total deadline for guarded variable ownership verification and mutation wait. Retain historical low-level APIs.
- Strengthen the existing historical package comparison gate with an independently selected, hash-checked contract and a validation-only PR base checkout. No new consumer operation, dependency, package, or publication. Approved revision 1.13 unchanged.

## 0.1.0-draft.19 — guarded absence and bounded file publication

- Require structured identity-specific native absence for guarded variable operations while retaining the historical low-level read contract. Reject malformed, inherited or accessor-backed deployment identities before native pulls.
- Bound excess remote-write transport data before publication; reject malformed image/argument types and invalid Unicode before utility staging.
- Add a repository-only real Docker disjoint-agent-filesystem acceptance fixture requiring explicit reviewed image pins and disposable daemon authority. No new distributed component, API, dependency or publication. Approved plan revision 1.13 remains unchanged.

## 0.1.0-draft.18 — native acceptance and security hardening

- Reject Git-recognized inline section assignments and UTF-8 BOM-prefixed includes in filesystem-only metadata preflight. Sanitize interrupted GitHub response streams and cancellation errors, reject non-string Compose minimum versions, and check conflicting native server IDs before pulling.
- Add repository-local Compose and exact-commit GitHub acceptance gates, and wire those and the existing disposable network gate into validation-only CI. Add compiler/static syntax lint checks without a new dependency. No consumer-facing CLI or publication.
- Account for inherited file-size limits during private USTAR staging instead of allowing an archive write to be interrupted; verify large staging through real Periphery with a synthetic Docker endpoint. Expand native client preflight request coverage to all six kinds. Core only is versioned; approved revision 1.13 is unchanged.

## 0.1.0-draft.17 — hardening and acceptance coverage

- Harden exact-commit GitHub request options, Git metadata preflight order and link/type checks, network IPAM and gateway evidence, native resource absence, opt-in validation and multiline/partial diagnostic redaction.
- Preserve staging primary and cleanup errors; scope removal to positively verified immutable container IDs and one cleanup deadline.
- Extend ordinary regression tests, actual Periphery verification and disposable Docker/bundle acceptance fixtures. Core only is versioned; no extra public functions, dependencies or components. Approved revision 1.13 is unchanged.

## 0.1.0-draft.16 — approved revision 1.13 implementation

- Add the eleven explicitly approved convenience functions, covering exact remote GitHub reads, Compose selection, utility file staging, remote atomic publication, read-only network validation, Git metadata validation, native image pulling and resource preflight.
- Add opt-in field validators, enhanced redaction, diagnostic formatting and missing-tool reporting. Preserve existing function signatures and behavior for old schema declarations.
- Extend the standard regression and native fixtures; see the separate progress report for exact evidence and remaining acceptance gates. Only core version changes; testkit and utility image remain unchanged. No new package dependency, service or CLI. Plan revision 1.13 copied unchanged.

## 0.1.0-draft.15 — native terminal form framing audit

- Prevent public form display labels from being mistaken for native terminal protocol markers; prefix normal interactive echo after displaying the question, and retain exact decoded values.
- Reproduce the old label failure against actual Periphery 2.3.4; add native marker-answer tests, actual upstream client stream verification and a new offline regression.
- Core draft.15; testkit draft.11 and utility image draft.1 unchanged. No new public interface or dependency. Plan revision 1.9 unchanged. All Core/runtime and release gates remain subject to actual verification.

## 0.1.0-draft.14 — native source and binary audit

- Accept actual native optional-username provider account types; preserve exact account matching.
- Fail closed on conflicting Update identities, invalid native statuses, and ObjectId-shaped resource names in name-based generation/validation. Construct native TOML array headers at runtime without literal interpolation tokens.
- Expand repository-local native client, Periphery sustained-output, and strict root resource-schema checks. Three new offline regressions; historical tests unchanged.
- Core draft.14; testkit draft.11 and utility image draft.1 unchanged. No new dependency, public interface, CLI or service. Original plan unchanged; real Core/Deno/Docker and release gates remain open.

## 0.1.0-draft.13 — source compatibility audit

- Correct native read/write and terminal TypeScript client contracts without altering valid wire payloads; actual upstream source compiles directly.
- Validate bundled code as a strict async Action body without executing it; correct the repository-local native bundle verification wrapper.
- Reject resource identities that Core would normalize, and validate known plural native resource aliases in the repository-local schema checker.
- Add source-client and supplied-schema verification, two regression tests and native privilege/interpolation documentation. Actual Periphery and installed historical package checks passed; no live Core or public release claim.
- Approved plan, testkit, utility image, historical Node tests and CI workflow unchanged.


## 0.1.0-draft.12 (unpublished)

- Verify actual Periphery 2.3.4 terminal creation, execution, public form input and scoped deletion over an authenticated native WebSocket using a repository-local test bridge. No Core substitute, runtime dependency, new public API or additional deliverable.
- Reject malformed Unicode in raw terminal requests and variable description declarations before native operations. Preserve valid Unicode and the exact application-declared JSON payload.
- Core draft.12; testkit draft.11 and utility image draft.1 unchanged. Approved revision 1.9 remains unchanged. See the progress report for regression results and outstanding native/release gates.

## 0.1.0-draft.11 (unpublished)

- Validate supplied actual x86-64 Periphery and km 2.3.4 binaries; isolated real Periphery startup and readiness passed. Core unavailable.
- Correct long-command canonical PTY truncation using noncanonical initialization for large noninteractive commands; reject oversized canonical prompts and possibly truncated replies. Real Linux PTY regression; native Core transport still unverified.
- All 104 regression cases, package installation/type checks, representative historical coexistence and synthetic schema test passed. Core and testkit draft.11; image draft.1 unchanged. No added consumer component or dependency. Approved plan unchanged.

## 0.1.0-draft.10 (unpublished)

- Correct native variable name and value validation across existing generation and write paths; reject malformed terminal completion/cleanup responses and invalid host declaration inputs. Ownership checks and exact JSON projection retained.
- Add five focused regressions, retain all 96 earlier cases unchanged, and record library-only coverage, package/type checks and representative historical coexistence. No new public interface, dependency or deliverable.
- Core draft.10; testkit draft.8 and utility image draft.1 unchanged. Original plan unchanged; native and release gates remain open.

## 0.1.0-draft.9 (unpublished)

- Add explicit application-owned variable collision checks and guarded create/update using the caller's exact native variable description; preserve historical `writeVariable` behavior. No ownership registry or JSON metadata. Optional manifest/native description is caller-declared.
- Recognize singular/plural native resource collections in duplicate/reference checks; reject accessor-backed or sparse direct resource declaration arrays.
- Document native name-based update and Resource Sync limitations, and recommended guarded publication. Add focused regression cases; no dependencies or new distributables.

## 0.1.0-draft.1 — December 7, 2026

- Initial core Action/configuration/Komodo primitives, separate API testkit and generic utility image candidate.
- Eleven offline tests pass with the available compiler; pinned compiler installation and runtime/container checks remain open.
- No public release or consumer changes. See the living implementation plan for the remaining work.

## 0.1.0-draft.2 — December 7, 2026

- Core: versioned scalar schema, conditional prompts, noninteractive validation, proposed-file formatting, nested exact JSON projection, declarative integration generation, native Action/variable TOML and explicit resource templates.
- Core: pinned-bundler adapter, Node-only explicit atomic artifact writer and bounded POSIX argv runner; Git revision reads, protected path checks, Compose selection, Docker inspection and restrictive utility argument construction; experimental terminal command adapter.
- Testkit: ordered host command mocks. Added synthetic integration example and 13 test cases; all 24 tests pass locally (including the 11 historical draft tests).
- Utility image unchanged at draft.1; independent versioning is intentional. No deployment, package publication, live integration or real bundle/container verification. No new runtime dependencies or CLI.


## 0.1.0-draft.3 — December 7, 2026

- Core: strict duplicate-safe JSON, validated ordinary JSON reads, bounded data-only YAML/TOML parser using existing Python tools, exact resource and reference checks.
- Core: trusted checkout and same-repository GitHub PR helpers, flock and host tool probes, mount/POSIX ACL and CIDR checks, Docker context/digest/Compose validation, scoped utility-container cleanup attempt, trusted snapshot reads and minimal scaffold output.
- Core: experimental native terminal form transport with bounded public input, POSIX question script, shared schema and cleanup; no confidential entry. Fixed noninteractive terminal command to preserve the native shell for its completion marker.
- Testkit: ordered prompt fixture. Retained all prior tests and added 18 tests (42 total), actual tarball install smoke test, and local draft.2/draft.3 coexistence check. Validation-only CI added, not executed remotely.
- Utility image unchanged at draft.1. No public release, CLI, consumer tracking, service, or consumer repository changes. Real runtime/image/bundle tests, licensing, protected release gates and locked compiler build remain pending.

## 0.1.0-draft.4 — December 7, 2026

- Core: explicit YAML/TOML configuration generation and scalar formatting, native resource validation callbacks and cross-file duplicate/reference checks, exact Git blob text integrity and approved script execution, real host metadata adapter, selected Docker network CIDRs, TCP bind/connect and bounded readiness checks.
- Core: stricter native resource names/tags, duplicate-key Docker inspection responses and quote-bearing mount rejection; explicit read-only utility mounts.
- Testkit: reusable terminal fixture. Retained all prior tests; expanded offline regression and actual package coexistence coverage. Utility image remains unchanged.
- Original approved plan revision 1.9 is unchanged. Separate progress report records scope, decisions and remaining gates. No consumer edits, CLI, tracking, additional packages or live publication.

## 0.1.0-draft.5 — December 7, 2026

- Core: experimental Komodo terminal-backed host runner with literal argv/stdin, byte-bounded framed stdout/stderr, native exit status, validation and owned-terminal cleanup; real local POSIX wrapper tests with simulated native API.
- Core: explicit optional generated form schema artifact, caller-declared placeholder rejection in shared schema validation, variable-name validation in API and manifest paths.
- Test/release development: historical tarball digest and coexistence verification, pinned-tool native bundle/Deno test, native JSON Schema verifier, source-controlled synthetic native Action/Procedure/terminal-form fixture, amd64/arm64 validation matrix. Real native runtime, official schema, image and locked toolchain gates remain unverified.
- Testkit remains at draft.4; utility image remains at draft.1. No new runtime dependencies or deliverables. Unchanged approved plan 1.9; current implementation progress is separate. No publishing or consumer changes.

## 0.1.0-draft.6 — December 7, 2026

- Plan audit: reviewed source and all approved categories; added caller-catalog tag resolution and exact provider-account selection, with no automatic API lookups or ownership/permission management.
- Core: fail-closed optional manifest validation, consistent existing-field validation for JSON edits, exact resource identity checks, control-character tag rejection, confirmation/cancellation corrections, BOM-preserving raw text transport and structural validation for multiline TOML interpolation.
- Verification: added nine tests; all 74 passed in the final run, including 65 unchanged earlier tests. Test-file concurrency limited to three after an earlier concurrent timeout in a historical host test. Installed package imports/type-check and Draft 5/Draft 6 coexistence passed. Added explicit native pinned-utility test and exact image version assertions; real Docker/Komodo/Deno/bundle gates remain unexecuted. Release preparation/support and artifact retention policy documented; publication remains disabled.
- Core draft.6; unchanged testkit draft.4; unchanged utility image build inputs draft.1 (self-test changed only). No new runtime dependencies, CLI, service, consumer tracking or external consumer edits. Original approved plan 1.9 remains byte-identical.


## 0.1.0-draft.7 — December 7, 2026

- Selected MIT for original toolkit code; added license texts and SPDX package metadata. The testkit version advances to draft.5 for its changed package artifact only; no testkit API change. The utility image remains draft.1. Existing archives remain unchanged.
- Core: enforce data-only scalar projection, explicit boolean file replacement, valid text stdin and POSIX metadata, cleanup of cancelled polling timers, and valid TOML encoding for large finite numeric scalars. No new public interfaces, runtime dependencies or deliverables.
- Native runtime, dependency-locked release, source redistribution authority and protected publication gates remain outstanding; see current progress report.


## 0.1.0-draft.8 — December 7, 2026

- Core: reject accessor-backed, sparse or extended schema/manifest declaration arrays before evaluation; validate emitted form schema independently without expanding native-resource callback scope. Reject invalid utility arguments/stdin before any Docker request, capture local runner limits at creation, and reject raw PTY control characters before terminal operations.
- Testkit: reject mismatched array lengths in native-client fixtures. Both modified library artifacts advance to draft.8; utility image remains draft.1. No new public interfaces, dependencies, components, or consumer-management functionality.
- Audit: nine targeted regression tests supplement all 80 unchanged historical tests. Standard Node coverage measurement and serial test execution; historical case timeouts and assertions remain unchanged. Original plan revision 1.9 is unchanged. See the separate current progress report for exact results and unverified gates.
