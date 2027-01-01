/**
 * Battle-mode picker, public battles, and the lobby of a room.
 *
 * Rooms come from Devs Listened: it connects the players, makes the invite
 * link, and lists the public battles. Canonical lobby and match state remain
 * in src/net; the menu renders that state and hands sessions to main.js.
 */
import {
  MAX_ROOM_PLAYERS, PrivateRoomClientSession, PrivateRoomHostSession, onLobbyOpened,
} from '../net/privateRoomSession.js';
import { leadsLobby, serializeLobby } from '../net/lobby.js';
import { ON_SERVER } from '../net/onServer.js';
import { normalizePlayerName } from '../net/playerNames.js';
import { ROOM_CODE_LENGTH, normalizeRoomCode } from '../net/protocol.js';
import { ensureFonts, FONT_STACK, FONT_COND } from './fonts.js';
import { iconUrl } from './icons.js';
import { uiIconSVG } from './uiIcons.js';
import { ensureStyle } from './dom.js';
import { createRandomMapMosaic } from './randomPreviews.js';

const STYLE_ID = 'cot-play-menu-style';
const PLAYER_NAME_KEY = 'cot.player.name.v1';
const ROOM_SIZE_KEY = 'cot.room.size.v1';
const PUBLIC_TEAM_SIZE = 5;
const PUBLIC_REFRESH_MS = 6000;
const ROOM_ERRORS = {
  'not-found': 'This room is over. Ask for a new invite.',
  full: 'This room is full.',
  removed: 'The host removed you from this room.',
  moved: 'You opened this room in another tab.',
  offline: 'The room can’t be reached. Check your connection and try again.',
};
const explain = (reason) => ROOM_ERRORS[reason] || 'The room closed.';
const JOINING = 'Joining…';
const online = () => globalThis.DevsListened || null;

