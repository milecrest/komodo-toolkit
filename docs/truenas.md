# Optional TrueNAS dataset provisioning

Development preview for TrueNAS SCALE 25.10.8 and 25.04.2.6. The optional managed operation verifies the intended dataset at runtime. Live deployment verification remains environment-specific. Applications can continue with manually prepared storage and no API credential.

## Select the matching WebSocket endpoint

| Appliance release | Trusted endpoint example |
| --- | --- |
| TrueNAS-25.10.8 | `wss://nas.example.org/api/v25.10.5` |
| TrueNAS-25.04.2.6 | `wss://nas.example.org/api/v25.04.2` |

Replace nas.example.org with the appliance hostname covered by the trusted certificate. On upgrade to 25.10.8, change the trusted profile path to `/api/v25.10.5` and rerun read-only checks first. The toolkit checks the exact release returned by system.version before exposing the connection. Unsupported paths are rejected before authentication. No automatic fallback occurs. A certificate issued only for localhost cannot authenticate a LAN address.

## One-time operator setup

1. Create dedicated parent filesystem datasets in TrueNAS. Example native names are `homedata/apps/komodo-managed-apps` for persistent data and `homedata/apps-scratch/komodo-managed-apps` for disposable data. Their host paths start with `/mnt/`. Keep Periphery's private root, repositories and secrets separate. Select POSIX, DISCARD, case-sensitive storage with no extended or default ACLs. Declare the expected owners, encryption and mount policy. The managed operation validates them at runtime. Disallow group and other writes on the parent. The library creates only explicitly requested descendants.
2. Verify the intended server, appliance, pool and Docker daemon independently. From the actual trusted Core runtime check DNS, egress and trusted certificate chain and hostname. Use a canonical lowercase endpoint from the table above. Require a native WebSocket implementation with certificate checks enabled and redirects refused. Never disable TLS checks. A matching appliance version alone cannot identify a host.
3. Review the privileges below before enrolling a dedicated non-root local account. If authorized, create its API key in the TrueNAS UI under API Keys, record the one-time value directly in protected storage and set an expiry. Keep a nonsecret operator profile containing the endpoint, account name, numeric UID, exact effective roles, allowed parent names and policy outside application control. Never accept endpoint, roles or authority from a repository.
4. Supply the key in memory from a trusted caller. Prefer a dedicated protected file readable only by the intended runtime, mounted read-only into Core. Verify the actual mount audience first. Catalog Additional Storage may expose it to both Core and Periphery. Other privileged Actions in Core may also read it. Shared delivery requires explicit approval. Otherwise stop and use manual storage. Keep the key out of Git, site.env, Action interpolation, variables, process arguments, logs, terminals, workload mounts and runner volumes. The library neither stores nor generates keys. Runtime string erasure cannot be guaranteed.
5. Rotate by enrolling a replacement, updating the protected source, opening a fresh read-only session and checking identity, then revoking the old key and checking rejection. Revoke immediately on suspected exposure. Close active sessions and review appliance audit records.

## Authority and evidence

