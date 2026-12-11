// Writes .br and .gz siblings for compressible files in a directory (default ../dist).
// Run after `vite build` (the Dockerfile does); the server prefers these over on-the-fly gzip.
//   node server/precompress.mjs [dir]
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const brotli = promisify(zlib.brotliCompress);
const gzip = promisify(zlib.gzip);
const EXT = new Set(['.html', '.js', '.mjs', '.css', '.json', '.svg', '.txt', '.xml', '.wasm', '.map', '.gltf', '.webmanifest']);
const dir = path.resolve(process.argv[2] || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist'));

async function* walk(d) {
  for (const e of await fs.readdir(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (e.isFile()) yield p;
  }
}

let n = 0, before = 0, after = 0;
for await (const f of walk(dir)) {
  if (!EXT.has(path.extname(f).toLowerCase())) continue;
  const raw = await fs.readFile(f);
  if (raw.length < 1024) continue;
  const br = await brotli(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.length } });
  const gz = await gzip(raw, { level: 9 });
  await fs.writeFile(f + '.br', br);
  await fs.writeFile(f + '.gz', gz);
  n++; before += raw.length; after += br.length;
}
console.log(`precompressed ${n} files in ${dir}: ${(before / 1024).toFixed(0)} KB → ${(after / 1024).toFixed(0)} KB (br)`);
