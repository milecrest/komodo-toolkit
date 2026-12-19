# Optional TrueNAS dataset provisioning

Development preview for TrueNAS SCALE 25.10.8 and 25.04.2.6. Live appliance, catalog and workload acceptance is pending. Keep automatic provisioning disabled until the checks below pass. Applications can continue with manually prepared storage and no API credential.

## Select the matching WebSocket endpoint

| Appliance release | Trusted endpoint example |
| --- | --- |
| TrueNAS-25.10.8 | `wss://nas.example.org/api/v25.10.5` |
| TrueNAS-25.04.2.6 | `wss://nas.example.org/api/v25.04.2` |

Replace nas.example.org with the appliance hostname covered by the trusted certificate. On upgrade to 25.10.8, change the trusted profile path to `/api/v25.10.5` and rerun read-only checks first. The toolkit checks the exact release returned by system.version before exposing the connection. Unsupported paths are rejected before authentication. No automatic fallback occurs. A certificate issued only for localhost cannot authenticate a LAN address.

## One-time operator setup

1. Create dedicated parent filesystem datasets in TrueNAS. Example native names are `homedata/apps/komodo-managed-apps` for persistent data and `homedata/apps-scratch/komodo-managed-apps` for disposable data. Their host paths start with `/mnt/`. Keep Periphery's private root, repositories and secrets separate. Select POSIX, DISCARD, case-sensitive storage with no extended or default ACLs. Verify parent ownership, trusted ancestors, traversal, encryption and writable mount state. Disallow group and other writes on the parent. The library creates only explicitly requested descendants.
2. Verify the intended server, appliance, pool and Docker daemon independently. From the actual trusted Core runtime check DNS, egress and trusted certificate chain and hostname. Use a canonical lowercase endpoint from the table above. Require a native WebSocket implementation with certificate checks enabled and redirects refused. Never disable TLS checks. A matching appliance version alone cannot identify a host.
3. Review the privileges below before enrolling a dedicated non-root local account. If authorized, create its API key in the TrueNAS UI under API Keys, record the one-time value directly in protected storage and set an expiry. Keep a nonsecret operator profile containing the endpoint, account name, numeric UID, exact effective roles, allowed parent names and flags outside application control. Never accept endpoint, roles or authority from a repository.
4. Supply the key in memory from a trusted caller. Prefer a dedicated protected file readable only by the intended runtime, mounted read-only into Core. Verify the actual mount audience first. Catalog Additional Storage may expose it to both Core and Periphery. Other privileged Actions in Core may also read it. Shared delivery requires explicit approval. Otherwise stop and use manual storage. Keep the key out of Git, site.env, Action interpolation, variables, process arguments, logs, terminals, workload mounts and runner volumes. The library neither stores nor generates keys. Runtime string erasure cannot be guaranteed.
5. Rotate by enrolling a replacement, updating the protected source, opening a fresh read-only session and checking identity, then revoking the old key and checking rejection. Revoke immediately on suspected exposure. Close active sessions and review appliance audit records.

## Authority and evidence