The [25.10.8 middleware](https://github.com/truenas/middleware/tree/29ed02b8082f38494b0d2896bada8151f0d59716/src/middlewared/middlewared) selects v25_10_5 in api/current.py and registers the versioned route in main.py. Its pool_/dataset_query_utils.py returns full dataset names and raw ZFS values. The [25.04.2.6 middleware](https://github.com/truenas/middleware/tree/244b717370fe35fb9eefc3096acfbc25f12b57b6/src/middlewared/middlewared) informed this implementation. Review role.py, plugins/auth.py, plugins/pool_/dataset.py, plugins/filesystem.py, plugins/filesystem_/acl.py, utils/filesystem/acl.py and service/core_service.py against the installed release.

- The client requires API_KEY_PLAIN authentication via auth.login_ex with matching user_info, system.version and exact approved effective roles. FULL_ADMIN is rejected. Read checks require DATASET_READ and FILESYSTEM_ATTRS_READ for pool.dataset.query and filesystem.stat, statfs, getacl and listdir. The managed operation checks visibility for the intended parent and child on each invocation.
- DATASET_WRITE permits pool.dataset.create and can also allow updates. FILESYSTEM_ATTRS_WRITE allows filesystem.setperm and potentially wider changes. The toolkit checks the caller's own core.get_jobs record when a permission job is submitted. The toolkit's root restrictions constrain its own calls only. Confirm the actual account can receive acceptable privileges. Obtain separate approval for any broader grants before use. Never automatically grant more access to make a check pass.
- Native setperm invokes ACL removal logic even with stripacl disabled. Require an exclusive maintenance window covering other writers, mounts and administrative changes through job completion. A process-local lock alone cannot ensure this. Reject extended and default ACLs. If exclusive access or acceptable role scope cannot be assured, configure permissions manually. API checks and mutations are separate operations with a race window.

## Managed provisioning

Import `provisionTrueNasDataset` from the optional `@milecrest/komodo-toolkit/truenas` subpath. Pin the published version as described in [JSR setup](jsr.md). One invocation checks one intended application dataset. No disposable child or persistent verification flags are needed.

### Trusted inputs

1. Keep endpoint, username, uid, roots, approvedRoles and timeoutMs in the operator-controlled connection profile. Keep the reviewed Periphery server and daemon IDs, UID/GID, supplementary groups, mappings and trusted owners in the access policy. Use a bounded runner bound to the selected server. Resolve the observed server and daemon independently. Never trust a repository to supply authorization, the runner or its identity.
2. Supply the full native child name, encrypted state, exact ancestor encryptionRoot if encrypted, and root with numeric uid/gid and four-digit octal mode. Select a trusted owner and disallow group and other writes. Optional requirements are compression OFF, LZ4 or ZSTD, compressionSource LOCAL or INHERITED, quotaBytes null for no quota or at least 1 GiB, recordSize 128K or 1M and existingModes for explicitly accepted reuse alternatives. Creation inherits encryption.
3. Derive reuse, create and initialize independently from the approved operation and trusted policy. Each must be an explicit boolean. Initialization requires creation approval. Reuse alone cannot mutate storage. Explicit legacy allowCreate or allowSetPerm denials still veto the respective grant. Migrate existing policy deliberately. Never silently discard a denial or set every flag to true.

### Central registration

Use one trusted registration operation per explicitly approved dataset. Put both persistent and scratch parents in the trusted roots list when needed. Resolve each request independently, with its own permissions, authorization and checkpoint. A partially completed registration must retain the result for each dataset. Never roll back another dataset or treat one successful check as covering both.

Import `provisionTrueNasDataset` and `verifyManagedTrueNasDataset` from the optional TrueNAS subpath. The following example assumes the caller holds exclusion and provides a durable checkpoint store scoped to this appliance, server, registration and exact dataset. The store methods are illustrative. Resolve the runner and observed identities afresh on each invocation.

```ts
const access = { runner, expected: peripheryPolicy, observed: selectedPeriphery };
const prior = await checkpoints.read(request.name);
let result;
if (prior === null) {
  result = await provisionTrueNasDataset(profile, key, request, {
    ...access,
    authorization, // explicit create, initialize and reuse decisions
    beforeCreate: async (name) => {
      await exclusion.requireHeld(name);
      await checkpoints.writePendingIfClear(name);
      return { exclusive: true, pending: true };
    },
  });
} else if (prior.state === "confirmed" && prior.confirmation) {
  result = await verifyManagedTrueNasDataset(profile, key, request, {
    ...access, confirmation: prior.confirmation,
  });
} else {
  throw new Error("Unresolved storage operation. Reconcile the original job first.");
}
if (result.outcome === "failed" || !result.confirmation) {
  await checkpoints.recordFailureWithoutClearingPending(request.name, result);
  throw new Error("Storage verification failed");
}
await checkpoints.commitConfirmedIfCurrent(request.name, prior, result);
if (result.outcome === "restart-required") {
  // Report host success and defer installation. Finish the Action before restart.
  return result;
}
```

The callback runs only for an authorized, verifiably absent child. Require a durable pending write before acknowledging it. Keep exclusion through completion and job reconciliation. A timed-out callback or job may still be running. Use an atomic conditional commit against this operation's own pending record, an unchanged empty slot for reuse, or the exact previous confirmation. Preserve the original mutation and job history on read-only retries. A failed save, exception, pending record, unknown mutation or missing confirmation must stop automatic recovery.

| Managed outcome | Registration decision |
| --- | --- |
| created-accessible | New dataset verified in Periphery. Existing status is created-and-verified. |
| reused-accessible | Compatible dataset verified in Periphery. Existing status is existing-compatible. |
| restart-required | Host provisioning complete. Keep peripheryAccess unverified and report the affected name and requiredMount. Creation is confirmed for a new dataset and not-submitted for reuse. |
| failed | Stop. Inspect status, stage, differences, creation, permissions and jobId. Absence during verification also blocks readiness. Invalid requests and policy violations can still throw. |

### Read-only application check

Before installation and each storage-dependent operation, check every required dataset using the trusted profile and server-bound runner. Load the protected confirmation when reconciling a specific registration. Omit that property only for an independent current-state check. The verifier cannot create, initialize permissions, invoke a checkpoint callback or write a probe file.

```ts
const checked = await verifyManagedTrueNasDataset(profile, key, request, {
  runner, expected: peripheryPolicy, observed: selectedPeriphery,
});
if (checked.outcome !== "reused-accessible" || checked.peripheryAccess !== "verified") {
  throw new Error("Managed storage is not ready");
}
```

### Runtime evidence and recovery

- The toolkit authenticates, checks the pinned release, exact account and roles, and validates the immediate parent even for reuse. It checks properties, encryption, ownership, trivial ACLs, trusted ancestors, actual Docker daemon, exact mount identity and traversal in Periphery. The runner receives no TrueNAS key.
- On the supported native releases, the toolkit compares an exact child lookup with a joint parent and child query. The known parent must be returned unchanged. An absent child also requires a clean exact-name directory check and a native filesystem.stat ENOENT matching the requested path. A single empty response, a denial, missing evidence or a contradictory result cannot authorize creation. This evidence applies only to the requested path on the pinned native API. Do not use a proxy or installation that silently filters storage results.
- After the callback the toolkit repeats the parent and absence checks. It submits at most one create and one separately authorized nonrecursive permission job on a verified, empty new root. It verifies the actual child and its Periphery identity after creation or compatible reuse. Existing storage is never repaired, overwritten or removed.
- Restart requires two matching observations of the verified parent in Periphery, no child or descendant mount, and either an exact missing path or a trusted, empty, ACL-free underlying directory on that parent. The toolkit rechecks the parent, actual daemon and host datasets. It requires direct ID mappings and owner write and traversal rights for the Periphery UID. If access would depend on elevated privileges or the evidence is incomplete, verification fails. A visible but incorrect or inaccessible mount also fails.
- Keep the opaque confirmation protected. It binds the endpoint, selected server and daemon, approved root and both host dataset identities and permissions. It grants no authorization. A Komodo restart may change container-local mount IDs. A changed host mount, replaced dataset or mismatched receipt requires review. Never discard a mismatch and retry without the original evidence.
- A successful host result alone cannot establish workload readiness. Docker bind and workload acceptance remain separate gates.

### Consumer migration

Update the pinned dependency, lock and generated bundles after release. The registration owner handles authorization, exclusion, protected checkpoints and reporting. Applications can replace their provisioning step with the read-only check. Existing accessible statuses are preserved. Handle restart-required explicitly and never gate installation on stage complete alone. No manual verification flags or disposable dataset are required.

## Existing low-level API

Existing callers can keep using connectTrueNas, inspectTrueNasDataset, verifyTrueNasDataset, ensureTrueNasDataset and verifyTrueNasAccess. Their original profile, visibility, authorization and traversal requirements remain in force. No low-level operation gains implicit permission. Close caller-owned connections in finally blocks. Each connection has a shared deadline of 1 to 300000 ms, one outstanding operation, at most 256 requests and a 512 KiB response check after WebSocket delivery. Enforce transport memory limits separately.

## Mount recovery and workload checks

1. For restart-required, finish registration and report all affected mounts. Have the operator restart Komodo after the Action finishes. The Toolkit never restarts Komodo or changes catalog mounts.
2. Rerun registration with the saved confirmation. A matching read-only result can advance the checkpoint automatically. If visibility is still missing, keep installation blocked and inspect the actual parent bind and mount propagation. Never write to an underlying directory. For other failures, inspect the reported evidence and resolve any outstanding jobs before resuming.
3. Expected fields are name, server, daemon, namespace (periphery or workload), uid, gid, groups in id -G order, normalized uidMap and gidMap from /proc/self with single spaces between columns and newlines between rows, trusted path owners, timeoutMs and writeProbe. Check the actual canonical mount, ZFS source, writable flags, identity, ancestor ACLs and traversal. Missing evidence blocks acceptance. Only enable the temporary write/read/remove probe with approval and exclusive access. Inspect possible residue after interruption. An untested write requires independent proof.
4. Separately verify every workload's actual bind destination, user mappings, access to required subdirectories and intended read/write operations. Use application-specific checks for different paths, read-only workloads or minimal containers. Never grant a workload administrative tools or the API key to perform checks. Host API success always leaves both namespace results unverified.

### Standalone catalog Periphery verification

The original three-argument call continues to use local getfacl and ZFS tools. For catalog Periphery, add a fourth argument to both the mounted parent preflight and the exact child check. Open the read-only connection before each check in Core, using the existing trusted profile and key. Close it in a finally block. Keep the parent check before any mutation and perform the child check after creation or reuse, including after a restart. Preserve the separate Docker and workload checks.

```ts
const readOnly = await connectTrueNas(
  { ...profile.connection, allowCreate: false, allowSetPerm: false }, key
);
try {
  await verifyTrueNasAccess(runner, expected, observed, readOnly);
} finally {
  readOnly.close();
}
```

Only the access check can inspect the configured parent itself this way. The existing dataset operations remain descendant-only. The connection stays in Core. No API key or RPC payload crosses the command runner. Use a dedicated idle connection, a bounded runner, and a timeout sufficient for both directory walks and all API reads. Keep the toolkit's sanitized blocker visible.

- Periphery inspects every component from / to the requested dataset. It checks canonical directories, trusted owners, modes and traversal, then repeats the walk and checks the target again before access. It retains the native UID, GID, group, mapping, exact ZFS mount and writable access checks.
- Within approved storage, Core queries ZFS properties and filesystem.stat, statfs and getacl. Every observed ZFS directory must match the API by source, mount destination, device, inode, owner, group and mode with a trivial POSIX ACL. Mount IDs are checked within each namespace. A hidden child, out-of-scope ZFS ancestor, unsupported mount, ACL discrepancy or changed path stops verification.
- For container-local ancestors such as / and /mnt, the Debian Periphery runner uses its existing /usr/bin/perl on Linux amd64 or arm64 to read the access and default POSIX ACL attributes with lgetxattr. Both reads must explicitly report absent attributes. An ACL blocks access. Missing Perl, unsupported filesystems, denied reads and other inconclusive results block verification. Do not bypass a local_acl_unavailable result. Check the reported directory and the actual runtime.
- The host API and a utility container with Docker host binds cannot establish ACLs for Periphery's private root filesystem. The toolkit starts no helper for these paths. It requires no image change, host device, extra mount or credential forwarding. The read-only path creates no probe files. An explicitly requested write probe cleans up its own identity-checked file on success, errors and catchable termination. After forced termination or an identity change, inspect possible residue manually.

## Permissions for one application directory or regular file

Use `ensureManagedTrueNasPath` from the optional `/truenas` export after registration. Pass the trusted connection profile, API key and dataset request used for verification. The application supplies one approved direct child name, its kind, numeric owner and group, and four-digit octal mode. Keep these choices in trusted application policy. Never forward arbitrary paths or permission requests from prompts.

```ts
const result = await ensureManagedTrueNasPath(profile, apiKey, request, {
  child: "data", kind: "directory", createDirectory: true,
  permissions: { uid: serviceUid, gid: serviceGid, mode: "0750" },
}, { runner, expected, observed, confirmation, beforeMutation });
if (result.status !== "verified") throw new Error("Application path is not ready");
```

- Supply the protected registration confirmation. Every call repeats the dataset and Periphery checks. The helper rejects links, nested mounts, extended ACLs, unexpected owners and group or world writable target modes. Compatible objects need no mutation.
- For an existing regular file use `kind: "file"` and `createDirectory: false`. The helper changes metadata only. The caller owns file creation, content, preservation and publication. Only a root-owned object or one already owned by the requested UID is eligible.
- Permission changes require `FILESYSTEM_ATTRS_WRITE`. Creating a missing directory additionally requires `FILESYSTEM_DATA_WRITE`. The authenticated roles must match the approved profile. Explicit `allowSetPerm: false` blocks changes and `allowCreate: false` blocks directory creation. No roles are granted automatically.
- Hold exclusive access across checks, mutations and job reconciliation. Before any write, `beforeMutation(path)` must durably record the exact intent and return `{ exclusive: true, pending: true }`. TrueNAS uses separate path-based calls. Prevent competing writers and mount changes during this window.
- The helper creates a missing directory with mode 0700 and uses only nonrecursive permission jobs. It never changes the dataset root. Persist the result including stage, creation, permissions and any job ID. On `blocked`, inspect the policy or evidence. On `unverified`, reconcile the job and on-disk object before retrying. Never delete an existing file or regenerate its contents as recovery.
