# Minimal synthetic integration

This is a generation example, not a deployable stack. The caller supplies its own real Compose definition, server, authorization and deployment workflow. Only the port is included in `EXAMPLE_SETTINGS`; the stack name and server are used to render native resources but are not copied into the variable. Use the exact same source-controlled `config/site.env` for both. Select one writer for the variable. Guarded API publication is recommended for collision-sensitive settings; native Resource Sync is an alternative when the caller controls collision checks.

From a consumer-owned Node build script (run with the example directory as its trusted canonical root, after building/installing the toolkit):

```js
import { resolve } from 'node:path';
import { generateIntegration } from '@komodo-toolkit/core/manifest';
import { parseStrictJson } from '@komodo-toolkit/core/json';
import { readTrustedArtifact, writeArtifact } from '@komodo-toolkit/core/files';
const root = resolve('.');
const manifest = parseStrictJson(await readTrustedArtifact(root, 'manifest.json'));
const result = await generateIntegration(manifest, p => readTrustedArtifact(root, p));
// Inspect result.files or review them in Git. This loop is explicit and optional.
for (const [p, contents] of Object.entries(result.files)) {
  await writeArtifact(root, p, contents);
}
```

This example requires a trusted checkout without symlinks or concurrent untrusted writers. Existing files are rejected by default. There is no generated-file tracking. Use a caller-selected explicit replacement for regeneration after review. No API call, secret retrieval, approval, or deployment occurs during generation. The source package names remain provisional and private.

## Optional generated configuration form

Use the very same manifest schema and authoritative file with the form engine, before proposing changes to Git. This example accepts a caller-provided line transport; it performs no writes:

```js
import { parseLiteralEnv } from '@komodo-toolkit/core/config';
import { collectConfiguration, terminalFormIO } from '@komodo-toolkit/core/schema';
import { formatConfigurationFile } from '@komodo-toolkit/core/manifest';

// manifest and readTrustedArtifact are from the first example.
const original = await readTrustedArtifact(root, manifest.configuration.path);
const proposed = await collectConfiguration(
  manifest.configuration.schema, parseLiteralEnv(original), terminalFormIO(ask),
  { timeoutMs: 900_000, confirm: true },
);
if (proposed !== null) {
  const next = formatConfigurationFile('env', manifest.configuration.schema, original, proposed);
  // Return next to your own Git review workflow.
  // Generate from next for review, then publish from the approved configuration.
}
```

`ask` is an application-supplied async line-input function, not a toolkit service. A real Komodo Action can instead use the experimental `collectTerminalConfiguration` adapter after live verification. Do not enter secret values. The native Procedure remains application-controlled: compose an approved configuration Action and any verification Action in the desired stages. No procedure is created or run by this example.

An optional manifest declaration `"form": {"schemaOutput": "komodo/form-schema.json"}` emits the same versioned schema as JSON for a consumer's form build. It does not duplicate actual configuration or automatically save, approve, publish or deploy anything. Omit the declaration when the form reads the manifest schema directly.

## Publish the approved configuration without claiming another application's variable

Use a unique caller-selected name and stable description. The manifest declares `variable.description` for this example; it is not part of the JSON projection. To use the guarded API path, omit `variable.resourceOutput` before generation so Resource Sync cannot also manage this variable. Generate from the approved configuration, then explicitly invoke the following in an authorized Action (with the caller's explicit `mode` of `create` or `update`):

```ts
import { writeOwnedVariable } from '@komodo-toolkit/core/komodo';
// result is the generated output from the approved configuration.
await writeOwnedVariable(komodo, result.variable.name, result.variable.value,
  mode, 10_000, manifest.variable.description);
```

The guarded helper refuses to adopt an existing variable with missing or different ownership, even if its value happens to match. There is no registry, additional variable, or JSON metadata. Native name-based updates are not atomic ownership checks; use one authorized writer and unique names. Do not claim existing unmarked variables automatically. The operator must verify ownership independently before any manual migration. The helper cannot detect other applications reading the same variable.

If explicitly choosing Resource Sync instead, retain/add `variable.resourceOutput` in the manifest and use the generated definition in a caller-configured sync. Disable unmatched-resource deletion unless deliberately authorized. The caller must perform `checkVariableOwnership` against the exact name/description and review the native changes before applying the sync. Resource Sync itself does not execute the check, and the check is not atomic. Do not also publish via an Action. Actual native behavior remains to be verified.
