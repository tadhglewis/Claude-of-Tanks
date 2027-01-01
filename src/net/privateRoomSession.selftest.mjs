// Several players in one Devs Listened room, without the network.
import assert from 'node:assert/strict';
import { PrivateRoomClientSession, PrivateRoomHostSession, onLobbyOpened } from './privateRoomSession.js';
import { beginPrivateClientMatch, beginPrivateHostMatch } from './privateMatchHandoff.js';
import { createAuthoritativeMatch } from '../sim/authoritativeMatch.js';
import { serializeLobby } from './lobby.js';

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

/** Behaves as the rooms do: ordered, asynchronous, JSON only. */
class Hub {
  constructor() { this.rooms = []; this.hostId = null; this.about = null; }
  join(id, name) {
    const hub = this;
    const listeners = new Map();
    const room = {
      code: 'ABCDE', link: 'https://example.test/?dl-room=ABCDE', shared: {},
      get me() { return room.players.find((player) => player.id === id); },
      get host() { return room.players.find((player) => player.isHost); },
      get isHost() { return hub.hostId === id; },
      get players() {
        return hub.rooms.map((entry) => ({
          id: entry.id, name: entry.name, isMe: entry.id === id, isHost: entry.id === hub.hostId, away: !!entry.away,
        }));
      },
      find: (wanted) => room.players.find((player) => player.id === wanted),
      on(event, run) {
        if (!listeners.has(event)) listeners.set(event, new Set());
        listeners.get(event).add(run);
        return () => listeners.get(event).delete(run);
      },
      emit(event, ...values) { for (const run of [...listeners.get(event) || []]) run(...values); },
      send(event, data, to) {
        const text = JSON.stringify(data);
        assert.ok(text.length < 60_000, 'a message fits');
        const target = to === 'host' ? hub.hostId : to;
        for (const entry of hub.rooms) {
          if (entry.id === id || (target && entry.id !== target)) continue;
          setTimeout(() => entry.room.emit(event, JSON.parse(text), entry.room.find(id)));
        }
      },
      sendNewest(event, data, to) { room.send(event, data, to); },
      makePublic(about) { assert.ok(room.isHost); hub.about = about; },
      leave() { hub.leave(id); },
    };
    this.hostId ||= id;
    this.rooms.push({ id, name, room });
    return room;
  }
  leave(id) {
    const entry = this.rooms.find((candidate) => candidate.id === id);
    if (!entry) return;
    this.rooms = this.rooms.filter((candidate) => candidate !== entry);
    entry.room.emit('end', 'left');
    for (const { room } of this.rooms) room.emit('leave', { id, name: entry.name }, 'left');
    if (this.hostId === id) {
      this.hostId = this.rooms[0]?.id || null;
      for (const { room } of this.rooms) room.emit('host', room.host);
    }
  }
}

const simulationFactory = (options) => createAuthoritativeMatch({ ...options, countdownS: 0 });
const selection = { specId: 'm1a2', equipment: [], camo: 'factory' };
const drive = { throttle: 1, steer: 0, brake: false, fire: false, aimYaw: 0, aimPitch: 0, shellSlot: 0, actionBits: 0 };

const hub = new Hub();
const annRoom = hub.join('ann', 'Ann');
let started = null;
const ann = new PrivateRoomHostSession({
  room: annRoom, mode: 'public', hostSpecId: 'm1a2', mapId: 'verdant', teamSize: 2,
  onStart: (state) => { started = state; }, onError: (error) => { throw error; },
});
assert.deepEqual(hub.about, { map: 'verdant', size: 2, playing: false });

// Bob joins the lobby, and is in the first battle.
const bob = new PrivateRoomClientSession({ room: hub.join('bob', 'Bob'), mode: 'public', selection });
await bob.ready;
assert.equal(bob.runtime.roomState.players.length, 2);
assert.equal(ann.lobby.players.get('bob').specId, 'm1a2', 'they bring their tank along');
bob.submit({ type: 'set_ready', ready: true });
ann.command({ type: 'set_ready', ready: true });
await settle();
ann.command({ type: 'start', matchSeed: 42 });
await settle();
assert.equal(started.phase, 'starting');

// Dan comes while the battle loads, so he has to wait for it.
const entries = {};
const danRoom = hub.join('dan', 'Dan');
let dan = new PrivateRoomClientSession({
  room: danRoom, mode: 'public', selection, onEnter: (entry) => { entries.dan = entry; },
});
await settle();
assert.equal(ann.waiting.size, 1);

const hosted = beginPrivateHostMatch({ session: ann, lobbyState: serializeLobby(ann.lobby), simulationFactory });
const bobMatch = await beginPrivateClientMatch({ session: bob, playerId: 'bob' });
await settle();
hosted.ready();
bobMatch.ready();
await settle();
const run = async (ms) => {
  for (let at = 0; at < ms; at += 50) { hosted.advance(50); if (at % 500 === 0) await settle(); }
  await settle();
};
await run(200);
assert.equal(hosted.host.matchStarted, true);
assert.equal(hub.about.playing, true);

