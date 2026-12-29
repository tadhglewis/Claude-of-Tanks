# Multiplayer architecture

> Changed on 2026-12-29 in this copy of Claude of Tanks, which is played on
> Devs Listened. The original has LAN rooms, private rooms over WebRTC, and
> ranked matches on servers of its own. Here all rooms come from
> [Devs Listened](https://devslistened.tadhglewis.com/multiplayer). Other
> documents in this folder still describe the original where they mention
> WebRTC, signaling, LAN or ranked play.

| Mode | Who runs the battle | How it travels |
|---|---|---|
| Solo vs bots | your own browser | it doesn't |
| Play with friends | the browser of whoever hosts the room | a Devs Listened room |
| Public battle | the browser of whoever hosts the room | a Devs Listened room that is in the public list |

Up to four people play in a room. Bots take the other places, up to 7 vs 7.

## Who does what

- The SDK, a script tag in `index.html`, opens rooms, makes the invite link and
  the code, keeps seats after a reload, picks another host when one leaves, and
  lists the public battles.
- `src/net/roomTransport.js` carries messages between the host and one player:
  a reliable lane, and a lane for snapshots and input where only the newest
  counts. Input goes out 30 times a second, snapshots 20 times.
- `src/net/privateRoomSession.js` has the host's and the player's side of a room.
- `src/net/lobby.js` and `lobbyRuntime.js` own teams, readiness and settings.
- `src/net/matchRuntime.js` owns the 60 Hz ticks, input order, snapshots per
  player, and what a player predicts.
- `src/sim/authoritativeMatch.js` is the battle itself, without rendering.
- `src/net/browserBattleBridge.js` shows snapshots and events.

Players send controls only. The host's browser decides about hits, damage and
spotting, and never sends a player an enemy they can't see. The host is trusted.

## Coming and going

- Someone who joins during a battle takes over a bot's tank, on the side with
  fewer people. The bot keeps driving until their screen has loaded.
- When someone leaves or loads the page again, a bot drives their tank. If they
  come back during the battle, they get it again.
- A battle waits 20 seconds for players who are still loading. Bots drive for
  them until they are there.
- When the host leaves, the battle ends. The room stays, and the next host's
  lobby opens for everyone who is left.
- In a public battle the host can start without waiting for strangers to be
  ready. There is no chat between strangers. The host can remove a player.

## Tests

`npm test` covers all of it. `src/net/privateRoomSession.selftest.mjs` plays
several people in one room without the network.
