import { readFileSync, rmSync, mkdirSync, copyFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** Archivos de `const SHELL = [...]` en sw.js, sin './'. */
export function shellFiles(swSource) {
  const m = /SHELL\s*=\s*\[([^\]]*)\]/.exec(swSource);
  if (!m) throw new Error('SHELL no encontrado en sw.js');
  return [...m[1].matchAll(/'([^']*)'|"([^"]*)"/g)].map(x => x[1] ?? x[2]).filter(f => f !== './');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  rmSync('www', { recursive: true, force: true });
  for (const f of shellFiles(readFileSync('sw.js', 'utf8'))) {
    mkdirSync(dirname(join('www', f)), { recursive: true });
    copyFileSync(f, join('www', f));
  }
}
