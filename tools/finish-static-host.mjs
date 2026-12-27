#!/usr/bin/env node
// Finishes dist/ for a plain static host with a 25 MB file limit.
// Run after `npm run build`. vercel.json does the same routing on Vercel.
import { copyFile, mkdir, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist');
const DOC_TOPICS = ['simulation', 'vehicles', 'rendering', 'worlds', 'multiplayer', 'interface', 'studio'];

// Pretty routes: the host serves /name from name.html.
await copyFile(path.join(DIST, 'index.html'), path.join(DIST, 'studio.html'));
await copyFile(path.join(DIST, 'gallery.html'), path.join(DIST, 'surface-studio.html'));
await mkdir(path.join(DIST, 'docs'), { recursive: true });
for (const topic of DOC_TOPICS) {
  await copyFile(path.join(DIST, 'docs-topic.html'), path.join(DIST, 'docs', `${topic}.html`));
}

// Media that only the README uses, no page of the game.
await rm(path.join(DIST, 'media/featured/claude-of-tanks-gameplay.mp4'), { force: true });
const loops = path.join(DIST, 'media/feature-loops-r1');
for (const name of await readdir(loops)) {
  if (name.endsWith('.gif')) await rm(path.join(loops, name));
}
console.log('[static-host] dist/ is ready');
