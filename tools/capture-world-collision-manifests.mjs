#!/usr/bin/env node

/**
 * Capture where everything stands on every map, for a battle that runs without
 * a screen. Run it after any change to `src/world`: the server and the players
 * must agree on every wall, and `npm test` fails until they do.
 *
 *   npm run capture:collision
 */

import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer';
import { createServer } from 'vite';
import { MAP_IDS } from '../src/world/maps/index.js';
import { worldSourceHash } from './world-source-hash.mjs';

const AT_ONCE = 4;
const outputUrl = new URL('../server/world-collision-manifests.json', import.meta.url);
const server = await createServer({
  root: fileURLToPath(new URL('..', import.meta.url)), logLevel: 'error', server: { host: '127.0.0.1', port: 5870 },
});
await server.listen();
const address = `http://127.0.0.1:${server.httpServer.address().port}/`;

/** Runs in the page. */
function capture(mapId) {
  const world = window.__DEBUG.switchMap(mapId);
  const n = (value) => Math.round(value * 10000) / 10000;
  const pack = (record) => {
    const out = { b: [
      n(record.min[0]), n(record.min[1]), n(record.min[2]),
      n(record.max[0]), n(record.max[1]), n(record.max[2]),
    ] };
    const shape = record.shape2;
    if (shape?.kind === 'obb') out.s = ['o', n(shape.cx), n(shape.cz), n(shape.hw), n(shape.hl), n(shape.yaw)];
    else if (shape?.kind === 'circle') out.s = ['c', n(shape.cx), n(shape.cz), n(shape.r)];
    else if (shape?.kind === 'convex') out.s = ['v', ...shape.points.map(n)];
    if (record.crushable) out.q = 1;
    if (record.crushMin != null) out.m = n(record.crushMin);
    if (record.crushKeep != null) out.e = n(record.crushKeep);
    if (record.kind != null) out.k = record.kind;
    if (record.treeIdx != null) out.t = record.treeIdx;
    if (record.propIdx != null) out.p = record.propIdx;
    return out;
  };
  return {
    obstacles: world.getObstacles().map(pack),
    colliders: world.getColliders().map(pack),
    concealers: world.getConcealment().map((entry) => [n(entry.x), n(entry.z), n(entry.r), n(entry.add)]),
  };
}

async function open() {
  const browser = await puppeteer.launch({
    headless: true, protocolTimeout: 300_000, executablePath: process.env.PUPPETEER_EXECUTABLE_PATH,
    args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 200, height: 120 });
  // Only the game itself, and nothing is drawn: a computer without a graphics card would take minutes for it.
  await page.setRequestInterception(true);
  page.on('request', (request) => (/^(data|blob):/.test(request.url()) || request.url().startsWith(address)
    ? request.continue() : request.abort()));
  await page.evaluateOnNewDocument(() => {
    for (const name of ['drawElements', 'drawArrays', 'drawElementsInstanced', 'drawArraysInstanced']) {
      WebGL2RenderingContext.prototype[name] = () => {};
    }
  });
  await page.goto(`${address}?nosplash`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction('window.__GAME_READY === true', { timeout: 120_000 });
  return { browser, page };
}

const found = {};
const todo = [...MAP_IDS];
await Promise.all(Array.from({ length: AT_ONCE }, async () => {
  const { browser, page } = await open();
  while (todo.length) {
    const mapId = todo.shift();
    const map = found[mapId] = await page.evaluate(capture, mapId);
    console.log(`${mapId}: ${map.obstacles.length} obstacles, ` +
      `${map.colliders.length} colliders, ${map.concealers.length} concealers`);
  }
  await browser.close();
}));
await server.close();

writeFileSync(outputUrl, JSON.stringify({
  version: 1,
  source: worldSourceHash(),
  terrainSeed: 1337,
  propsSeed: 2002,
  vegetationSeed: 2001,
  maps: Object.fromEntries(MAP_IDS.map((mapId) => [mapId, found[mapId]])),
}));
console.log(`wrote ${fileURLToPath(outputUrl)}`);
