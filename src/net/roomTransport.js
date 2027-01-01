/**
 * Carries match traffic over a Devs Listened room.
 *
 * Every pair of host and player has one transport. It has a reliable lane for
 * the lobby, combat events and control, and a lane for snapshots and input of
 * which only the newest matters. Both lanes run over the same connection, and
 * the room skips older state for someone whose connection can't keep up.
 */
import { TransportClosedError } from './loopbackTransport.js';
import { snapshotWireCodec } from './snapshotWireCodec.js';

const CONTROL = 'tank';
const STATE = 'tank-state';
// The rooms take about 120 messages a second from one player, so inputs travel
// together. Each one counts: the authority follows all of them in order.
const INPUT_INTERVAL_MS = 1000 / 30;
const MAX_WAITING = 512;
const MAX_TOGETHER = 16;

const decoder = new TextDecoder();
const encoder = new TextEncoder();

/** A new id for each time a player connects, so that late messages are dropped. */
export function createConnectionId() {
  return Math.random().toString(36).slice(2, 10);
}

export class RoomWire {
  constructor(room) {
    this.room = room;
    this.links = new Map();
    this.online = true;
    this.unsubscribe = [
      room.on(CONTROL, (data, from) => this.#receive(data, from, (value) => value)),
      room.on(STATE, (data, from) => this.#receive(data, from,
        (value) => snapshotWireCodec.decode(encoder.encode(String(value))))),
      room.on('leave', (player) => this.links.get(player.id)?.close('peer_left')),
      room.on('back', (player) => this.links.get(player.id)?.flush()),
      room.on('offline', () => { this.online = false; }),
      room.on('online', () => {
        this.online = true;
        for (const link of this.links.values()) link.flush();
      }),
      room.on('end', (reason) => this.close(reason)),
    ];
  }

  #receive(data, from, decode) {
    if (!Array.isArray(data) || !from) return;
    const link = this.links.get(from.id);
    if (!link || link.connection !== data[0]) return;
    for (const value of data.slice(1, 1 + MAX_TOGETHER)) {
      let message;
      try { message = decode(value); } catch (_) { return; }
      link.receive(message);
    }
  }

  /** Talk to one player. A second call for the same player replaces the first. */
  open(peerId, connection) {
    const id = String(peerId);
    this.links.get(id)?.close('peer_replaced');
    const { room } = this;
    const messages = new Set();
    const closes = new Set();
    const waiting = [];
    let closedReason = null;
    let inputTimer = null;
    let pendingInputs = [];
    let inputSentAt = -Infinity;
    const stats = { sent: 0, received: 0, stateSent: 0, stateDropped: 0, inputSent: 0, inputBatches: 0 };
    const isAway = () => !this.online || !!room.find(id)?.away;
    const assertOpen = () => { if (closedReason != null) throw new TransportClosedError(); };
    const sendReplaceable = (...messages) => room.sendNewest(
      STATE, [connection, ...messages.map((message) => decoder.decode(snapshotWireCodec.encode(message)))], id);
    const flushInput = () => {
      inputTimer = null;
      if (!pendingInputs.length || closedReason != null) return;
      const messages = pendingInputs;
      pendingInputs = [];
      if (isAway()) return;
      inputSentAt = performance.now();
      stats.inputSent += messages.length;
      stats.inputBatches++;
      sendReplaceable(...messages);
    };

    const link = {
      kind: 'room',
      connection,
      send(message) {
        assertOpen();
        // The rooms keep only the first few messages while we are offline.
        if (isAway() || waiting.length) {
          if (waiting.length >= MAX_WAITING) return false;
          waiting.push(message);
          link.flush();
          return true;
        }
        stats.sent++;
        room.send(CONTROL, [connection, message], id);
        return true;
      },
      sendState(message) {
        assertOpen();
        if (isAway()) { stats.stateDropped++; return true; }
        stats.stateSent++;
        sendReplaceable(message);
        return true;
      },
      sendInput(message) {
        assertOpen();
        pendingInputs.push(message);
        if (pendingInputs.length >= MAX_TOGETHER) { clearTimeout(inputTimer); flushInput(); }
        else if (inputTimer == null) {
          const wait = INPUT_INTERVAL_MS - (performance.now() - inputSentAt);
          if (wait <= 0) flushInput();
          else inputTimer = setTimeout(flushInput, wait);
        }
        return true;
      },
      flush() {
        while (waiting.length && !isAway() && closedReason == null) {
          stats.sent++;
          room.send(CONTROL, [connection, waiting.shift()], id);
        }
      },
      receive(message) {
        stats.received++;
        link.flush();
        for (const listener of [...messages]) listener(message);
      },
      onMessage(listener) {
        messages.add(listener);
        return () => messages.delete(listener);
      },
      onClose(listener) {
        if (closedReason != null) queueMicrotask(() => listener(closedReason));
        else closes.add(listener);
        return () => closes.delete(listener);
      },
      onError() { return () => {}; },
      close: (reason = 'closed') => {
        if (closedReason != null) return;
        closedReason = String(reason);
        clearTimeout(inputTimer);
        waiting.length = 0;
        if (this.links.get(id) === link) this.links.delete(id);
        for (const listener of [...closes]) listener(closedReason);
        messages.clear();
        closes.clear();
      },
      get readyState() { return closedReason == null ? 'open' : 'closed'; },
      get bufferedAmount() { return 0; },
      get stats() { return { ...stats, waiting: waiting.length }; },
    };
    this.links.set(id, link);
    return link;
  }

  close(reason = 'closed') {
    for (const stop of this.unsubscribe.splice(0)) stop();
    for (const link of [...this.links.values()]) link.close(reason);
  }
}
