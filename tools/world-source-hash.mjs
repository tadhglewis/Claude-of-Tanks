// What the collision manifest was made from. It changes with any line of the code that builds a map.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const WORLD = fileURLToPath(new URL('../src/world', import.meta.url));

export function worldSourceHash() {
  const hash = createHash('sha256');
  const files = readdirSync(WORLD, { recursive: true })
    .map((name) => String(name).replaceAll('\\', '/'))
    .filter((name) => name.endsWith('.js') && !name.includes('.selftest.'))
    .sort();
  for (const name of files) hash.update(name).update(readFileSync(join(WORLD, name), 'utf8').replaceAll('\r\n', '\n'));
  return hash.digest('hex');
}
