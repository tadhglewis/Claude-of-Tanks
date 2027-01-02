// A room on a server, without the network: nobody who plays hosts it.
import assert from 'node:assert/strict';
import serveRoom from './matchServer.js';
import { PrivateRoomClientSession } from './privateRoomSession.js';
import { beginPrivateClientMatch } from './privateMatchHandoff.js';

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

/** Behaves as a room with a server file does: what players send only reaches that. */
const people = new Map();
function listening(more) {
  const listeners = new Map();
  return {
    ...more,
    on(event, run) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(run);
      return () => listeners.get(event).delete(run);
    },
    emit(event, ...values) { for (const run of [...listeners.get(event) || []]) run(...values); },
  };
}
const server = { id: 'server', name: 'Server', role: 'server', isHost: true };
const serverRoom = listening({
  code: 'BCDFG', me: server, host: server, isHost: true, shared: {},
  find: (id) => people.get(id),
  send(name, data, to) {
    const text = JSON.stringify(data);
    assert.ok(text.length < 60_000, 'a message fits');
    for (const player of people.values()) {
      if (!to || player.id === to) setTimeout(() => player.room.emit(name, JSON.parse(text), server));
    }
  },
  sendNewest(name, data, to) { this.send(name, data, to); },
});
const stop = serveRoom(serverRoom);

function join(id, name) {
  const room = listening({
    code: 'BCDFG', me: { id, name }, host: server, isHost: false, shared: {},
    find: (wanted) => (wanted === 'server' ? server : people.get(wanted)),
    send(event, data) {
      const text = JSON.stringify(data);
      setTimeout(() => { if (people.has(id)) serverRoom.emit(event, JSON.parse(text), people.get(id)); });
    },
    sendNewest(event, data) { this.send(event, data); },
    leave() { const gone = people.get(id); if (people.delete(id)) serverRoom.emit('leave', gone); },
  });
  people.set(id, { id, name, room });
  return room;
}
/** The battle runs by itself, as it does on the server. */
const run = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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
stop();

// The server is started again in the same room.
bob.detach();
let asked = false;
bob.room.on('tank-host', () => { asked = true; });
Object.assign(serverRoom, { returned: true });
const stopAgain = serveRoom(serverRoom);
await settle();
assert.ok(asked, 'whoever is still there hears that they have to join again');
const bobAgain = new PrivateRoomClientSession({ room: bob.room, selection });
await bobAgain.ready;
assert.equal(bobAgain.runtime.roomState.hostId, 'bob-seat');
stopAgain();
console.log('match server selftest passed');
