# Automated development builds on JSR

## First publication

1. Sign in at [jsr.io/new](https://jsr.io/new). Create or select the `@milecrest` scope and create the `komodo-toolkit` package. Confirm you control that name and have permission to distribute the code publicly.
2. In the package's **Settings**, link the GitHub repository `milecrest/komodo-toolkit`. Keep GitHub Actions enabled. Only the main-branch publish job requests an OpenID Connect token. No npm account, stored JSR token or GitHub Packages write permission is needed.
3. Review the pull request and merge to `main`. Adding the JSR build script and lockfile triggers the first candidate. The workflow builds and verifies it before publication. A manual workflow dispatch validates only. If linking was incomplete, fix it and rerun the original main push.
4. Open **Actions → Verify toolkit and publish to JSR → Final verification summary**. Confirm the exact version appears on the package's **Versions** tab. A development prerelease must be selected explicitly. It will not be the default stable version.

If the scope is unavailable, select another scope before merging, update the package name in `scripts/jsr-package.mjs`, the final summary, tests and documentation, and link the package to the same repository.

## Installation

Copy the full version from a successful run in place of VERSION. For Deno use `deno add jsr:@milecrest/komodo-toolkit@VERSION`. For an npm project use `npx jsr add @milecrest/komodo-toolkit@VERSION`. Review the resulting dependency and lockfile. Applications that bundle Komodo Actions can resolve the dependency during their build.

## When a version changes

- Main pushes limited to Markdown or the docs directory skip verification. Pull requests still run checks. Tests, examples, testkit source, utility images and workflow edits alone do not publish.
- The workflow checks the entire push for changes to core source, compiler and dependency inputs or the JSR build scripts. Missing Git history triggers a comparison of the compiled package with JSR.
- After package and both native image jobs succeed, the publisher builds the reviewed commit in a clean directory. It strips comments and computes a SHA-256 over the JavaScript, TypeScript declarations and export map. Documentation is excluded from this digest. The package README and license accompany the next code release.
- Development versions use `0.1.0-dev.<workflow-run-number>.h<first-24-digest-characters>`. The workflow compares numeric development runs from the JSR version list, independently of the latest stable release. The same code, retries and superseded runs are skipped. A later code revert can publish a fresh version. The workflow reports the full code digest.
- Publication is serialized. An initial missing package metadata response permits the first attempt. Other lookup errors stop the job. The package must already be linked to GitHub. No Git tags, release commits or manual version edits are required.

## Local dry run

From the repository root on Linux x86-64 with glibc and Node 22, run the following commands. They install the locked compiler, Deno and Node type definitions, generate the package, check the exports and perform a JSR dry run. They do not upload anything.

```sh
npm ci --ignore-scripts
npm ci --prefix scripts/jsr --ignore-scripts
node scripts/jsr-package.mjs pack "$(mktemp -d)" 1
```

The staging directory contains build-only type definitions. The publication allowlist includes the compiled modules and declarations, deno.json, LICENSE and README.md. The optional testing workspace and utility image remain separate.

See [JSR publishing](https://jsr.io/docs/publishing-packages) and [prerelease versions](https://jsr.io/docs/packages#pre-release-versions).
