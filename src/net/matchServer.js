/**
 * The rules of an online battle, for a match server without a host player.
 *
 * `open` gets a room of Devs Listened: `send(name, data, to)`, `players()` and
 * `end()`. The first player who comes leads the lobby. When they leave, the
 * lobby and the battle go on with the others.
 */
// Registers every tank. The players' browsers have the same list, and pick the same bots from it.
import '../vehicles/tankFactory.js';
import { createDedicatedWorldCollision } from '../../server/dedicatedWorldCollision.js';
import { CAMO_PATTERN_IDS } from '../vehicles/camoPolicy.js';
import { VISIBLE_TANK_IDS } from '../vehicles/specs.js';
import { MAP_IDS } from '../world/maps/index.js';
import { serializeLobby } from './lobby.js';
import { beginServerMatch } from './privateMatchHandoff.js';
import { JOIN, MAX_ROOM_PLAYERS, PrivateRoomHostSession } from './privateRoomSession.js';

/** The part of a room that the lobby and the transports use in a browser. */
function roomOf(room) {
  const listeners = new Map();
  return {
    code: room.code,
    me: null,
    find: (id) => room.players().find((player) => player.id === id),
    send: (name, data, to) => room.send(name, data, to),
    // Only a room in a player's browser can skip what is old.
    sendNewest: (name, data, to) => room.send(name, data, to),
    leave: () => room.end(),
    on(event, run) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(run);
      return () => listeners.get(event).delete(run);
    },
    emit(event, ...values) { for (const run of [...listeners.get(event) || []]) run(...values); },
  };
}

export const rules = {
  maxPlayers: MAX_ROOM_PLAYERS,
  tickMs: 1000 / 60,
  open(given) {
    const room = roomOf(given);
    let session = null;
    let match = null;

    function openLobby(host, { selection, lobby } = {}) {
      const { mapId, teamSize } = lobby || {};
      session?.detach('empty');
      match = null;
      const isMapAllowed = (id) => id === 'random' || MAP_IDS.includes(id);
      const isVehicleAllowed = (id) => VISIBLE_TANK_IDS.includes(id);
      const isCamoAllowed = (id) => CAMO_PATTERN_IDS.includes(id);
      const size = Number(teamSize);
      session = new PrivateRoomHostSession({
        room,
        host,
        hostSpecId: isVehicleAllowed(selection?.specId) ? selection.specId : null,
        hostEquipment: selection?.equipment,
        hostCamo: isCamoAllowed(selection?.camo) ? selection.camo : 'factory',
        mapId: isMapAllowed(mapId) ? mapId : 'random',
        teamSize: Number.isInteger(size) && size >= 1 && size <= 7 ? size : 2,
        isVehicleAllowed,
        isCamoAllowed,
        isMapAllowed,
        onStart: (lobbyState) => {
          match = beginServerMatch({ session, lobbyState, worldCollisionOf: createDedicatedWorldCollision });
        },
        onError: (error) => console.error('[match]', error),
      });
    }

    return {
      message(id, name, data) {
        const from = room.find(id);
        if (!from) return;
        if (name === JOIN && !session?.lobby.players.size) openLobby(from, data || {});
        room.emit(name, data, from);
      },
      leave(id) { room.emit('leave', { id }); },
      tick(seconds) {
        if (!match) return;
        if (match.host.roundPending) match.prepareRound(serializeLobby(session.lobby));
        match.host.advance(seconds * 1000);
      },
      end() { session?.detach('room_closed'); },
    };
  },
};
