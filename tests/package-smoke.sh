#!/bin/sh
# Repository-local test: install actual npm tarballs in a fresh isolated consumer, no registry or scripts.
set -eu
root=$(pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT HUP INT TERM
mkdir "$work/artifacts" "$work/consumer"
npm pack --ignore-scripts --workspace @komodo-toolkit/core --workspace @komodo-toolkit/testkit --pack-destination "$work/artifacts" >/dev/null
cd "$work/consumer"
printf '%s\n' '{"name":"fixture-consumer","private":true,"type":"module"}' > package.json
npm install --offline --ignore-scripts --no-audit --no-fund "$work/artifacts/"*.tgz
node --input-type=module <<'JS'
import assert from 'node:assert/strict';
import {parseStrictJson} from '@komodo-toolkit/core/json';
import {generateIntegration} from '@komodo-toolkit/core/manifest';
import {readdirSync} from 'node:fs';
import {mockPrompts} from '@komodo-toolkit/testkit';
assert.deepEqual(parseStrictJson('{"a":1}'),{a:1});
assert.equal(typeof generateIntegration,'function');
assert.equal(typeof mockPrompts,'function');
// All shipped modular entry points must import from the installed tarball, not the source tree.
for(const name of readdirSync('node_modules/@komodo-toolkit/core/dist').filter(n=>n.endsWith('.js'))){
 const module=await import('@komodo-toolkit/core/'+name.slice(0,-3));assert.ok(Object.keys(module).length,name);
}
const sdk=await import('@komodo-toolkit/core');assert.equal(typeof sdk.generateIntegration,'function');
assert.equal(typeof sdk.readTrustedArtifact,'undefined','Node-specific files must not enter the Action barrel');
assert.equal(typeof sdk.localCommandRunner,'undefined','Node-specific commands must not enter the Action barrel');
JS
cat > consumer.ts <<'TS'
import { generateIntegration, type IntegrationManifest } from '@komodo-toolkit/core/manifest';
import { localCommandRunner } from '@komodo-toolkit/core/local-command';
import { readTrustedArtifact } from '@komodo-toolkit/core/files';
import { mockPrompts } from '@komodo-toolkit/testkit';
import type { CommandRunner } from '@komodo-toolkit/core/host';
const runner: CommandRunner = localCommandRunner({maxOutputBytes: 4096});
const manifest: IntegrationManifest = {version:1,application:'fixture',configuration:{path:'settings.json',format:'json',schema:{version:1,fields:[]}}};
const output = generateIntegration(manifest, path=>readTrustedArtifact('/fixture',path));
void [runner, output, mockPrompts([])];
TS
if [ -x "$root/node_modules/.bin/tsc" ]; then compiler="$root/node_modules/.bin/tsc"; else compiler=$(command -v tsc); fi
"$compiler" --noEmit --strict --module NodeNext --moduleResolution NodeNext --target ES2022 --lib ES2022,DOM consumer.ts
printf '%s\n' 'Installed package smoke and TypeScript consumer checks passed.' 