// What someone missed while their connection was away arrives when it's back.
const bobEntry = hub.rooms.find(({ id }) => id === 'bob');
bobEntry.away = true;
hosted.sendRoomChat('hello');
hosted.host.announceRoom();
const { waiting } = ann.wire.links.get('bob').stats;
assert.ok(waiting > 0);
bobEntry.away = false;
annRoom.emit('back', annRoom.find('bob'));
assert.equal(ann.wire.links.get('bob').stats.waiting, 0);

// Now he gets a bot's tank, which the bot drives until his screen has loaded.
await dan.ready;
const { simulation } = hosted;
const seat = simulation.entityById.get(entries.dan.entityId);
assert.match(seat.id, /^bot-/);
assert.equal(seat.bot, true);
assert.equal(entries.dan.mapId, 'verdant');
assert.equal(entries.dan.players.find((player) => player.id === seat.id).name, 'Dan');
const danMatch = await beginPrivateClientMatch({ session: dan, playerId: 'dan', entry: entries.dan });
danMatch.ready();
await run(100);
assert.equal(seat.bot, false, 'he drives it himself now');
danMatch.submitInput(drive, hosted.host.tick);
await run(1500);
assert.ok(seat.state.speed > 0.5, `his controls move the tank (${seat.state.speed})`);
const view = danMatch.update(performance.now());
assert.ok(view.entities.some((entity) => entity.id === seat.id), 'he sees his own tank');
assert.equal(danMatch.client.errors.length, 0);
assert.equal(bobMatch.client.errors.length, 0);
assert.ok(ann.lobby.players.has('dan'));

// Dan loads the page again. A bot drives meanwhile, and he gets a tank again.
dan = new PrivateRoomClientSession({
  room: danRoom, mode: 'public', selection, onEnter: (entry) => { entries.again = entry; },
});
await dan.ready;
assert.equal(seat.bot, true);
const again = await beginPrivateClientMatch({ session: dan, playerId: 'dan', entry: entries.again });
again.ready();
await run(100);
assert.equal(simulation.entityById.get(entries.again.entityId).bot, false);

// Bob leaves, so a bot takes his tank. When he comes back he gets it again.
const bobTank = simulation.entityById.get('bob');
bob.close();
await settle();
assert.equal(bobTank.bot, true);
assert.equal(ann.lobby.players.has('bob'), false);
await run(500);
const bobBack = new PrivateRoomClientSession({
  room: hub.join('bob', 'Bob'), mode: 'public', selection, onEnter: (entry) => { entries.bob = entry; },
});
await bobBack.ready;
assert.equal(entries.bob.entityId, 'bob');

// When it is over, everyone is in the lobby as themselves.
for (const entity of simulation.entities) if (entity.team === 'bravo') entity.combat.destroyed = true;
await run(200);
assert.equal(again.client.roomState.phase, 'waiting');
assert.deepEqual([...ann.lobby.players.keys()].sort(), ['ann', 'bob', 'dan']);
assert.equal(hub.about.playing, false);

// Strangers don't have to be ready in a public battle, and the next one starts for everyone.
hosted.roomCommand({ type: 'set_ready', ready: true });
hosted.roomCommand({ type: 'start', matchSeed: 43 });
await settle();
assert.equal(again.client.roomState.round, 2, JSON.stringify(hosted.client.errors));
hosted.prepareRound({ lobbyState: hosted.client.roomState });
assert.ok(hosted.simulation.entityById.has('dan'), 'and they have their own tank in it');
assert.equal(again.client.buffer.immediateEntityId, 'dan');

// Bob is still loading. After a while a bot drives for him, until he's done.
hosted.ready();
again.ready();
await settle();
await run(19_000);
assert.equal(hosted.host.matchStarted, false);
await run(2_000);
assert.equal(hosted.host.matchStarted, true);
assert.equal(hosted.simulation.entityById.get('bob').bot, true);
bobBack.runtime.readyForMatch();
await run(100);
assert.equal(hosted.simulation.entityById.get('bob').bot, false);

// The host leaves. Someone else opens a lobby, and the others find it.
const reopened = [];
onLobbyOpened(danRoom, () => reopened.push('dan'));
hosted.close('left');
assert.equal(again.client.closed, true);
assert.equal(danRoom.isHost, true);
dan.detach();
const danHost = new PrivateRoomHostSession({ room: danRoom, mode: 'private', hostSpecId: 'm1a2', teamSize: 1 });
const newBob = new PrivateRoomClientSession({ room: hub.rooms.find(({ id }) => id === 'bob').room, selection });
await newBob.ready;
assert.equal(danHost.lobby.players.size, 2);
assert.equal(reopened.length, 0, 'your own lobby is no news to you');

// Two more friends fit in, although it was 1 vs 1.
for (const name of ['Eve', 'Fay']) {
  await new PrivateRoomClientSession({ room: hub.join(name.toLowerCase(), name), selection }).ready;
}
assert.equal(danHost.lobby.teamSize, 2);
assert.equal(danHost.lobby.players.size, 4);
danHost.close();
console.log('privateRoomSession.selftest: lobby, entering a battle, coming back and a new host passed');
process.exit(0);
