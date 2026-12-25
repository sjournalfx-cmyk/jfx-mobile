#!/usr/bin/env node
/**
 * Bundle-size budget check. Fails (exit 1) when the main entry chunk's
 * gzip size exceeds the budget, so the APK payload can't silently balloon.
 * Run after `npm run build`. Budget rationale: main chunk was 650 KB gzip
 * when introduced (Dec 2026); 700 KB leaves headroom for incremental growth.
 */
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { join } from 'node:path';

const BUDGET_BYTES = 700 * 1024;
const assetsDir = join(process.cwd(), 'dist', 'assets');

if (!existsSync(assetsDir)) {
  console.error('check-bundle: dist/assets not found — run `npm run build` first.');
  process.exit(1);
}

const jsFiles = readdirSync(assetsDir)
  .filter((f) => f.endsWith('.js'))
  .map((f) => ({ name: f, path: join(assetsDir, f), size: statSync(join(assetsDir, f)).size }))
  .sort((a, b) => b.size - a.size);

let failed = false;
for (const file of jsFiles.slice(0, 5)) {
  const gzip = gzipSync(readFileSync(file.path)).length;
  const isMain = /^index-.*\.js$/.test(file.name);
  const over = isMain && gzip > BUDGET_BYTES;
  console.log(
    `${isMain ? '*' : ' '} ${file.name}: ${(file.size / 1024).toFixed(0)} KB raw, ` +
    `${(gzip / 1024).toFixed(0)} KB gzip${over ? '  <-- OVER BUDGET (700 KB)' : ''}`,
  );
  if (over) failed = true;
}

if (failed) {
  console.error('check-bundle: main chunk exceeds the 700 KB gzip budget. Code-split heavy views (React.lazy) or raise the budget deliberately.');
  process.exit(1);
}
console.log('check-bundle: within budget.');