const CSS = `
.cot-play{position:fixed;inset:0;z-index:92;display:none;align-items:center;justify-content:center;
  padding:24px;background:rgba(3,5,8,.76);backdrop-filter:blur(12px);font-family:${FONT_STACK};color:#edf3f7;}
.cot-play.show{display:flex}.cot-play *{box-sizing:border-box}.cot-play .panel{position:relative;width:min(980px,96vw);
  max-height:92vh;overflow:auto;background:linear-gradient(155deg,rgba(18,24,30,.985),rgba(7,10,14,.99));
  border:1px solid rgba(181,197,210,.3);box-shadow:0 30px 100px rgba(0,0,0,.72);padding:28px;}
.cot-play .close{position:absolute;right:14px;top:12px;width:40px;height:40px;border:0;background:none;
  color:#95a5b2;font-size:27px;cursor:pointer}.cot-play .eyebrow{font:800 10px ${FONT_COND};letter-spacing:.3em;
  text-transform:uppercase;color:#e69a36}.cot-play h2{margin:7px 0 4px;font-size:32px;letter-spacing:.02em}
.cot-play .lead{margin:0 0 22px;color:#9dadba;font-size:13px}.cot-play .modes{display:grid;
  grid-template-columns:repeat(3,1fr);gap:10px}.cot-play .mode{position:relative;min-height:156px;text-align:left;padding:18px;
  color:#eef4f8;background:rgba(20,27,34,.86);border:1px solid rgba(161,180,195,.28);cursor:pointer}
.cot-play .mode:hover,.cot-play .mode.on{border-color:#e69a36;background:rgba(230,154,54,.1)}
.cot-play.invite-entry .panel{border-color:rgba(230,154,54,.62);box-shadow:0 30px 100px rgba(0,0,0,.72),0 0 48px rgba(230,154,54,.08)}
.cot-play.invite-entry h2{color:#fff4df}.cot-play.invite-entry .lead{color:#c5d0d8}
.cot-play.lobby-active .modes{display:none}.cot-play.lobby-active .lead{margin-bottom:8px}.cot-play.lobby-active .room{margin-top:10px}
.cot-play .mode b{display:block;font-size:17px;margin:8px 0}.cot-play .mode-desc{display:block;color:#9eafbc;
  font-size:11px;line-height:1.55}.cot-play .mode i{display:block;padding-right:44px;font:800 9px ${FONT_COND};
  font-style:normal;letter-spacing:.2em;color:#e69a36;text-transform:uppercase}.cot-play .mode-icon{position:absolute;
  right:15px;top:13px;display:grid;width:36px;height:36px;place-items:center;color:#d7e1e8;background:rgba(5,9,13,.6);
  border:1px solid rgba(159,178,192,.26)}.cot-play .mode:hover .mode-icon,.cot-play .mode.on .mode-icon{color:#ffb452;
  border-color:rgba(230,154,54,.72);background:rgba(230,154,54,.09)}.cot-play .mode-icon svg{display:block}
.cot-play .room{display:none;margin-top:18px;padding-top:18px;
  border-top:1px solid rgba(160,180,195,.2)}.cot-play .room.show{display:block}.cot-play .setup{display:grid;gap:12px}
.cot-play .room.connected .setup{display:none}.cot-play .identity{display:flex;align-items:end;gap:14px}
.cot-play .identity label{width:min(300px,100%)}.cot-play .identity-note{padding-bottom:9px;color:#758794;font-size:10px}
.cot-play .room-actions{display:grid;grid-template-columns:1fr 1fr;gap:12px}.cot-play .room-action{display:grid;gap:14px;
  min-height:142px;padding:16px;border:1px solid rgba(161,180,195,.24);background:rgba(12,17,22,.76)}
.cot-play .room-action:hover{border-color:rgba(230,154,54,.48)}.cot-play .room-action-head{display:grid;gap:4px}
.cot-play .room-action-head i{color:#e69a36;font:800 9px ${FONT_COND};font-style:normal;letter-spacing:.18em;text-transform:uppercase}
.cot-play .room-action-head b{font-size:17px}.cot-play .room-action-head span{color:#8799a6;font-size:10px;line-height:1.45}
.cot-play .room-action-fields{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:8px;align-items:end}
.cot-play .field{display:grid;gap:5px}.cot-play .field-label{font:800 9px ${FONT_COND};letter-spacing:.16em;
  text-transform:uppercase;color:#8fa1ae}.cot-play .menu-select{position:relative;min-width:0}.cot-play .menu-select-trigger{
  position:relative;display:flex;align-items:center;gap:9px;width:100%;height:42px;padding:0 38px 0 12px;text-align:left;
  color:#edf3f7;background:linear-gradient(180deg,#11171d,#080c11);border:1px solid rgba(161,180,195,.36);
  font:700 12px ${FONT_STACK};cursor:pointer;transition:border-color .14s ease,background .14s ease,box-shadow .14s ease}
.cot-play .menu-select-trigger:hover{border-color:rgba(230,154,54,.72);background:linear-gradient(180deg,#161c22,#0b1015)}
.cot-play .menu-select.open .menu-select-trigger{border-color:#e69a36;box-shadow:0 0 0 2px rgba(230,154,54,.1)}
.cot-play .menu-select-trigger::after{content:"";
  position:absolute;right:13px;top:50%;width:7px;height:7px;border-right:2px solid #cbd6dd;border-bottom:2px solid #cbd6dd;
  transform:translateY(-68%) rotate(45deg);transition:transform .14s ease}.cot-play .menu-select.open .menu-select-trigger::after{
  transform:translateY(-30%) rotate(225deg)}.cot-play .menu-select-list{position:fixed;z-index:112;display:none;gap:3px;
  padding:6px;overflow:auto;overscroll-behavior:contain;scrollbar-width:none;background:linear-gradient(155deg,#1b2229,#090d12 82%);
  border:1px solid rgba(230,154,54,.62);box-shadow:0 24px 60px rgba(0,0,0,.72),inset 0 1px rgba(255,255,255,.04)}
.cot-play .menu-select-list::-webkit-scrollbar{display:none}.cot-play .menu-select.open .menu-select-list{display:grid}
.cot-play .menu-select-option{position:relative;display:flex;align-items:center;gap:10px;min-height:40px;padding:0 34px 0 11px;
  overflow:hidden;text-align:left;color:#c8d3db;background:rgba(255,255,255,.015);border:1px solid transparent;
  font:700 12px ${FONT_STACK};cursor:pointer;transition:border-color .12s ease,background .12s ease,color .12s ease}
.cot-play .menu-select-option::after{content:"";position:absolute;right:13px;top:50%;width:9px;height:5px;border-left:2px solid transparent;
  border-bottom:2px solid transparent;transform:translateY(-65%) rotate(-45deg)}.cot-play .menu-select-option:hover,
.cot-play .menu-select-option.on{color:#fff2df;background:linear-gradient(90deg,rgba(230,154,54,.16),rgba(230,154,54,.05));
  border-color:rgba(230,154,54,.34)}.cot-play .menu-select-option.on::after{border-color:#ffb452}
.cot-play .menu-select-option-copy,.cot-play .menu-select-trigger-copy{display:grid;min-width:0;gap:2px}
.cot-play .menu-select-option-copy b,.cot-play .menu-select-trigger-copy>span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cot-play .menu-select-option-copy small,.cot-play .menu-select-trigger-copy small{color:#7f929f;font:800 7px ${FONT_COND};
  letter-spacing:.13em;text-transform:uppercase}.cot-play .menu-select-option.on small{color:#d7a767}
.cot-play .menu-select-mark{width:8px;height:22px;flex:0 0 8px;background:#748593;box-shadow:inset 0 0 0 1px rgba(255,255,255,.12)}
.cot-play .menu-select-mark.alpha{background:#5da8e8}.cot-play .menu-select-mark.bravo{background:#e16b5e}
.cot-play .menu-select-mark.spectator{background:#89949c}
.cot-play .menu-select--map .menu-select-trigger{height:50px;padding-left:8px}.cot-play .menu-select-thumb{position:relative;display:block;
  width:60px;height:34px;flex:0 0 60px;overflow:hidden;background-color:#28313a;background-position:center;background-size:cover;
  border:1px solid rgba(181,197,210,.3);box-shadow:inset 0 0 0 1px rgba(0,0,0,.28)}
.cot-play .menu-select-thumb::after{content:"";position:absolute;inset:0;background:linear-gradient(120deg,rgba(255,255,255,.08),transparent 44%,rgba(0,0,0,.28))}
.cot-play .menu-select-thumb.is-random{background:conic-gradient(from 36deg at 52% 48%,#526473,#9a7a45,#3b5849,#8c9a9f,#526473)}
.cot-play .menu-select--map .menu-select-list{grid-template-columns:repeat(2,minmax(0,1fr));gap:5px;padding:8px}
.cot-play .menu-select--map .menu-select-option{min-height:58px;padding-left:7px}.cot-play .menu-select--map .menu-select-option .menu-select-thumb{
  width:76px;height:44px;flex-basis:76px}.cot-play .menu-select.disabled .menu-select-trigger{cursor:not-allowed;opacity:.62;
  border-color:rgba(161,180,195,.22);background:#090d12}.cot-play .menu-select.disabled .menu-select-trigger::after{opacity:.45}
.cot-play .menu-select-trigger:focus-visible,.cot-play .menu-select-option:focus-visible,.cot-play .mode:focus-visible,
.cot-play .close:focus-visible,.cot-play button.action:focus-visible{outline:2px solid #ffb452;outline-offset:2px}
.cot-play .code-input{font:900 17px ${FONT_COND}!important;letter-spacing:.16em;text-transform:uppercase}
.cot-play label{display:grid;gap:5px;
  font:800 9px ${FONT_COND};letter-spacing:.16em;text-transform:uppercase;color:#8fa1ae}
.cot-play input,.cot-play select{height:40px;padding:0 11px;color:#edf3f7;background:#090d12;
  border:1px solid rgba(161,180,195,.3);font:700 12px ${FONT_STACK};outline:none}.cot-play input:focus,
.cot-play select:focus{border-color:#e69a36}.cot-play button.action{height:40px;padding:0 16px;border:1px solid #d98c2d;
  background:linear-gradient(#efa944,#ca6d13);color:#190d02;font:800 10px ${FONT_COND};letter-spacing:.15em;
  text-transform:uppercase;cursor:pointer}.cot-play button.action.alt{color:#e9f0f5;border-color:rgba(160,180,195,.4);
  background:rgba(20,27,34,.9)}.cot-play button:disabled{opacity:.42;cursor:not-allowed}.cot-play .status{min-height:18px;
  margin-top:10px;color:#aab9c5;font-size:11px}.cot-play .status.err{color:#f28a7d}.cot-play .lobby{display:none;margin-top:16px}
.cot-play .lobby.show{display:block}.cot-play .roomhead{display:flex;align-items:center;justify-content:space-between;
  gap:12px;padding:13px 15px;background:rgba(230,154,54,.08);border:1px solid rgba(230,154,54,.3)}
.cot-play .code{font:900 25px ${FONT_COND};letter-spacing:.18em;color:#ffd08b}.cot-play .roommeta{color:#91a4b2;
  font-size:10px}.cot-play .players{margin-top:8px;display:grid;gap:6px}.cot-play .player{display:grid;
  grid-template-columns:42px minmax(120px,1fr) minmax(190px,1.35fr) minmax(90px,.55fr) 82px;align-items:center;
  gap:12px;min-height:58px;padding:7px 12px;background:rgba(13,18,24,.88);border:1px solid rgba(142,160,174,.12);
  border-left:3px solid #657789;font-size:11px;transition:border-color .2s ease,background .2s ease,box-shadow .2s ease}
.cot-play .player.alpha{border-left-color:#5da8e8}.cot-play .player.bravo{border-left-color:#e16b5e}
.cot-play .player.self.awaiting-ready{border-color:rgba(230,154,54,.35);border-left-color:#e69a36;
  background:linear-gradient(90deg,rgba(230,154,54,.09),rgba(13,18,24,.88) 32%)}
.cot-play .player .host{color:#e69a36;font:800 8px ${FONT_COND};letter-spacing:.12em}.cot-play .player .name{
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px}.cot-play .player .vehicle{display:flex;
  align-items:center;gap:10px;min-width:0;color:#dbe5eb}.cot-play .vehicle-icon{width:58px;height:42px;flex:0 0 58px;
  object-fit:contain;filter:drop-shadow(0 3px 5px rgba(0,0,0,.6));transform:scale(1.06)}.cot-play .vehicle-icon.missing{display:none}
.cot-play .vehicle-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cot-play .vehicle-copy{display:grid;min-width:0;gap:3px}.cot-play .vehicle-camo{color:#8fa1ae;font:800 8px ${FONT_COND};
  letter-spacing:.13em;text-transform:uppercase;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cot-play .battlefield-card{position:relative;display:grid;grid-template-columns:minmax(220px,.85fr) minmax(280px,1.15fr);
  min-height:108px;margin-top:10px;border:1px solid rgba(161,180,195,.24);
  background:linear-gradient(110deg,rgba(12,18,23,.98),rgba(21,27,33,.88))}
.cot-play .battlefield-art{position:relative;min-height:108px;background-position:center;background-size:cover;
  overflow:hidden;border-right:1px solid rgba(161,180,195,.2)}.cot-play .battlefield-art::after{content:"";position:absolute;inset:0;z-index:1;
  background:linear-gradient(90deg,rgba(5,8,11,.08),rgba(8,12,16,.78)),linear-gradient(0deg,rgba(5,8,11,.6),transparent 65%)}
.cot-play .battlefield-art .random-map-mosaic{position:absolute;inset:0;display:none;grid-template-columns:repeat(4,1fr);
  gap:2px;background:#070a0d;transform:scale(1.015)}
.cot-play .battlefield-art.is-random .random-map-mosaic{display:grid}
.cot-play .battlefield-art .random-map-tile{display:block;min-width:0;background-position:center;background-size:cover;
  filter:saturate(.9) contrast(1.08);transform:skewX(-4deg) scale(1.08)}
.cot-play .battlefield-art .random-map-tile:nth-child(even){transform:skewX(-4deg) scale(1.08) translateY(3px)}
.cot-play .battlefield-art .random-map-count{position:absolute;z-index:2;right:13px;top:11px;display:grid;
  min-width:54px;padding:6px 8px 5px;text-align:center;border:1px solid rgba(255,199,104,.52);
  background:rgba(7,11,15,.76);box-shadow:0 6px 18px rgba(0,0,0,.46)}
.cot-play .battlefield-art .random-map-count b{color:#ffd18a;font:900 16px ${FONT_COND};line-height:1}
.cot-play .battlefield-art .random-map-count span{margin-top:2px;color:#a9b6bf;font:800 6px ${FONT_COND};
  letter-spacing:.15em;text-transform:uppercase}
.cot-play .battlefield-art > span{position:absolute;z-index:3;left:13px;bottom:11px;color:#ffd08b;
  font:900 8px ${FONT_COND};letter-spacing:.2em;text-transform:uppercase}
.cot-play .battlefield-copy{display:grid;grid-template-columns:minmax(0,1fr) minmax(170px,.85fr);align-items:center;
  gap:18px;padding:15px 16px}.cot-play .battlefield-id{min-width:0}.cot-play .battlefield-id i{display:block;
  color:#e69a36;font:900 8px ${FONT_COND};font-style:normal;letter-spacing:.2em;text-transform:uppercase}
.cot-play .battlefield-id b{display:block;margin-top:7px;color:#f1f5f8;font-size:18px;white-space:nowrap;
  overflow:hidden;text-overflow:ellipsis}.cot-play .battlefield-id span{display:block;margin-top:5px;color:#8597a5;
  font-size:9px;line-height:1.4}.cot-play .battlefield-card.guest .battlefield-id i{color:#8293a0}
.cot-play .battlefield-picker{min-width:0}.cot-play .battlefield-card.guest .menu-select-trigger{border-color:rgba(161,180,195,.24)}
.cot-play .player .team{font:800 10px ${FONT_COND};
  letter-spacing:.08em;text-transform:uppercase;color:#aebfca}.cot-play .player.alpha .team{color:#82c3f4}
.cot-play .player.bravo .team{color:#f18c82}.cot-play .player .ready{color:#78d78a;text-align:right;font:800 9px ${FONT_COND};
  letter-spacing:.1em}.cot-play .player .wait{color:#e4aa58;text-align:right;font:800 9px ${FONT_COND};letter-spacing:.1em}
.cot-play .controls{display:flex;align-items:end;gap:8px;margin-top:12px}.cot-play .control-options,.cot-play .control-actions{
  display:flex;flex-wrap:wrap;align-items:end;gap:8px}.cot-play .control-actions{margin-left:auto;justify-content:flex-end}
.cot-play .control-options .field{width:140px}.cot-play .control-actions .action{min-width:128px}
.cot-play .leave-room{border-color:rgba(230,113,94,.4)!important;color:#efaaa0!important}
@keyframes cot-ready-attention{0%,100%{box-shadow:0 0 0 0 rgba(230,154,54,0),0 0 0 rgba(230,154,54,0)}
  48%{box-shadow:0 0 0 4px rgba(230,154,54,.16),0 0 24px rgba(230,154,54,.48);transform:translateY(-1px)}}
@keyframes cot-start-attention{0%,100%{box-shadow:0 0 0 0 rgba(255,185,80,0),0 0 0 rgba(255,185,80,0)}
  48%{box-shadow:0 0 0 5px rgba(255,185,80,.2),0 0 30px rgba(255,155,37,.62);transform:translateY(-1px)}}
.cot-play button.action.needs-ready{color:#fff0d8;border-color:#e69a36;background:rgba(88,52,17,.78);
  animation:cot-ready-attention 1.7s ease-in-out infinite}.cot-play button.action.is-ready{color:#a6edb2;
  border-color:rgba(120,215,138,.62);background:rgba(25,67,38,.6)}.cot-play button.action.can-start{
  animation:cot-start-attention 1.35s ease-in-out infinite}
.cot-play .note{margin-top:10px;color:#758794;font-size:10px;line-height:1.5}
.cot-play .public-battles{display:none;gap:12px}.cot-play.public-mode .public-battles{display:grid}
.cot-play.public-mode .room-actions{display:none}.cot-play .public-head{display:flex;align-items:center;gap:14px;
  padding:16px;border:1px solid rgba(161,180,195,.24);background:rgba(12,17,22,.76)}.cot-play .public-head div{display:grid;gap:4px;flex:1}
.cot-play .public-head b{font-size:17px}.cot-play .public-head span{color:#8799a6;font-size:11px;line-height:1.45}
.cot-play .battle-list{display:grid;gap:6px}.cot-play .battle-row{display:flex;align-items:center;gap:12px;min-height:58px;
  padding:7px 12px 7px 8px;background:rgba(13,18,24,.88);border:1px solid rgba(142,160,174,.18)}
.cot-play .battle-row .copy{display:grid;gap:3px;flex:1;min-width:0}.cot-play .battle-row b{font-size:13px;overflow:hidden;
  text-overflow:ellipsis;white-space:nowrap}.cot-play .battle-row small{color:#8fa1ae;font-size:11px}
.cot-play .battle-empty{padding:14px 4px;color:#8799a6;font-size:12px}
.cot-play .kick{margin-left:8px;width:26px;height:26px;border:1px solid rgba(230,113,94,.4);background:none;color:#efaaa0;cursor:pointer}
@media(max-width:780px){.cot-play{padding:8px}.cot-play .panel{padding:20px 14px}.cot-play .modes{grid-template-columns:1fr}
  .cot-play .mode{min-height:0}.cot-play .public-head{align-items:stretch;flex-direction:column}.cot-play .room-actions{grid-template-columns:1fr}.cot-play .identity{display:grid;gap:7px}
  .cot-play .identity-note{padding:0}.cot-play .room-action{min-height:124px}
  .cot-play .player{grid-template-columns:32px minmax(0,1fr) 72px;grid-template-rows:auto auto;min-height:80px;
    padding:7px 9px;column-gap:8px;row-gap:3px}.cot-play .player .host{grid-column:1;grid-row:1}.cot-play .player .name{
    grid-column:2;grid-row:1}.cot-play .player .ready,.cot-play .player .wait{grid-column:3;grid-row:1}.cot-play .player .vehicle{
    grid-column:1/3;grid-row:2;display:flex}.cot-play .player .team{grid-column:3;grid-row:2;display:block;text-align:right;font-size:8px}
  .cot-play .vehicle-icon{width:46px;height:32px;flex-basis:46px}.cot-play .vehicle-name{font-size:10px}.cot-play .controls{
    align-items:stretch;flex-direction:column}.cot-play .control-options,
  .cot-play .control-actions{width:100%}.cot-play .control-actions{margin-left:0}.cot-play .control-options .field{flex:1 1 130px;width:auto}
  .cot-play .battlefield-card{grid-template-columns:1fr}.cot-play .battlefield-art{min-height:82px;border-right:0;
    border-bottom:1px solid rgba(161,180,195,.2)}.cot-play .battlefield-copy{grid-template-columns:1fr;padding:12px;gap:10px}
  .cot-play .control-actions .action{flex:1 1 128px}.cot-play .menu-select--map .menu-select-list{grid-template-columns:1fr}}
@media(prefers-reduced-motion:reduce){.cot-play button.action.needs-ready,.cot-play button.action.can-start{animation:none;
  box-shadow:0 0 0 3px rgba(230,154,54,.16),0 0 18px rgba(230,154,54,.34)}.cot-play .menu-select-trigger,
  .cot-play .menu-select-trigger::after,.cot-play .menu-select-option{transition:none}}
`;

