/**
 * A whole battle over a bad connection: the real authority and its world, the
 * real client and its prediction, with pictures at the rate of a slow laptop.
 * What a player would see as a jerk is measured and limited here.
 */
import assert from 'node:assert/strict';
import { Vector3 } from 'three';
import { createDedicatedWorldCollision } from '../../server/dedicatedWorldCollision.js';
import { createAuthoritativeMatch } from '../sim/authoritativeMatch.js';
import { createTankState } from '../sim/movement.js';
import { getSpec } from '../vehicles/specs.js';
import '../vehicles/tankFactory.js';
import { LocalTankPredictor } from './localTankPrediction.js';
import { AuthoritativeMatchRuntime, MatchClientRuntime } from './matchRuntime.js';
import { createPredictedCollision } from './predictedCollision.js';
import { decodeEntitySnapshot } from './snapshot.js';

const quantile = (values, part) => values.sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * part))] ?? 0;

/** In order, like the WebSocket it stands for: a late message holds up those after it. */
function lane(delayOf, now) {
  const waiting = [];
  let last = 0;
  return {
    send(value) { last = Math.max(last, now() + delayOf()); waiting.push({ at: last, value }); },
    take(run) { while (waiting[0]?.at <= now()) run(structuredClone(waiting.shift().value)); },
  };
}

export function drive({ mapId = 'verdant', oneWayMs = 145, jitterMs = 10, stallEveryMs = 0, stallMs = 0, fps = 20, seconds = 45, seed = 7, bots = 2 } = {}) {
  let random = seed;
  const next = () => (random = (random * 16807) % 2147483647) / 2147483647;
  let now = 0;
  const delayOf = () => oneWayMs + next() ** 3 * jitterMs + (stallEveryMs && now % stallEveryMs < stallMs ? stallMs - now % stallEveryMs : 0);
  const players = [{ id: 'me', name: 'Me', specId: 'm1a1', team: 'alpha', bot: false }];
  for (let index = 0; index < bots; index++) {
    players.push({ id: `bot${index}`, name: `Bot ${index}`, specId: 'm1a1', team: index % 2 ? 'alpha' : 'bravo', bot: true });
  }
  const simulation = createAuthoritativeMatch({ players, mapId, seed, worldCollision: createDedicatedWorldCollision(mapId) });
  const host = new AuthoritativeMatchRuntime({ simulation, maxCatchUpTicks: 6 });
  const up = lane(delayOf, () => now);
  const down = lane(delayOf, () => now);
  const hostListeners = new Set();
  const clientListeners = new Set();
  const on = (listeners) => (listener) => { listeners.add(listener); return () => listeners.delete(listener); };
  host.attachPeer({ peerId: 'me', transport: { send: down.send, onMessage: on(hostListeners) } });
  const client = new MatchClientRuntime({ playerId: 'me', clock: () => now,
    transport: { send: up.send, onMessage: on(clientListeners) } });
  client.connect();

  const world = createDedicatedWorldCollision(mapId);
  const spec = getSpec('m1a1');
  const entity = { spec, state: createTankState(spec, new Vector3(), 0), combat: null, contactGeom: null, rigidGear: false };
  let breaks = 0;
  const predictor = new LocalTankPredictor({ entity, heightField: world.heightField,
    collision: createPredictedCollision({ worldCollision: world, onBreak: () => { breaks++; } }) });
  const errors = [];
  const own = [];
  const others = [];
  const before = new Map();
  let batch = [];
  let sentAt = -Infinity;
  let shownAt = 0;
  let nextPictureAt = 0;
  let serverAt = 0;
  let readyAt = Infinity;
  let reconciliations = 0;
  let playedMs = 0;
  let turnFor = 0;
  let distance = 0;
  let stillS = 0;
  let backS = 0;
  const steering = { throttle: 1, steer: 0 };
  for (; playedMs < seconds * 1000 && now < 120_000; now++) {
    up.take((message) => { for (const item of message.batch || [message]) for (const listener of hostListeners) listener(item); });
    down.take((message) => { for (const listener of clientListeners) listener(message); });
    // The server wakes up about every tick, and not on the dot.
    if (now >= serverAt) { host.advance(now - (host.at ?? now)); host.at = now; serverAt = now + 14 + Math.floor(next() * 6); }
    if (client.connected && readyAt === Infinity) { readyAt = now; client.readyForMatch(); }
    if (now < nextPictureAt) continue;
    nextPictureAt = now + 1000 / fps * (0.7 + next() * 0.6);
    const elapsedS = (now - shownAt) / 1000;
    shownAt = now;
    const frame = client.update(now);
    const isPlaying = frame?.meta?.phase === 'playing';
    const ticks = client.inputClock.advance(elapsedS);
    predictor.alpha = client.inputClock.alpha;
    if (client.connected && ticks) {
      turnFor -= elapsedS * 1000;
      if (turnFor < -4500) turnFor = 1300;
      steering.steer = turnFor > 0 ? 1 : 0;
      // Against a wall: go back for a while, and try another way.
      stillS = isPlaying && Math.abs(entity.state.speed) < 0.5 ? stillS + elapsedS : 0;
      if (stillS > 1.5) { backS = 2.5; stillS = 0; }
      backS -= elapsedS;
      steering.throttle = backS > 0 ? -1 : 1;
      if (backS > 0) steering.steer = 1;
      const input = { ...steering, brake: false, fire: false, aimYaw: 0, aimPitch: 0, shellSlot: 0, ticks };
      const { send } = client.transport;
      client.transport.send = (message) => { if (message.type === 'input') { batch.push(message); return true; } return send(message); };
      client.submitInput(input);
      client.transport.send = send;
      if (now - sentAt >= 33) { up.send({ batch }); batch = []; sentAt = now; }
      if (isPlaying) predictor.recordInput(input, ticks, client.lastSubmittedInputSeq, client.inputClock.alpha);
    }
    if (!frame?.immediateAuthority) continue;
    const tanks = frame.immediateAuthority.tanks.map((raw) => ({ ...decodeEntitySnapshot(raw), dims: spec.dims }));
    predictor.reconcile(frame.immediateAuthority, false, tanks);
    const from = entity.state.pos.clone();
    predictor.present(elapsedS);
    if (!isPlaying) continue;
    playedMs += elapsedS * 1000;
    const stats = predictor.getStats();
    if (stats.reconciliations > reconciliations && playedMs > 3000) errors.push(stats.lastPositionErrorM);
    reconciliations = stats.reconciliations;
    const moved = entity.state.pos.distanceTo(from);
    distance += moved;
    own.push({ moved, elapsedS, speed: entity.state.speed });
    for (const tank of frame.entities) {
      if (tank.id === 'me') continue;
      const old = before.get(tank.id);
      // How much faster it moved on the screen than it drives.
      if (old && old.at === own.length - 1 && playedMs > 3000) {
        const shown = Math.hypot(tank.x - old.x, tank.z - old.z) / elapsedS;
        const off = Math.abs(shown - Math.hypot(tank.vx, tank.vz));
        others.push(off);
        if (off > 4 && process.env.DETAILS) console.log(tank.id, now, 'shown', shown.toFixed(1), 'speed', Math.hypot(tank.vx, tank.vz).toFixed(1), 'picture', elapsedS, 'moved', Math.hypot(tank.x - old.x, tank.z - old.z).toFixed(2));
      }
      before.set(tank.id, { x: tank.x, z: tank.z, at: own.length });
    }
  }
  const stats = client.getStats();
  return {
    distance: Math.round(distance), answers: errors.length, over5cm: errors.filter((it) => it > 0.05).length,
    over30cm: errors.filter((it) => it > 0.3).length, error95: +quantile(errors, 0.95).toFixed(3), worst: +quantile(errors, 1).toFixed(2),
    others95: +quantile(others, 0.95).toFixed(2), othersWorst: +quantile(others, 1).toFixed(2), breaks,
    guessed: +(stats.buffer.extrapolatedSamples / stats.buffer.sampleCount).toFixed(3), behindMs: Math.round(stats.buffer.interpolationDelayMs),
    spare: stats.inputSpareTicks, dry: host.peers.get('me').inputs.dryTicks, problems: client.errors.length,
  };
}

