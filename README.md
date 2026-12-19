# Komodo Toolkit

Standalone, caller-controlled reusable library for integrating applications with Komodo. **Development preview.**

[Optional TrueNAS dataset provisioning](docs/truenas.md) covers credentials, parent datasets, initial permissions and the required storage checks. The managed operation checks the requested dataset at runtime.

[JSR setup and automatic builds](docs/jsr.md) covers the installable `@milecrest/komodo-toolkit` package and its version policy.

This repository contains three independent deliverables: a TypeScript core library, optional testing library and generic Python utility container. There is no toolkit CLI, service, registry, application tracking or deployment controller.

Read the guides in this order:

1. [Build and test](docs/development.md): prerequisites and repeatable local verification.
2. [Core library](docs/core.md): available functions, exact configuration projection and native API boundaries.
3. [Minimal integration example](examples/minimal/README.md): source-controlled configuration, native generation and exact JSON variable projection.
4. [Utility image](images/infra-utility/README.md): candidate tool contract and local build verification.
5. [Native verification](docs/native-verification.md): exact bundle, resource schema and disposable integration gates.
6. [Implementation progress](IMPLEMENTATION-PROGRESS.md): current status, decisions, test results and blockers.
7. [Verification history](docs/verification.md): earlier draft evidence and limitations.
8. [Approved implementation plan](IMPLEMENTATION-PLAN.md): unchanged revision 1.13, authoritative scope and permanent compatibility policy.

The toolkit’s original code is licensed under [MIT](LICENSE). Adapted source must be covered by the source owner’s redistribution permission; third-party dependencies and container layers retain their own licenses. The GitHub development package has no stable support commitment. Do not deploy this unverified draft as trusted infrastructure.
