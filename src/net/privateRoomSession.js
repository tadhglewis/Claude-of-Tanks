import { LOBBY_PHASES, createLobby, seatLobbyPlayer, serializeLobby } from './lobby.js';
import { LobbyHostRuntime } from './lobbyRuntime.js';
import { MatchClientRuntime } from './matchRuntime.js';
import { maybeCreateAdverseNetworkTransport } from './adverseNetworkTransport.js';
import { MESSAGE_TYPES, createEnvelope } from './protocol.js';
import { RoomWire, createConnectionId } from './roomTransport.js';

/** How many people play together. Bots take the other places. */
export const MAX_ROOM_PLAYERS = 4;
export const JOIN = 'tank-join';
const HOST = 'tank-host';
const ENTER = 'tank-enter';
const WAIT = 'tank-wait';
const CONNECT_TIMEOUT_MS = 12_000;

function roomInfoOf(room, mode, me = room.me) {
  return {
    peerId: me.id,
    hostId: room.host.id,
    roomCode: room.code,
    maxPlayers: MAX_ROOM_PLAYERS,
    mode,
  };
}

/** The lobby and the match of a Devs Listened room, for the player who hosts it or for a server. */
export class PrivateRoomHostSession {
  constructor({
    room,
    /** Who leads the lobby. On a server that is a player it isn't itself. */
    host = room?.me,
    mode = 'private',
    hostSpecId = null,
    hostEquipment = [],
    hostCamo = 'factory',
    mapId = 'random',
    teamSize = 2,
    isVehicleAllowed = () => true,
    isCamoAllowed = () => true,
    isMapAllowed = () => true,
    onStart = null,
    onError = null,
  } = {}) {
    if (!host || !room.code) throw new TypeError('an open room is required');
    this.room = room;
    this.role = 'host';
    this.roomInfo = roomInfoOf(room, mode, host);
    this.isVehicleAllowed = isVehicleAllowed;
    this.isCamoAllowed = isCamoAllowed;
    this.isMapAllowed = isMapAllowed;
    this.onError = onError;
    this.battle = null;
    this.closed = false;
    /** Players who came at a moment when nobody can enter, such as while a battle loads. */
    this.waiting = new Map();
    this.lobby = createLobby({
      roomCode: room.code,
      hostId: host.id,
      hostName: host.name,
      hostSpecId,
      hostEquipment,
      hostCamo,
      maxPlayers: MAX_ROOM_PLAYERS,
      mode,
      mapId,
      teamSize,
    });
    this.runtime = new LobbyHostRuntime({
      lobby: this.lobby, isVehicleAllowed, isCamoAllowed, isMapAllowed, onStart,
    });
    this.wire = new RoomWire(room);
    this.unsubscribe = [
      room.on(JOIN, (request, from) => this.#join(from, request)),
      room.on('leave', (player) => this.waiting.delete(player.id)),
      this.runtime.onState(() => this.#describe()),
    ];
    // For players who were here before this lobby, such as when the last host left.
    if (host.id === room.me.id) askToJoin(room);
    this.#describe();
  }

  /** What the list of public battles says about this one. */
  #describe() {
    if (this.closed || this.lobby.mode !== 'public') return;
    const about = {
      map: this.battle?.mapId || this.lobby.mapId,
      size: this.lobby.teamSize,
      playing: this.lobby.phase !== LOBBY_PHASES.WAITING,
    };
    const text = JSON.stringify(about);
    if (text === this.described) return;
    this.described = text;
    this.room.makePublic(about);
  }

  /** For whoever came before this lobby was there. */
  join(from, request) { this.#join(from, request); }

  #join(from, request) {
    if (this.closed || !from || from.isMe || typeof request?.connection !== 'string') return;
    this.waiting.set(from.id, request);
    this.#admit(from.id);
  }

  #admit(id) {
    const request = this.waiting.get(id);
    const from = this.room.find(id);
    if (!request || !from) { this.waiting.delete(id); return; }
    const player = { id, name: from.name, ...this.#selection(request.selection) };
    try {
      if (!this.battle) {
        if (this.lobby.phase !== LOBBY_PHASES.WAITING) return;
        const transport = this.wire.open(id, request.connection);
        this.waiting.delete(id);
        this.runtime.attachPeer({ peerId: id, transport, player });
        return;
      }
      const { host, simulation, mapId, players } = this.battle;
      if (this.lobby.phase === LOBBY_PHASES.WAITING) {
        const transport = this.wire.open(id, request.connection);
        this.waiting.delete(id);
        host.rejoinPeer({ peerId: id, transport, player });
        this.#greet(id);
        return;
      }
      if (this.lobby.phase !== LOBBY_PHASES.PLAYING) return;
      // Someone who loaded the page again still has a tank in this battle.
      this.wire.links.get(id)?.close('peer_replaced');
      const seat = simulation.takeSeat?.(id);
      if (!seat) {
        this.room.send(WAIT, { connection: request.connection }, id);
        return;
      }
      const transport = this.wire.open(id, request.connection);
      this.waiting.delete(id);
      seatLobbyPlayer(this.lobby, player, seat.team);
      this.room.send(ENTER, {
        connection: request.connection,
        entityId: seat.entityId,
        mapId,
        players: players.map((entry) => entry.id === seat.entityId
          ? { ...entry, name: from.name } : entry),
        lobby: serializeLobby(this.lobby),
      }, id);
      host.attachPeer({ peerId: id, transport, entityId: seat.entityId,
        metadata: { mode: this.lobby.mode, name: from.name } });
      this.#greet(id);
      host.announceRoom();
    } catch (error) {
      this.waiting.delete(id);
      if (this.onError) this.onError(error);
    }
  }

  /** Their own hello was lost if they had to wait. A second one does nothing. */
  #greet(id) {
    this.battle.host.acceptPeerMessage(id,
      createEnvelope(MESSAGE_TYPES.HELLO, { playerId: id, metadata: null }));
  }