if (process.argv.includes('--table')) {
  const cases = {
    'home, 60 pictures': { oneWayMs: 20, jitterMs: 5, fps: 60 },
    'VPN, 60 pictures': { fps: 60 },
    'VPN, 20 pictures': {},
    'VPN, uneven': { jitterMs: 60, fps: 60 },
    'VPN, lost packets': { jitterMs: 20, stallEveryMs: 5000, stallMs: 250, fps: 60 },
    'winter': { mapId: process.argv.at(-1) === '--table' ? 'alpine' : process.argv.at(-1), fps: 60 },
  };
  for (const [name, options] of Object.entries(cases)) console.log(name.padEnd(20), JSON.stringify(drive(options)));
} else {
  const far = drive();
  assert.ok(far.distance > 150, 'it drives');
  assert.ok(far.breaks > 0, 'and runs into things that break');
  assert.ok(far.error95 < 0.05 && far.worst < 0.3, `at 20 pictures a second the authority agrees (${JSON.stringify(far)})`);
  const bad = drive({ fps: 60, jitterMs: 20, stallEveryMs: 5000, stallMs: 250 });
  assert.ok(bad.error95 < 0.05 && bad.worst < 0.5, `so it does after stalls (${JSON.stringify(bad)})`);
  const uneven = drive({ fps: 60, jitterMs: 60 });
  assert.ok(uneven.error95 < 0.05 && uneven.worst < 0.3, `and on an uneven connection (${JSON.stringify(uneven)})`);
  assert.ok(uneven.guessed < 0.01 && uneven.others95 < 1, 'where the others move as fast as they drive');
  console.log('onlineDriving.selftest: a far, uneven and stalling connection passed');
}
