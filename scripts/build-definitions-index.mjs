import { readdirSync, writeFileSync, existsSync, mkdirSync, copyFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const defsDir = join(root, 'definitions');
const publicDefsDir = join(root, 'public', 'definitions');

function listJson(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort();
}

const clusterFiles = listJson(join(defsDir, 'clusters'));
const deviceFiles = listJson(join(defsDir, 'devices'));

const index = {
  generatedAt: new Date().toISOString(),
  clusters: clusterFiles.map((f) => `clusters/${f}`),
  devices: deviceFiles.map((f) => `devices/${f}`),
};

const indexJson = JSON.stringify(index, null, 2) + '\n';
writeFileSync(join(defsDir, 'index.json'), indexJson, 'utf8');

// Mirror definitions into public/definitions so both `vite dev` and `vite build` serve them.
if (existsSync(publicDefsDir)) {
  rmSync(publicDefsDir, { recursive: true, force: true });
}
mkdirSync(join(publicDefsDir, 'clusters'), { recursive: true });
mkdirSync(join(publicDefsDir, 'devices'), { recursive: true });
writeFileSync(join(publicDefsDir, 'index.json'), indexJson, 'utf8');

for (const f of clusterFiles) {
  copyFileSync(join(defsDir, 'clusters', f), join(publicDefsDir, 'clusters', f));
}
for (const f of deviceFiles) {
  copyFileSync(join(defsDir, 'devices', f), join(publicDefsDir, 'devices', f));
}

console.log(`Generated definitions/index.json (${clusterFiles.length} clusters, ${deviceFiles.length} devices)`);