function stored(key, fallback) {
  try { return localStorage.getItem(key) || fallback; } catch (_) { return fallback; }
}

function remember(key, value) {
  try { localStorage.setItem(key, value); } catch (_) { /* session-only */ }
}

function lobbyTeamLabel(team) {
  if (team === 'alpha') return 'Team Alpha';
  if (team === 'bravo') return 'Team Bravo';
  return 'Spectator';
}

function bindMenuSelect(control, { beforeOpen = null } = {}) {
  const trigger = control.querySelector('[data-select-trigger]');
  const list = control.querySelector('[role="listbox"]');
  const valueLabel = trigger.querySelector('[data-select-value]');
  const metaLabel = trigger.querySelector('[data-select-meta]');
  const triggerThumb = trigger.querySelector('[data-select-thumb]');
  const options = [...control.querySelectorAll('[role="option"]')];
  let disabled = false;

  function selectedIndex() {
    const index = options.findIndex((option) => option.dataset.value === control.dataset.value);
    return index < 0 ? 0 : index;
  }

  function setValue(nextValue, emit = false) {
    const option = options.find((item) => item.dataset.value === String(nextValue));
    if (!option) return;
    control.dataset.value = option.dataset.value;
    valueLabel.textContent = option.dataset.label || option.textContent.trim();
    if (metaLabel) metaLabel.textContent = option.dataset.meta || '';
    if (triggerThumb) {
      const thumb = option.dataset.thumb || '';
      triggerThumb.style.backgroundImage = thumb ? `url("${thumb.replace(/"/g, '%22')}")` : '';
      triggerThumb.classList.toggle('is-random', !thumb);
    }
    for (const item of options) {
      const selected = item === option;
      item.classList.toggle('on', selected);
      item.setAttribute('aria-selected', String(selected));
    }
    if (emit) control.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function close(restoreFocus = false) {
    if (!control.classList.contains('open')) return;
    control.classList.remove('open');
    trigger.setAttribute('aria-expanded', 'false');
    if (restoreFocus) trigger.focus();
  }

  function positionList() {
    const rect = trigger.getBoundingClientRect();
    const margin = 10;
    const viewportWidth = document.documentElement.clientWidth;
    const viewportHeight = document.documentElement.clientHeight;
    const wide = control.classList.contains('menu-select--map');
    const width = wide
      ? Math.min(540, viewportWidth - margin * 2)
      : Math.min(Math.max(rect.width, 180), viewportWidth - margin * 2);
    const left = wide
      ? Math.max(margin, Math.min(rect.right - width, viewportWidth - width - margin))
      : Math.max(margin, Math.min(rect.left, viewportWidth - width - margin));
    list.style.width = `${Math.round(width)}px`;
    list.style.maxHeight = 'none';
    const naturalHeight = list.scrollHeight;
    const below = viewportHeight - rect.bottom - margin - 6;
    const above = rect.top - margin - 6;
    const openBelow = below >= Math.min(naturalHeight, 260) || below >= above;
    const availableHeight = Math.max(104, openBelow ? below : above);
    const maxHeight = Math.min(naturalHeight, availableHeight, wide ? 420 : 300);
    const top = openBelow ? rect.bottom + 6 : rect.top - maxHeight - 6;
    list.style.left = `${Math.round(left)}px`;
    list.style.top = `${Math.round(Math.max(margin, top))}px`;
    list.style.maxHeight = `${Math.round(maxHeight)}px`;
    control.classList.toggle('drop-up', !openBelow);
  }

  function open(index = selectedIndex()) {
    if (disabled) return;
    if (beforeOpen) beforeOpen(control);
    control.classList.add('open');
    trigger.setAttribute('aria-expanded', 'true');
    positionList();
    const option = options[Math.max(0, Math.min(options.length - 1, index))];
    option?.focus({ preventScroll: true });
    option?.scrollIntoView({ block: 'nearest' });
  }

  Object.defineProperty(control, 'value', {
    configurable: true,
    get: () => control.dataset.value,
    set: (nextValue) => setValue(nextValue),
  });
  Object.defineProperty(control, 'disabled', {
    configurable: true,
    get: () => disabled,
    set: (nextDisabled) => {
      disabled = !!nextDisabled;
      control.classList.toggle('disabled', disabled);
      control.setAttribute('aria-disabled', String(disabled));
      trigger.disabled = disabled;
      if (disabled) close();
    },
  });
  setValue(control.dataset.value);

  trigger.addEventListener('click', () => {
    if (control.classList.contains('open')) close();
    else open();
  });
  trigger.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      open();
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      open(event.key === 'Home' ? 0 : options.length - 1);
    }
  });
  options.forEach((option, index) => {
    option.tabIndex = -1;
    option.addEventListener('click', () => {
      setValue(option.dataset.value, true);
      close(true);
    });
    option.addEventListener('keydown', (event) => {
      let nextIndex = index;
      if (event.key === 'ArrowDown') nextIndex = (index + 1) % options.length;
      else if (event.key === 'ArrowUp') nextIndex = (index - 1 + options.length) % options.length;
      else if (event.key === 'Home') nextIndex = 0;
      else if (event.key === 'End') nextIndex = options.length - 1;
      else if (event.key === 'Escape') {
        event.preventDefault();
        close(true);
        return;
      } else if (event.key === 'Tab') {
        close();
        return;
      } else return;
      event.preventDefault();
      options[nextIndex].focus();
    });
  });

  return { close, positionList };
}