The [25.10.8 middleware](https://github.com/truenas/middleware/tree/29ed02b8082f38494b0d2896bada8151f0d59716/src/middlewared/middlewared) selects v25_10_5 in api/current.py and registers the versioned route in main.py. Its pool_/dataset_query_utils.py returns full dataset names and raw ZFS values. The [25.04.2.6 middleware](https://github.com/truenas/middleware/tree/244b717370fe35fb9eefc3096acfbc25f12b57b6/src/middlewared/middlewared) informed this implementation. Review role.py, plugins/auth.py, plugins/pool_/dataset.py, plugins/filesystem.py, plugins/filesystem_/acl.py, utils/filesystem/acl.py and service/core_service.py against the installed release.

- The client requires API_KEY_PLAIN authentication via auth.login_ex with matching user_info, system.version and exact approved effective roles. FULL_ADMIN is rejected. Read checks require DATASET_READ and FILESYSTEM_ATTRS_READ for pool.dataset.query and filesystem.stat, statfs, getacl and listdir. Confirm complete visibility of the approved tree independently using known present, absent and restricted controls. An empty query is accepted as absence only with completeVisibilityVerified.
- DATASET_WRITE permits pool.dataset.create and can also allow updates. FILESYSTEM_ATTRS_WRITE allows filesystem.setperm and potentially wider changes. Verify access to the caller's own core.get_jobs records. The toolkit's root restrictions constrain its own calls only. Confirm the actual account can receive acceptable privileges. Obtain separate approval for any broader grants before use. Never automatically grant more access to make a check pass.
- Native setperm invokes ACL removal logic even with stripacl disabled. Require an exclusive maintenance window covering other writers, mounts and administrative changes through job completion. A process-local lock alone cannot ensure this. Reject extended and default ACLs. If exclusive access or acceptable role scope cannot be assured, configure permissions manually. API checks and mutations are separate operations with a race window.

## Integrate in a trusted caller

Pin an exact published prerelease containing the subpath as described in [JSR setup](jsr.md). With the package mapped in Deno, this read-only example checks an unencrypted child. The caller supplies the reviewed profile, in-memory credential and intended numeric owner and group.

```ts
import {
  connectTrueNas, verifyTrueNasDataset, type TrueNasProfile
} from "@milecrest/komodo-toolkit/truenas";

export async function checkStorage(profile: TrueNasProfile, key: string, uid: number, gid: number) {
  const connection = await connectTrueNas({
    ...profile, allowCreate: false, allowSetPerm: false
  }, key);
  try {
    return await verifyTrueNasDataset(connection, {
      name: "homedata/apps/komodo-managed-apps/demo",
      encrypted: false,
      root: { uid, gid, mode: "0750" }
    });
  } finally {
    connection.close();
  }
}
```

Provide endpoint, username, uid, roots, approvedRoles, completeVisibilityVerified, allowCreate, allowSetPerm and timeoutMs. The session has one shared deadline of 1 to 300000 ms, one outstanding operation, at most 256 requests and a 512 KiB response check after WebSocket delivery. Enforce transport memory limits separately. Use a fresh session after interruption. No generic RPC, command fallback or automatic retry is exposed.

## Phase A — prepare one dataset at a time

1. Validate every requested name, parent, property and permission before the first write. Order parents before children. Use inspectTrueNasDataset(connection, name) for normalized properties or reliable absence. Inspection errors stop the operation. Use verifyTrueNasDataset(connection, request) for read-only comparison and root mount evidence. Require the expected encryption state and, for encrypted storage, exact ancestor encryptionRoot. Creation inherits encryption. Optional requirements include compression OFF, LZ4 or ZSTD, compressionSource LOCAL or INHERITED, quotaBytes null for no quota or at least 1 GiB, and recordSize 128K or 1M. Omit unspecified settings. Supply root with numeric uid, gid and ordinary four-digit octal mode when ownership matters. existingModes allows explicitly accepted alternatives on reuse only.
2. After review, enable allowCreate on the trusted profile. Enable allowSetPerm separately only for authorized initialization. Call ensureTrueNasDataset(connection, request, authorization). Supply all five authorization booleans. Set reuse only for compatible existing storage, create only for approved creation, initialize only with an explicit root and creation approval. Set exclusive and parentTraversalVerified only after establishing those conditions externally. The helper checks the immediate parent, rejects even an empty directory collision, requests one GENERIC filesystem without ancestor creation and rechecks the mounted child. Initialization checks the empty new root, submits one nonrecursive job, polls its identity and outcome and verifies ownership, mode and mount identity again.
3. Continue only on existing-compatible or created-and-verified. Record name, stage, status, differences, creation, permissions, jobId if available and requiredMount in a protected checkpoint. Treat absent, conflict, failed, unverified or exceptions as stop conditions. A confirmed create can coexist with failed permissions. A lost response can leave a real dataset or running job. Freeze further writes, inspect jobs and storage independently and reconcile manually before resuming. Never blindly repeat, repair existing roots, delete or roll back. Keep earlier successful datasets if a later request fails.

## Phase B — verify access before deployment

1. From the running Periphery namespace verify each exact child mount. A parent bind may miss later ZFS mounts or expose the underlying directory. If needed add the returned requiredMount source and destination as identical writable host paths in the catalog and have the operator recreate or restart the app. Stop the current Action before that interruption. No catalog changes are automated.
2. Start a fresh invocation. Revalidate approved configuration, identity and every dataset in read-only mode. Resolve the actual server and daemon independently. Use the verification call below with a bounded trusted CommandRunner executing as the real identity in the selected namespace. Supply observed server, daemon and namespace from that selection. Matching strings alone cannot prove the runner location.
3. Expected fields are name, server, daemon, namespace (periphery or workload), uid, gid, groups in id -G order, normalized uidMap and gidMap from /proc/self with single spaces between columns and newlines between rows, trusted path owners, timeoutMs and writeProbe. Check the actual canonical mount, ZFS source, writable flags, identity, ancestor ACLs and traversal. Missing evidence blocks acceptance. Only enable the temporary write/read/remove probe with approval and exclusive access. Inspect possible residue after interruption. An untested write requires independent proof.
4. Separately verify every workload's actual bind destination, user mappings, access to required subdirectories and intended read/write operations. Use application-specific checks for different paths, read-only workloads or minimal containers. Never grant a workload administrative tools or the API key to perform checks. Host API success always leaves both namespace results unverified.

### Catalog Periphery consumer adjustment

Upgrade the pinned toolkit package, update the lock and regenerate any bundled Actions. The original three-argument call continues to use local getfacl and ZFS tools. For catalog Periphery, add a fourth argument to both the mounted parent preflight and the exact child check. Open the read-only connection before each check in Core, using the existing trusted profile and key. Close it in a finally block. Keep the parent check before any mutation and perform the child check after creation or reuse, including after a restart. Preserve the separate Docker and workload checks.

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

## Isolated acceptance record

Before production use, record the installed release, sanitized profile and role review, certificate and redirect negatives, credential audience and rotation, exact query visibility, denied operations, collision rejection, a disposable child creation and compatible reuse. Verify ACL refusal, permission job result and independent ownership, interruption recovery, parent mount propagation before and after recreation, Periphery and workload checks, and the manual path with provisioning disabled. Keep raw secrets and RPC payloads out of the record. All live checks remain pending.
