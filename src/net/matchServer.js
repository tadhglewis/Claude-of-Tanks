/**
 * The game's server file, `server.js` in the build. Devs Listened runs it as the
 * host of a room, so no player is, and gives it the same room as a browser gets.
 *
 * The first player who comes leads the lobby. When they leave, the lobby and the
 * battle go on with the others.
 */
// Registers every tank. The players' browsers have the same list, and pick the same bots from it.
import '../vehicles/tankFactory.js';
import { createDedicatedWorldCollision } from '../../server/dedicatedWorldCollision.js';
import { CAMO_PATTERN_IDS } from '../vehicles/camoPolicy.js';
import { VISIBLE_TANK_IDS } from '../vehicles/specs.js';
import { MAP_IDS } from '../world/maps/index.js';
import { serializeLobby } from './lobby.js';
import { beginServerMatch } from './privateMatchHandoff.js';
import { JOIN, MAX_ROOM_PLAYERS, PrivateRoomHostSession, askToJoin } from './privateRoomSession.js';

export const maxPlayers = MAX_ROOM_PLAYERS;

const TICK_MS = 1000 / 60;

/** Gives what ends the lobby and the battle, for the selftest. The room does that by itself when it closes. */
export default function serveRoom(room) {
  let session = null;
  let match = null;

  function openLobby(host, { selection, lobby } = {}) {
    const { mapId, teamSize, isPublic } = lobby || {};
    session?.detach('empty');
    match = null;
    const isMapAllowed = (id) => id === 'random' || MAP_IDS.includes(id);
    const isVehicleAllowed = (id) => VISIBLE_TANK_IDS.includes(id);
    const isCamoAllowed = (id) => CAMO_PATTERN_IDS.includes(id);
    const size = Number(teamSize);
    if (isPublic === true) room.share({ public: true });
    session = new PrivateRoomHostSession({
      room,
      host,
      mode: room.shared.public ? 'public' : 'private',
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

  room.on(JOIN, (request, from) => {
    if (session?.lobby.players.size) return;
    openLobby(from, request || {});
    session.join(from, request);
  });
  // It was started again, and what it knew is gone. The players open a new lobby.
  if (room.returned) askToJoin(room);

  let last = performance.now();
  const timer = setInterval(() => {
    const now = performance.now();
    const elapsed = now - last;
    last = now;
    if (!match) return;
    if (match.host.roundPending) match.prepareRound(serializeLobby(session.lobby));
    match.host.advance(elapsed);
  }, TICK_MS);

  return () => { clearInterval(timer); session?.detach('room_closed'); };
}
