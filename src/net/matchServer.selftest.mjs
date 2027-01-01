// A room on a match server, without the network: nobody who plays hosts it.
import assert from 'node:assert/strict';
import { rules } from './matchServer.js';
import { PrivateRoomClientSession } from './privateRoomSession.js';
import { beginPrivateClientMatch } from './privateMatchHandoff.js';

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

/** Behaves as a room with rules does: what players send only reaches the server. */
const people = new Map();
let ended = false;
const running = rules.open({
  code: 'BCDFG',
  players: () => [...people.values()].map(({ id, name }) => ({ id, name, away: false })),
  send(name, data, to) {
    const text = JSON.stringify(data);
    assert.ok(text.length < 60_000, 'a message fits');
    for (const player of people.values()) {
      if (!to || player.id === to) setTimeout(() => player.emit(name, JSON.parse(text), { id: 'server' }));
    }
  },
  end() { ended = true; },
});

function join(id, name) {
  const listeners = new Map();
  const player = {
    id, name,
    emit(event, ...values) { for (const run of [...listeners.get(event) || []]) run(...values); },
  };
  people.set(id, player);
  return {
    code: 'BCDFG', me: { id, name }, host: undefined, isHost: false,
    find: (wanted) => people.get(wanted),
    on(event, run) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(run);
      return () => listeners.get(event).delete(run);
    },
    send(event, data) {
      const text = JSON.stringify(data);
      setTimeout(() => { if (people.has(id)) running.message(id, event, JSON.parse(text)); });
    },
    sendNewest(event, data) { this.send(event, data); },
    leave() { if (people.delete(id)) running.leave(id); },
  };
}
async function run(ms) {
  for (let at = 0; at < ms; at += 50) { running.tick(0.05); if (at % 250 === 0) await settle(); }
  await settle();
}

// This one only exists once every tank is registered.
const selection = { specId: 't62mv1', equipment: [], camo: 'factory' };
const drive = { throttle: 1, steer: 0, brake: false, fire: false, aimYaw: 0, aimPitch: 0, shellSlot: 0, actionBits: 0 };

const annRoom = join('ann-seat', 'Ann');
const ann = new PrivateRoomClientSession({ room: annRoom, selection, lobby: { mapId: 'verdant', teamSize: 1 } });
await ann.ready;
const bob = new PrivateRoomClientSession({ room: join('bob-seat', 'Bob'), selection, lobby: { mapId: 'desert', teamSize: 7 } });
await bob.ready;
await settle();
const lobby = () => bob.runtime.roomState;
assert.equal(lobby().hostId, 'ann-seat', 'whoever comes first leads');
assert.equal(lobby().mapId, 'verdant');
assert.equal(lobby().teamSize, 1);

bob.submit({ type: 'set_ready', ready: true });
bob.submit({ type: 'start', matchSeed: 7 });
await settle();
assert.equal(lobby().phase, 'waiting', 'nobody else can start');
ann.submit({ type: 'set_ready', ready: true });
await settle();
ann.submit({ type: 'start', matchSeed: 42 });
await settle();
assert.equal(lobby().phase, 'starting');

const annMatch = await beginPrivateClientMatch({ session: ann, playerId: 'ann-seat', lobbyState: lobby() });
const bobMatch = await beginPrivateClientMatch({ session: bob, playerId: 'bob-seat', lobbyState: lobby() });
await run(100);
annMatch.ready();
bobMatch.ready();
await run(200);
assert.equal(lobby().phase, 'playing');
// A copy, because the client fills the same objects each time.
const own = () => ({ ...bobMatch.update(performance.now()).entities.find((entity) => entity.id === 'bob-seat') });
await run(6000);
const before = own();
for (let step = 0; step < 10; step++) { bobMatch.submitInput(drive, 0); await run(200); }
const after = own();
assert.ok(Math.hypot(after.x - before.x, after.z - before.z) > 1, 'his controls move his tank');

// The player who leads goes. Today that would be the end of the battle.
annRoom.leave();
await run(500);
assert.equal(lobby().phase, 'playing', 'the battle goes on');
assert.equal(lobby().hostId, 'bob-seat', 'and someone else leads');
const later = own();
for (let step = 0; step < 5; step++) { bobMatch.submitInput(drive, 0); await run(200); }
assert.ok(Math.hypot(own().x - later.x, own().z - later.z) > 1, 'he still drives');
assert.equal(ended, false);
running.end();
console.log('match server selftest passed');
