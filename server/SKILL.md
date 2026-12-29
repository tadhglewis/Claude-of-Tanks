---
name: server-skill
description: Headless world collision, and tests of the battle authority with it.
---

# claude-of-tanks / server

This copy of the game has no servers of its own: Devs Listened rooms connect the
players. See `docs/MULTIPLAYER-ARCHITECTURE.md`.

- `dedicatedWorldCollision.js` inflates match-local state from the generated
  collision manifest; do not hand-edit that manifest.
- The self-tests run whole battles on every map without a renderer.

## Verification

Run `npm test`.
