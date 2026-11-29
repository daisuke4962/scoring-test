// Puts cloudflared.exe (the program behind the online link) in apps/desktop/vendor, for building the
// installer and for running from source. A fixed version, checked against its known SHA-256, so a
// build never picks up something other than what was tested.
//
//   node apps/desktop/fetch-cloudflared.mjs
//
// cloudflared is Cloudflare's, under the Apache License 2.0: https://github.com/cloudflare/cloudflared
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const VERSION = '2026.11.2';
const SHA256 = '555b46c85582461d189cac30d14ad05480d612613801be9f110b8ce08c5b2113';
const URL = `https://github.com/cloudflare/cloudflared/releases/download/${VERSION}/cloudflared-windows-amd64.exe`;

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, 'vendor', 'cloudflared.exe');
const hash = buf => createHash('sha256').update(buf).digest('hex');

if (existsSync(out) && hash(readFileSync(out)) === SHA256) {
  console.log(`cloudflared ${VERSION} is already in place`);
  process.exit(0);
}
console.log(`downloading cloudflared ${VERSION} (about 55 MB) from ${URL}`);
const res = await fetch(URL);
if (!res.ok) { console.error(`download failed: HTTP ${res.status}`); process.exit(1); }
const buf = Buffer.from(await res.arrayBuffer());
if (hash(buf) !== SHA256) { console.error('the download does not match the expected SHA-256; not using it'); process.exit(1); }
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, buf);
console.log(`wrote ${out}`);
