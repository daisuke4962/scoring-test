// Puts cloudflared.exe (the program behind the online link) and its licence in apps/desktop/vendor,
// for building the installer and for running from source. A fixed version, each file checked against
// its known SHA-256, so a build never picks up something other than what was tested.
//
//   node apps/desktop/fetch-cloudflared.mjs
//
// cloudflared is Cloudflare's, under the Apache License 2.0: https://github.com/cloudflare/cloudflared
// The installer ships the licence next to the program, as that licence asks.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const VERSION = '2026.11.2';
const FILES = [
  {
    name: 'cloudflared.exe',
    url: `https://github.com/cloudflare/cloudflared/releases/download/${VERSION}/cloudflared-windows-amd64.exe`,
    sha256: '555b46c85582461d189cac30d14ad05480d612613801be9f110b8ce08c5b2113',
    size: 'about 55 MB',
  },
  {
    name: 'cloudflared-LICENSE.txt',
    url: `https://raw.githubusercontent.com/cloudflare/cloudflared/${VERSION}/LICENSE`,
    sha256: '58d1e17ffe5109a7ae296caafcadfdbe6a7d176f0bc4ab01e12a689b0499d8bd',
    size: 'about 11 KB',
  },
];

const here = dirname(fileURLToPath(import.meta.url));
const hash = buf => createHash('sha256').update(buf).digest('hex');

for (const f of FILES) {
  const out = join(here, 'vendor', f.name);
  if (existsSync(out) && hash(readFileSync(out)) === f.sha256) {
    console.log(`${f.name} (cloudflared ${VERSION}) is already in place`);
    continue;
  }
  console.log(`downloading ${f.name} (${f.size}) from ${f.url}`);
  const res = await fetch(f.url);
  if (!res.ok) { console.error(`download failed: HTTP ${res.status}`); process.exit(1); }
  const buf = Buffer.from(await res.arrayBuffer());
  if (hash(buf) !== f.sha256) { console.error(`${f.name} does not match the expected SHA-256; not using it`); process.exit(1); }
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, buf);
  console.log(`wrote ${out}`);
}