export function createPlayMenu({
  maps = [],
  getSelection,
  onSolo,
  onNetworkStart,
  onRoomMoved,
  onLobbyChange,
  isVehicleAllowed = () => true,
  isCamoAllowed = () => true,
  getCamoName = (camo) => camo || 'Factory',
  getVehicleName = (specId) => specId,
} = {}) {
  ensureFonts();
  ensureStyle(STYLE_ID, CSS);
  const root = document.createElement('div');
  root.className = 'cot-play';
  root.innerHTML = `<div class="panel"><button class="close" type="button" aria-label="Close">×</button>
    <div class="eyebrow">Choose operation</div><h2>Play Claude of Tanks</h2>
    <p class="lead">Alone, with friends, or with whoever is around.</p>
    <div class="modes">
      <button class="mode" data-mode="solo" type="button"><span class="mode-icon">${uiIconSVG('battleBots', 24)}</span><i>Immediate</i><b>Solo vs bots</b><span class="mode-desc">Run the same authoritative combat locally against a full bot roster.</span></button>
      <button class="mode" data-mode="private" type="button"><span class="mode-icon">${uiIconSVG('battlePrivate', 24)}</span><i>Friends</i><b>Play with friends</b><span class="mode-desc">Up to four of you, on one side or against each other. Bots take the other places.</span></button>
      <button class="mode" data-mode="public" type="button"><span class="mode-icon">${uiIconSVG('battleLan', 24)}</span><i>Anyone</i><b>Public battle</b><span class="mode-desc">Join a battle that is on, or start one that others can join.</span></button>
    </div>
    <section class="room"><div class="setup">
      <div class="identity"><label>Name<input data-field="name" maxlength="24" autocomplete="nickname"></label>
        <span class="identity-note">What the others see.</span></div>
      <div class="room-actions">
        <div class="room-action"><div class="room-action-head"><i>Host</i><b>Create a room</b>
          <span>Then invite your friends.</span></div>
          <div class="room-action-fields"><div class="field"><span class="field-label" id="cot-create-size-label">Battle format</span>
            <div class="menu-select" data-field="create-size" data-value="2">
              <button class="menu-select-trigger" data-select-trigger type="button" aria-haspopup="listbox" aria-expanded="false"
                aria-controls="cot-create-size-list" aria-labelledby="cot-create-size-label cot-create-size-value">
                <span id="cot-create-size-value" data-select-value>2 vs 2</span></button>
              <div class="menu-select-list" id="cot-create-size-list" role="listbox" aria-labelledby="cot-create-size-label">
                <button class="menu-select-option" type="button" role="option" data-value="1" data-label="1 vs 1" aria-selected="false">1 vs 1</button>
                <button class="menu-select-option" type="button" role="option" data-value="2" data-label="2 vs 2" aria-selected="true">2 vs 2</button>
                <button class="menu-select-option" type="button" role="option" data-value="3" data-label="3 vs 3" aria-selected="false">3 vs 3</button>
                <button class="menu-select-option" type="button" role="option" data-value="5" data-label="5 vs 5" aria-selected="false">5 vs 5</button>
                <button class="menu-select-option" type="button" role="option" data-value="7" data-label="7 vs 7" aria-selected="false">7 vs 7</button>
              </div>
            </div></div>
            <button class="action" data-action="create" type="button">Create room</button></div></div>
        <div class="room-action"><div class="room-action-head"><i>Join</i><b>Enter a room code</b>
          <span>Your friend sees it next to Invite friends.</span></div>
          <div class="room-action-fields"><label>Room code<input class="code-input" data-field="code" maxlength="5"
            autocomplete="off" spellcheck="false" placeholder="ABCDE"></label>
            <button class="action alt" data-action="join" type="button">Join room</button></div></div>
      </div>
      <div class="public-battles"><div class="public-head"><div><b>Play now</b>
          <span>You take a bot’s tank in a battle that is on. If there is none, you start one.</span></div>
          <button class="action" data-action="play-now" type="button">Play now</button></div>
        <div class="battle-list"></div></div>
    </div><div class="status" aria-live="polite"></div><div class="lobby">
      <div class="roomhead"><div><div class="roommeta">ROOM CODE</div><div class="code"></div></div>
        <button class="action alt" data-action="copy" type="button">Invite friends</button></div>
      <div class="battlefield-card"><div class="battlefield-art"><span>Battlefield briefing</span></div>
        <div class="battlefield-copy"><div class="battlefield-id"><i data-map-role>Host selectable</i><b data-map-name>Random battlefield</b>
          <span>Changing the operation resets readiness so every commander sees the final choice.</span></div>
          <div class="field battlefield-picker"><span class="field-label" id="cot-room-map-label">Battlefield</span>
            <div class="menu-select menu-select--map" data-control="map" data-value="random">
              <button class="menu-select-trigger" data-select-trigger type="button" aria-haspopup="listbox" aria-expanded="false"
                aria-controls="cot-room-map-list" aria-labelledby="cot-room-map-label cot-room-map-value">
                <span class="menu-select-thumb is-random" data-select-thumb aria-hidden="true"></span>
                <span class="menu-select-trigger-copy"><span id="cot-room-map-value" data-select-value>Random</span>
                  <small data-select-meta>Any battlefield</small></span></button>
              <div class="menu-select-list" id="cot-room-map-list" role="listbox" aria-labelledby="cot-room-map-label"></div>
            </div></div></div></div>
      <div class="players"></div><div class="controls">
        <div class="control-options"><div class="field"><span class="field-label" id="cot-room-team-label">Deployment</span>
          <div class="menu-select" data-control="team" data-value="alpha">
            <button class="menu-select-trigger" data-select-trigger type="button" aria-haspopup="listbox" aria-expanded="false"
              aria-controls="cot-room-team-list" aria-labelledby="cot-room-team-label cot-room-team-value">
              <span id="cot-room-team-value" data-select-value>Team Alpha</span></button>
            <div class="menu-select-list" id="cot-room-team-list" role="listbox" aria-labelledby="cot-room-team-label">
              <button class="menu-select-option" type="button" role="option" data-value="alpha" data-label="Team Alpha" aria-selected="true"><span class="menu-select-mark alpha" aria-hidden="true"></span>Team Alpha</button>
              <button class="menu-select-option" type="button" role="option" data-value="bravo" data-label="Team Bravo" aria-selected="false"><span class="menu-select-mark bravo" aria-hidden="true"></span>Team Bravo</button>
              <button class="menu-select-option" type="button" role="option" data-value="spectator" data-label="Spectator" aria-selected="false"><span class="menu-select-mark spectator" aria-hidden="true"></span>Spectator</button>
            </div></div></div>
          <div class="field"><span class="field-label" id="cot-room-size-label">Battle format</span>
            <div class="menu-select" data-control="size" data-value="1">
              <button class="menu-select-trigger" data-select-trigger type="button" aria-haspopup="listbox" aria-expanded="false"
                aria-controls="cot-room-size-list" aria-labelledby="cot-room-size-label cot-room-size-value">
                <span id="cot-room-size-value" data-select-value>1 vs 1</span></button>
              <div class="menu-select-list" id="cot-room-size-list" role="listbox" aria-labelledby="cot-room-size-label">
                <button class="menu-select-option" type="button" role="option" data-value="1" data-label="1 vs 1" aria-selected="true">1 vs 1</button>
                <button class="menu-select-option" type="button" role="option" data-value="2" data-label="2 vs 2" aria-selected="false">2 vs 2</button>
                <button class="menu-select-option" type="button" role="option" data-value="3" data-label="3 vs 3" aria-selected="false">3 vs 3</button>
                <button class="menu-select-option" type="button" role="option" data-value="5" data-label="5 vs 5" aria-selected="false">5 vs 5</button>
                <button class="menu-select-option" type="button" role="option" data-value="7" data-label="7 vs 7" aria-selected="false">7 vs 7</button>
              </div></div></div></div>
        <div class="control-actions"><button class="action alt leave-room" data-action="leave" type="button">Leave room</button>
          <button class="action alt" data-action="ready" type="button">I'm ready</button>
          <button class="action" data-action="start" type="button">Start match</button></div>
      </div><div class="note"></div>
    </div></section>
    </div>`;
  document.body.appendChild(root);

  const panel = root.querySelector('.panel');
  const closeBtn = root.querySelector('.close');
  const room = root.querySelector('.room');
  const lobbyEl = root.querySelector('.lobby');
  const status = root.querySelector('.status');
  const nameInput = root.querySelector('[data-field="name"]');
  const codeInput = root.querySelector('[data-field="code"]');
  const createSizeSelect = root.querySelector('[data-field="create-size"]');
  const teamSelect = root.querySelector('[data-control="team"]');
  const sizeSelect = root.querySelector('[data-control="size"]');
  const mapSelect = root.querySelector('[data-control="map"]');
  const mapList = mapSelect.querySelector('[role="listbox"]');
  const mapById = new Map();
  const battlefieldCount = maps.filter((map) => map.id !== 'random').length;
  for (const map of maps) {
    mapById.set(map.id, map);
    const option = document.createElement('button');
    option.className = 'menu-select-option';
    option.type = 'button';
    option.setAttribute('role', 'option');
    option.setAttribute('aria-selected', 'false');
    option.dataset.value = map.id;
    option.dataset.label = map.name;
    option.dataset.meta = map.id === 'random' ? `${battlefieldCount} battlefields` : 'Battlefield';
    option.dataset.thumb = map.thumb || '';
    const thumb = document.createElement('span');
    thumb.className = `menu-select-thumb${map.thumb ? '' : ' is-random'}`;
    thumb.setAttribute('aria-hidden', 'true');
    if (map.thumb) thumb.style.backgroundImage = `url("${map.thumb.replace(/"/g, '%22')}")`;
    const copy = document.createElement('span');
    copy.className = 'menu-select-option-copy';
    const name = document.createElement('b');
    name.textContent = map.name;
    const detail = document.createElement('small');
    detail.textContent = option.dataset.meta;
    copy.append(name, detail);
    option.append(thumb, copy);
    mapList.appendChild(option);
  }
  const menuBindings = [];
  function closeMenuSelects(except = null) {
    for (const binding of menuBindings) {
      if (binding.control !== except) binding.controller.close();
    }
  }
  function bindRoomMenu(control) {
    const binding = { control, controller: null };
    binding.controller = bindMenuSelect(control, { beforeOpen: closeMenuSelects });
    menuBindings.push(binding);
    return binding.controller;
  }
  bindRoomMenu(createSizeSelect);
  bindRoomMenu(teamSelect);
  bindRoomMenu(sizeSelect);
  bindRoomMenu(mapSelect);
  const battlefieldCard = root.querySelector('.battlefield-card');
  const battlefieldArt = root.querySelector('.battlefield-art');
  battlefieldArt.appendChild(createRandomMapMosaic(maps, { showCount: true }));
  const battlefieldName = root.querySelector('[data-map-name]');
  const battlefieldRole = root.querySelector('[data-map-role]');
  const playersEl = root.querySelector('.players');
  const codeEl = root.querySelector('.code');
  const readyBtn = root.querySelector('[data-action="ready"]');
  const startBtn = root.querySelector('[data-action="start"]');
  const leaveBtn = root.querySelector('[data-action="leave"]');
  const createBtn = root.querySelector('[data-action="create"]');
  const joinBtn = root.querySelector('[data-action="join"]');
  const note = root.querySelector('.note');
  const playNowBtn = root.querySelector('[data-action="play-now"]');
  const battleList = root.querySelector('.battle-list');
  const identity = root.querySelector('.identity');
  nameInput.value = normalizePlayerName(stored(PLAYER_NAME_KEY, ''));
  const storedRoomSize = Number(stored(ROOM_SIZE_KEY, '2'));
  createSizeSelect.value = ['1', '2', '3', '5', '7'].includes(String(storedRoomSize))
    ? String(storedRoomSize) : '2';
  let mode = null;
  let session = null;
  let state = null;
  let role = null;
  let unsubscribeState = null;
  let handedOff = false;
  let activeRoom = null;
  let connecting = false;
  let devsRoom = null;
  let stops = [];
  let refreshTimer = null;

  function setStatus(message, error = false) {
    status.textContent = message || '';
    status.classList.toggle('err', !!error);
  }

  function notifyLobbyChange(next = state) {
    if (typeof onLobbyChange !== 'function' || activeRoom) return;
    try {
      onLobbyChange(next ? {
        state: next,
        playerId: ownId(),
        role: role || 'client',
      } : null);
    } catch (error) {
      console.error('[play-menu] lobby presentation failed', error);
    }
  }

  function setClosePurpose(inRoom) {
    const label = inRoom ? 'Back to garage — stay in room' : 'Close';
    closeBtn.setAttribute('aria-label', label);
    closeBtn.title = label;
  }

  function ownId() {
    return activeRoom?.playerId || (session && session.roomInfo && session.roomInfo.peerId);
  }

  function command(command) {
    try {
      const result = activeRoom
        ? activeRoom.command(command)
        : role === 'host' ? session.command(command) : session.submit(command);
      Promise.resolve(result).catch((error) => setStatus(error.message, true));
    } catch (error) { setStatus(error.message, true); }
  }

  function setConnecting(next) {
    connecting = next;
    const unavailable = !online();
    createBtn.disabled = next || unavailable;
    playNowBtn.disabled = next || unavailable;
    joinBtn.disabled = next || unavailable || codeInput.value.length !== ROOM_CODE_LENGTH;
    for (const button of battleList.querySelectorAll('button')) button.disabled = next;
  }

  /** Forget the lobby that is on the screen. The room itself can go on. */
  function clearLobby() {
    if (unsubscribeState) unsubscribeState();
    unsubscribeState = null;
    session = null;
    activeRoom = null;
    state = null;
    role = null;
    handedOff = false;
    notifyLobbyChange(null);
    setClosePurpose(false);
    room.classList.remove('connected');
    lobbyEl.classList.remove('show');
    root.classList.remove('lobby-active');
  }

  function closeCurrentSession(reason = 'menu_closed') {
    for (const stop of stops.splice(0)) stop();
    const leaving = devsRoom;
    devsRoom = null;
    if (activeRoom) activeRoom.leave(reason);
    else if (session) session.close(reason);
    if (leaving && online()?.room === leaving) leaving.leave();
    clearLobby();
  }

  function beginNetworkHandoff(next, nextRole = role, entry = null) {
    if (handedOff) return false;
    handedOff = true;
    let start;
    try {
      // The callback's synchronous prefix mounts the opaque battle cover.
      // Invoke it before any more lobby DOM work and before closing the menu;
      // guest machines otherwise pay that work with the garage underneath.
      start = Promise.resolve(onNetworkStart &&
        onNetworkStart({ role: nextRole, session, lobbyState: next, entry }));
    } catch (error) {
      handedOff = false;
      setStatus(error.message, true);
      return false;
    }
    notifyLobbyChange(null);
    hide(false);
    start.catch((error) => { handedOff = false; show(); setStatus(error.message, true); });
    return true;
  }

  function renderLobby(next) {
    state = next;
    // A client learns that the host started through this state callback. Cover
    // immediately; rebuilding the now-obsolete lobby first creates a guest-
    // only window in which a constrained renderer can present the garage.
    if (next.phase === 'starting' && role === 'client' && !handedOff && !activeRoom) {
      beginNetworkHandoff(next, 'client');
      return;
    }
    setClosePurpose(true);
    notifyLobbyChange(next);
    lobbyEl.classList.add('show');
    room.classList.add('connected');
    root.classList.add('lobby-active');
    codeEl.textContent = next.roomCode;
    mapSelect.value = next.mapId;
    const selectedMap = mapById.get(next.mapId) || mapById.get('random') || maps[0];
    battlefieldName.textContent = selectedMap?.name || next.mapId || 'Random battlefield';
    const randomBattlefield = selectedMap?.id === 'random' || !selectedMap?.thumb;
    battlefieldArt.classList.toggle('is-random', randomBattlefield);
    battlefieldArt.style.backgroundImage = randomBattlefield
      ? 'none'
      : `url("${selectedMap.thumb.replace(/"/g, '%22')}")`;
    const leads = leadsLobby(next, ownId());
    battlefieldRole.textContent = leads ? 'Host selectable' : 'Selected by host';
    battlefieldCard.classList.toggle('guest', !leads);
    sizeSelect.value = String(next.teamSize || 1);
    createSizeSelect.value = sizeSelect.value;
    const me = next.players.find((player) => player.id === ownId());
    if (me) {
      teamSelect.value = me.team;
      if (nameInput.value !== me.name) {
        nameInput.value = me.name;
      }
      readyBtn.textContent = me.team === 'spectator' ? 'Watching' : me.ready ? 'Not ready' : "I'm ready";
      readyBtn.disabled = me.team === 'spectator' || next.phase !== 'waiting';
      readyBtn.classList.toggle('needs-ready', me.team !== 'spectator' && !me.ready && next.phase === 'waiting');
      readyBtn.classList.toggle('is-ready', me.team !== 'spectator' && me.ready);
      readyBtn.setAttribute('aria-pressed', String(me.team !== 'spectator' && me.ready));
      readyBtn.setAttribute('aria-label', me.ready ? 'Mark yourself not ready' : 'Mark yourself ready');
    } else {
      readyBtn.classList.remove('needs-ready', 'is-ready');
      readyBtn.removeAttribute('aria-pressed');
    }
    teamSelect.disabled = next.phase !== 'waiting' || !!me?.ready;
    mapSelect.disabled = !leads || next.phase !== 'waiting';
    sizeSelect.disabled = !leads || next.phase !== 'waiting';
    startBtn.style.display = leads ? '' : 'none';
    const activePlayers = next.players.filter((player) => player.team !== 'spectator');
    // In a public battle nobody waits for strangers who walked away.
    const everyoneReady = activePlayers.length > 0 && activePlayers.every((player) =>
      player.specId && (player.ready || (next.mode === 'public' && !player.isHost)));
    const canStart = leads && next.phase === 'waiting' && everyoneReady;
    startBtn.disabled = !canStart;
    startBtn.classList.toggle('can-start', canStart);
    playersEl.textContent = '';
    for (const player of next.players) {
      const row = document.createElement('div');
      const isMe = player.id === ownId();
      row.className = `player ${player.team}${isMe ? ' self' : ''}${
        isMe && player.team !== 'spectator' && !player.ready ? ' awaiting-ready' : ''}`;
      const host = document.createElement('span');
      host.className = 'host';
      host.textContent = player.isHost ? 'HOST' : '';
      const playerName = document.createElement('b');
      playerName.className = 'name';
      playerName.textContent = player.name;
      const vehicle = document.createElement('div');
      vehicle.className = 'vehicle';
      if (player.specId) {
        const icon = document.createElement('img');
        icon.className = 'vehicle-icon';
        icon.src = iconUrl(player.specId, 'angle');
        icon.alt = '';
        icon.loading = 'lazy';
        icon.decoding = 'async';
        icon.addEventListener('error', () => icon.classList.add('missing'), { once: true });
        const vehicleCopy = document.createElement('span');
        vehicleCopy.className = 'vehicle-copy';
        const vehicleName = document.createElement('span');
        vehicleName.className = 'vehicle-name';
        try { vehicleName.textContent = getVehicleName(player.specId) || player.specId; }
        catch (_) { vehicleName.textContent = player.specId; }
        const vehicleCamo = document.createElement('span');
        vehicleCamo.className = 'vehicle-camo';
        vehicleCamo.textContent = `${getCamoName(player.camo || 'factory')} camouflage`;
        vehicleCopy.append(vehicleName, vehicleCamo);
        vehicle.append(icon, vehicleCopy);
      } else {
        const vehicleName = document.createElement('span');
        vehicleName.className = 'vehicle-name';
        vehicleName.textContent = 'Selecting vehicle';
        vehicle.appendChild(vehicleName);
      }
      const team = document.createElement('span');
      team.className = 'team';
      team.textContent = lobbyTeamLabel(player.team);
      const ready = document.createElement('span');
      ready.className = player.ready || player.team === 'spectator' ? 'ready' : 'wait';
      ready.textContent = player.team === 'spectator' ? 'WATCHING' : player.ready ? 'READY' : 'NOT READY';
      row.append(host, playerName, vehicle, team, ready);
      if (devsRoom?.isHost && !isMe) {
        const kick = document.createElement('button');
        kick.type = 'button';
        kick.className = 'kick';
        kick.textContent = '×';
        kick.title = `Remove ${player.name}`;
        kick.setAttribute('aria-label', kick.title);
        kick.addEventListener('click', () => devsRoom?.kick(player.id));
        ready.appendChild(kick);
      }
      playersEl.appendChild(row);
    }
    const everyone = next.mode === 'public'
      ? 'Anyone can join this battle. '
      : '';
    note.textContent = `${everyone}Bots fill the empty places, up to ${next.teamSize || 1} on each side.`;
  }

  /** Open the lobby if we host the room, or go to the one of whoever does. */
  function startSession({ teamSize = null, playNow = false, isPublic = false } = {}) {
    const wasPlaying = !!activeRoom || handedOff;
    const previous = session;
    const before = state;
    if (previous) previous.detach();
    clearLobby();
    if (wasPlaying && onRoomMoved) onRoomMoved();
    const selection = getSelection();
    mode = isPublic || devsRoom.shared?.public ? 'public' : 'private';
    root.classList.toggle('public-mode', mode === 'public');
    if (devsRoom.isHost) {
      const own = session = new PrivateRoomHostSession({
        room: devsRoom,
        mode,
        hostSpecId: selection.specId,
        hostEquipment: selection.equipment,
        hostCamo: selection.camo,
        mapId: before?.mapId || selection.mapId,
        teamSize: before?.teamSize || teamSize || Number(createSizeSelect.value),
        isVehicleAllowed,
        isCamoAllowed,
        isMapAllowed: (mapId) => maps.some((map) => map.id === mapId),
        onStart: (lobbyState) => { if (session === own) beginNetworkHandoff(lobbyState, 'host'); },
        onError: (error) => setStatus(error.message, true),
      });
      role = 'host';
      unsubscribeState = own.runtime.onState(renderLobby);
      renderLobby(serializeLobby(own.lobby));
      if (before) setStatus('The host left, so you host this room now.');
      else if (playNow) {
        command({ type: 'set_ready', ready: true });
        startMatch();
      }
      return Promise.resolve();
    }
    const own = session = new PrivateRoomClientSession({
      room: devsRoom,
      mode,
      selection,
      lobby: {
        mapId: before?.mapId || selection.mapId,
        teamSize: before?.teamSize || teamSize || Number(createSizeSelect.value),
        isPublic,
      },
      onWait: () => setStatus('This battle is almost over. You play in the next one.'),
      onEnter: (entry) => { if (session === own) beginNetworkHandoff(entry.lobby, 'client', entry); },
    });
    role = 'client';
    unsubscribeState = own.onState((next) => { if (session === own) renderLobby(next); });
    return own.ready.then(() => {
      if (!playNow || session !== own) return;
      command({ type: 'set_ready', ready: true });
      startMatch();
    }, (error) => {
      // Someone else can have become the host meanwhile. Then there is a newer session.
      if (session === own) throw error;
    });
  }

  /** Play in this room. The site opens one too, when someone invites a friend there. */
  function useRoom(next, options = {}) {
    if (devsRoom && devsRoom !== next) closeCurrentSession('new_room');
    devsRoom = next;
    if (options.isPublic && next.isHost) next.share({ public: true });
    const again = () => startSession().catch((error) => setStatus(error.message, true));
    stops = [
      next.on('host', again),
      onLobbyOpened(next, again),
      next.on('end', (reason) => {
        if (devsRoom !== next) return;
        const wasPlaying = !!activeRoom || handedOff;
        for (const stop of stops.splice(0)) stop();
        devsRoom = null;
        session?.detach(reason);
        clearLobby();
        if (wasPlaying && onRoomMoved) onRoomMoved();
        if (reason !== 'left') setStatus(explain(reason), true);
      }),
    ];
    return startSession(options).then(() => {
      if (status.textContent === JOINING) setStatus('');
    });
  }

  async function connectRoom(kind, code = null) {
    if (connecting || session) return;
    const site = online();
    if (!site) throw new Error('Playing together isn’t available right now.');
    const name = normalizePlayerName(nameInput.value);
    if (name && !site.name) remember(PLAYER_NAME_KEY, name);
    const options = { maxPlayers: MAX_ROOM_PLAYERS, runHidden: true, server: ON_SERVER, ...(name && !site.name ? { name } : {}) };
    setConnecting(true);
    try {
      if (kind === 'join') {
        await useRoom(await site.join({ ...options, code, create: false }));
      } else if (kind === 'public') {
        // The fullest battle with a free place, or a new one.
        const found = await site.playOnline(options);
        const isNew = found.isHost || (ON_SERVER && found.players.length === 1);
        await useRoom(found, isNew && !found.shared.public
          ? { isPublic: true, teamSize: PUBLIC_TEAM_SIZE, playNow: true } : {});
      } else {
        remember(ROOM_SIZE_KEY, createSizeSelect.value);
        await useRoom(await site.join(options));
      }
    } catch (error) {
      closeCurrentSession('connection_failed');
      throw error.reason ? new Error(explain(error.reason)) : error;
    } finally {
      setConnecting(false);
    }
  }

  /** Battles with a free place. What they say about themselves comes from other players. */
  async function openBattles() {
    const rooms = await online().publicRooms(undefined, { server: ON_SERVER });
    return rooms.filter((entry) => entry.players < Math.min(entry.maxPlayers, MAX_ROOM_PLAYERS))
      .sort((a, b) => b.players - a.players);
  }

  function renderBattles(rooms) {
    battleList.textContent = '';
    if (!rooms.length) {
      const empty = document.createElement('div');
      empty.className = 'battle-empty';
      empty.textContent = 'Nobody has a battle open right now. Start one, and others can join it.';
      battleList.appendChild(empty);
      return;
    }
    for (const entry of rooms.slice(0, 20)) {
      const map = mapById.get(String(entry.about?.map)) || mapById.get('random');
      const size = Number(entry.about?.size);
      const row = document.createElement('div');
      row.className = 'battle-row';
      const thumb = document.createElement('span');
      thumb.className = `menu-select-thumb${map?.thumb ? '' : ' is-random'}`;
      if (map?.thumb) thumb.style.backgroundImage = `url("${map.thumb.replace(/"/g, '%22')}")`;
      const copy = document.createElement('span');
      copy.className = 'copy';
      const title = document.createElement('b');
      title.textContent = `${entry.host}’s battle`;
      const detail = document.createElement('small');
      detail.textContent = [
        map?.name,
        Number.isInteger(size) && size > 0 && size < 8 ? `${size} vs ${size}` : null,
        `${entry.players} of ${entry.maxPlayers} players`,
        entry.about?.playing ? 'Playing now' : 'Starts soon',
      ].filter(Boolean).join(' · ');
      copy.append(title, detail);
      const join = document.createElement('button');
      join.type = 'button';
      join.className = 'action alt';
      join.textContent = 'Join';
      join.disabled = connecting;
      join.addEventListener('click', () => connect(JOINING, () => connectRoom('join', entry.code)));
      row.append(thumb, copy, join);
      battleList.appendChild(row);
    }
  }

  function refreshBattles() {
    clearTimeout(refreshTimer);
    if (mode !== 'public' || !online() || !root.classList.contains('show')) return;
    openBattles().then((rooms) => { if (!connecting && !session) renderBattles(rooms); }, () => {})
      .finally(() => {
        clearTimeout(refreshTimer);
        refreshTimer = setTimeout(refreshBattles, PUBLIC_REFRESH_MS);
      });
  }

  async function connect(message, run) {
    setStatus(message);
    try {
      await run();
      if (status.textContent === message) setStatus('');
    } catch (error) { setStatus(error.message, true); }
  }

  function startMatch() {
    const words = new Uint32Array(1);
    globalThis.crypto.getRandomValues(words);
    command({ type: 'start', matchSeed: words[0] });
  }

  function selectMode(nextMode) {
    const button = root.querySelector(`.mode[data-mode="${nextMode}"]`);
    if (!button) return;
    closeMenuSelects();
    if (nextMode === 'solo') { hide(); if (onSolo) onSolo(); return; }
    closeCurrentSession('mode_changed');
    mode = nextMode;
    for (const item of root.querySelectorAll('.mode')) item.classList.toggle('on', item === button);
    room.classList.add('show');
    root.classList.toggle('public-mode', mode === 'public');
    identity.style.display = online()?.name ? 'none' : '';
    setConnecting(false);
    if (online()) setStatus('');
    else setStatus('Playing together isn’t available right now.', true);
    refreshBattles();
  }
  root.querySelectorAll('.mode').forEach((button) => button.addEventListener('click', () => {
    selectMode(button.dataset.mode);
  }));
  createBtn.addEventListener('click', () => connect('Opening a room…', () => connectRoom('create')));
  joinBtn.addEventListener('click', () => connect(JOINING, () => connectRoom('join', codeInput.value)));
  playNowBtn.addEventListener('click', () => connect('Looking for a battle…', () => connectRoom('public')));
  root.querySelector('[data-action="copy"]').addEventListener('click', async () => {
    if (!devsRoom || online()?.invite()) return;
    try {
      await navigator.clipboard.writeText(devsRoom.link);
      setStatus('Link copied. Send it to your friends.');
    } catch (_) {
      setStatus(`Send your friends this link: ${devsRoom.link}`);
    }
  });
  teamSelect.addEventListener('change', () => command({ type: 'set_team', team: teamSelect.value }));
  sizeSelect.addEventListener('change', () => {
    createSizeSelect.value = sizeSelect.value;
    remember(ROOM_SIZE_KEY, sizeSelect.value);
    command({ type: 'set_team_size', teamSize: Number(sizeSelect.value) });
  });
  mapSelect.addEventListener('change', () => command({ type: 'set_map', mapId: mapSelect.value }));
  readyBtn.addEventListener('click', () => {
    const me = state && state.players.find((player) => player.id === ownId());
    command({ type: 'set_ready', ready: !(me && me.ready) });
  });
  leaveBtn.addEventListener('click', () => {
    closeCurrentSession('left_room');
    hide(false);
  });
  startBtn.addEventListener('click', startMatch);
  codeInput.addEventListener('input', () => {
    codeInput.value = normalizeRoomCode(codeInput.value);
    setConnecting(connecting);
  });
  codeInput.addEventListener('paste', (event) => {
    const pasted = event.clipboardData?.getData('text');
    if (pasted == null) return;
    event.preventDefault();
    codeInput.value = normalizeRoomCode(pasted);
    setConnecting(connecting);
  });
  codeInput.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || joinBtn.disabled) return;
    event.preventDefault();
    joinBtn.click();
  });
  createSizeSelect.addEventListener('change', () => {
    remember(ROOM_SIZE_KEY, createSizeSelect.value);
  });
  root.querySelector('.close').addEventListener('click', () => hide());
  root.addEventListener('pointerdown', (event) => {
    if (!event.target.closest('.menu-select')) closeMenuSelects();
  });
  panel.addEventListener('scroll', () => closeMenuSelects(), { passive: true });
  const closeMenusOnResize = () => closeMenuSelects();
  window.addEventListener('resize', closeMenusOnResize, { passive: true });
  root.addEventListener('click', (event) => { if (event.target === root) hide(); });

  function show(initialMode = null) {
    if (showCurrentRoom()) return;
    root.classList.add('show');
    if (initialMode) selectMode(initialMode);
  }
  function hide(closeSession = true) {
    closeMenuSelects();
    root.classList.remove('show');
    clearTimeout(refreshTimer);
    const parkedInGarage = !!(session && state?.phase === 'waiting');
    if (closeSession && !handedOff && !activeRoom && !parkedInGarage) {
      closeCurrentSession('menu_closed');
    }
  }
  function dispose() {
    handedOff = false;
    if (activeRoom || session) closeCurrentSession('menu_disposed');
    else hide(false);
    window.removeEventListener('resize', closeMenusOnResize);
    root.remove();
  }
  function attachActiveRoom(adapter) {
    if (!adapter || !adapter.state || !adapter.playerId ||
        typeof adapter.command !== 'function' || typeof adapter.leave !== 'function') {
      throw new TypeError('active room adapter is incomplete');
    }
    activeRoom = adapter;
    role = adapter.role;
    mode = adapter.state.mode || 'private';
    handedOff = false;
    renderLobby(adapter.state);
  }
  function updateActiveRoom(next) {
    if (!activeRoom || !next) return false;
    activeRoom.state = next;
    renderLobby(next);
    return true;
  }
  function detachActiveRoom() {
    // A new lobby can have opened in the same room already.
    if (activeRoom || session?.closed) clearLobby();
  }
  /** The page that says what is happening while a room opens. */
  function showRoomSetup() {
    root.classList.add('show');
    room.classList.add('show');
    if (!devsRoom) selectMode('private');
    else setStatus(JOINING);
  }
  function setRoomError(reason) { setStatus(explain(reason), true); }
  function showCurrentRoom() {
    const next = activeRoom?.state || state;
    if (!next || (!activeRoom && !session)) return false;
    room.classList.add('show');
    root.classList.add('show');
    renderLobby(next);
    syncGarageSelection();
    return true;
  }
  function syncGarageSelection() {
    if (!session || activeRoom || handedOff || state?.phase !== 'waiting') return false;
    const me = state.players?.find((player) => player.id === ownId());
    if (!me || me.ready) return false;
    const selection = getSelection();
    if (me.specId !== selection.specId) {
      command({ type: 'select_vehicle', specId: selection.specId });
    }
    command({ type: 'select_equipment', equipment: selection.equipment });
    if (me.camo !== selection.camo) command({ type: 'select_camo', camo: selection.camo });
    if (leadsLobby(state, ownId()) && selection.mapId && state.mapId !== selection.mapId) {
      command({ type: 'set_map', mapId: selection.mapId });
    }
    return true;
  }
  const showActiveRoom = showCurrentRoom;
  return {
    root, show, hide, dispose, useRoom, showRoomSetup, setRoomError, setStatus,
    attachActiveRoom, updateActiveRoom, detachActiveRoom,
    showActiveRoom, showCurrentRoom, syncGarageSelection,
  };
}