  #selection(raw) {
    const specId = String(raw?.specId || '');
    const camo = String(raw?.camo || 'factory');
    return {
      specId: specId && this.isVehicleAllowed(specId) ? specId : null,
      equipment: Array.isArray(raw?.equipment) ? raw.equipment : [],
      camo: this.isCamoAllowed(camo) ? camo : 'factory',
    };
  }

  /** A battle started or ended, so whoever waits may be able to enter. */
  phaseChanged() {
    queueMicrotask(() => {
      if (this.closed) return;
      this.#describe();
      for (const id of [...this.waiting.keys()]) this.#admit(id);
    });
  }

  command(command) { return this.runtime.command(this.roomInfo.peerId, command); }

  /** Give the open transports to the match. */
  takeMatchChannels() { return this.runtime.releaseTransports(); }

  bindBattle(battle) { this.battle = battle || null; }

  removePeer(playerId, reason) { this.wire.links.get(String(playerId))?.close(reason); }

  /** Stop, but stay in the room: someone else hosts it now. */
  detach(reason = 'host_changed') {
    if (this.closed) return false;
    this.closed = true;
    for (const stop of this.unsubscribe) stop();
    this.waiting.clear();
    this.runtime.close(reason);
    this.battle?.host.close(reason);
    this.wire.close(reason);
    return true;
  }

  close(reason = 'host_closed') { if (this.detach(reason)) this.room.leave(); }
}

/** The side of a player who joined someone else's room. */
export class PrivateRoomClientSession {
  constructor({
    room,
    mode = 'private',
    selection = {},
    /** The battlefield and team size, if this player turns out to lead the lobby on a server. */
    lobby = {},
    onEnter = null,
    onWait = null,
    timeoutMs = CONNECT_TIMEOUT_MS,
  } = {}) {
    if (!room?.me || room.isHost) throw new TypeError('a room with another host is required');
    this.room = room;
    this.role = 'client';
    this.roomInfo = roomInfoOf(room, mode);
    this.closed = false;
    const connection = createConnectionId();
    const hostId = room.host.id;
    this.wire = new RoomWire(room);
    this.runtime = new MatchClientRuntime({
      transport: this.wire.open(hostId, connection),
      playerId: room.me.id,
    });
    let settle;
    let fail;
    this.ready = new Promise((resolve, reject) => { settle = resolve; fail = reject; });
    this.ready.catch(() => {});
    this.fail = fail;
    this.timer = setTimeout(() => fail(new Error('The host doesn’t answer. Try again in a moment.')), timeoutMs);
    const connected = () => { clearTimeout(this.timer); settle(this); };
    this.unsubscribe = [
      this.runtime.onRoomState(connected),
      room.on(WAIT, (data, from) => {
        if (from.id !== hostId || data?.connection !== connection) return;
        connected();
        if (onWait) onWait();
      }),
      room.on(ENTER, (data, from) => {
        if (from.id !== hostId || data?.connection !== connection || !Array.isArray(data.players)) return;
        connected();
        if (onEnter) onEnter(data);
      }),
    ];
    room.send(JOIN, { connection, selection, lobby }, 'host');
    this.runtime.connect({ mode, phase: 'lobby' });
  }

  onState(listener) { return this.runtime.onRoomState(listener); }

  submit(command) { return this.runtime.submitRoomCommand(command); }

  async takeMatchClient() {
    await this.ready;
    if (!this.runtime.connected) {
      const wrapped = maybeCreateAdverseNetworkTransport(this.runtime.transport);
      if (wrapped !== this.runtime.transport) this.runtime.replaceTransport(wrapped);
    }
    this.runtime.beginMatchHandshake({ mode: this.roomInfo.mode });
    return this.runtime;
  }

  /** Stop, but stay in the room: there is a new lobby in it. */
  detach(reason = 'host_changed') {
    if (this.closed) return false;
    this.closed = true;
    clearTimeout(this.timer);
    this.fail(new Error('The room closed.'));
    for (const stop of this.unsubscribe) stop();
    this.wire.close(reason);
    return true;
  }

  close(reason = 'client_closed') { if (this.detach(reason)) this.room.leave(); }
}

/** Tells everyone in the room to join again, as whoever hosts it doesn't know them yet. */
export function askToJoin(room) { room.send(HOST, {}); }

/** Runs when whoever hosts the room opened a lobby. Returns a function that stops it. */
export function onLobbyOpened(room, run) {
  return room.on(HOST, (_data, from) => { if (from?.isHost) run(); });
}
