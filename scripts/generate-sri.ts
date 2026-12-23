// SPDX-License-Identifier: AGPL-3.0-or-later
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'node-html-parser';

const DIST_DIR = resolve(import.meta.dirname, '..', 'apps', 'web', 'dist');

function computeSri(filePath: string): string {
  const content = readFileSync(filePath);
  const hash = createHash('sha384').update(content).digest('base64');
  return `sha384-${hash}`;
}

/** Hash the assets in `distDir`, and pin each one index.html loads to its hash. */
export function generateSri(distDir: string): void {
  const assetsDir = join(distDir, 'assets');
  const indexHtml = join(distDir, 'index.html');
  if (!existsSync(assetsDir)) {
    console.log('No assets directory found. Skipping SRI generation.');
    return;
  }

  const manifest: Record<string, string> = {};
  const files = readdirSync(assetsDir);

  for (const file of files) {
    if (file.endsWith('.js') || file.endsWith('.css')) {
      const filePath = join(assetsDir, file);
      manifest[file] = computeSri(filePath);
    }
  }

  writeFileSync(join(distDir, 'sri-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`SRI manifest generated: ${Object.keys(manifest).length} assets`);

  for (const [file, integrity] of Object.entries(manifest)) {
    console.log(`  ${file}: ${integrity.slice(0, 20)}...`);
  }

  let html: string;
  try {
    html = readFileSync(indexHtml, 'utf-8');
  } catch {
    console.log('No index.html found. Skipping SRI injection.');
    return;
  }
  const root = parse(html);
  let injected = 0;

  for (const script of root.querySelectorAll('script[src]')) {
    const src = script.getAttribute('src') ?? '';
    const filename = src.split('/').pop() ?? '';
    const integrity = manifest[filename];
    if (integrity) {
      script.setAttribute('integrity', integrity);
      script.setAttribute('crossorigin', 'anonymous');
      injected++;
    }
  }

  for (const link of root.querySelectorAll('link[rel="stylesheet"]')) {
    const href = link.getAttribute('href') ?? '';
    const filename = href.split('/').pop() ?? '';
    const integrity = manifest[filename];
    if (integrity) {
      link.setAttribute('integrity', integrity);
      link.setAttribute('crossorigin', 'anonymous');
      injected++;
    }
  }

  if (injected > 0) {
    writeFileSync(indexHtml, root.toString());
    console.log(`SRI attributes injected into ${injected} elements in index.html`);
  }
}

// Run as a script, but stay importable by the tests.
if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  generateSri(DIST_DIR);
}
