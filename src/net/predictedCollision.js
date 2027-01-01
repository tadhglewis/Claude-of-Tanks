import { CRUSH_MIN_MPS, CRUSH_PRESS_GAP_S, CRUSH_PRESS_S, CRUSH_SPEED_KEEP, MAP_HALF_M } from '../sim/crushRules.js';
import { hullContact } from '../sim/hullContact.js';
import { SIM_DT } from '../sim/movement.js';
import { pushHullFromObstacle } from '../world/collision.js';

/** Further ahead than this, where another tank will be is only a guess. */
const MAX_AHEAD_S = 0.35;

/**
 * What our own tank runs into before the authority has said so, by the same
 * rules: solid things stop it, others break and slow it down, and tanks push
 * each other apart. Each prediction starts again from the newest answer.
 *
 * `onBreak` shows something breaking, once, at the moment we drive into it.
 */
export function createPredictedCollision({ worldCollision = null, onBreak = null } = {}) {
  const obstacles = worldCollision?.getObstacles?.() || [];
  const nearby = [];
  const parts = new Map();
  for (const obstacle of obstacles) {
    if (obstacle.propIdx == null) continue;
    if (!parts.has(obstacle.propIdx)) parts.set(obstacle.propIdx, []);
    parts.get(obstacle.propIdx).push(obstacle);
  }
  /** What the authority broke, and what we expect it to break. */
  const gone = new Set();
  const expected = new Set();
  const presses = new Map();
  const shown = new Set();
  let goneCount = 0;
  let others = [];
  let tick = 0;
  let aheadS = 0;
  let isLive = false;
  let broken = [];

  const add = (set, obstacle) => {
    for (const part of parts.get(obstacle.propIdx) || [obstacle]) set.add(part);
  };

  /** Slow driving against something breaks it after a while. Counted in ticks, so that a second look changes nothing. */
  function isPressedThrough(obstacle, input) {
    if (Math.abs(input.throttle || 0) <= 0.35) return false;
    let press = presses.get(obstacle);
    if (!press || tick < press.from || (tick - press.to) * SIM_DT > CRUSH_PRESS_GAP_S) {
      presses.set(obstacle, press = { from: tick, to: tick });
    }
    press.to = Math.max(press.to, tick);
    return (tick - press.from + 1) * SIM_DT >= CRUSH_PRESS_S;
  }

  return {
    /** The newest answer: what is broken, and where the other tanks are. */
    start({ destroyedObstacleIndices = null, tanks = [] } = {}) {
      if (destroyedObstacleIndices && destroyedObstacleIndices.length !== goneCount) {
        gone.clear();
        for (const index of destroyedObstacleIndices) if (obstacles[index]) add(gone, obstacles[index]);
        goneCount = destroyedObstacleIndices.length;
      }
      expected.clear();
      others = tanks;
      aheadS = 0;
    },

    /** Before each tick. `live` is the first time, and not a second look at it. */
    step(nextTick, live) {
      tick = nextTick;
      isLive = live;
      aheadS = Math.min(MAX_AHEAD_S, aheadS + SIM_DT);
    },

    collide(entity, pos, _radius, outPush) {
      outPush.set(0, 0, 0);
      outPush.x = Math.max(-MAP_HALF_M, Math.min(MAP_HALF_M, pos.x)) - pos.x;
      outPush.z = Math.max(-MAP_HALF_M, Math.min(MAP_HALF_M, pos.z)) - pos.z;
      const { dims } = entity.spec;
      const { yaw } = entity.state;
      const halfL = dims.hullLengthM * 0.5;
      const halfW = dims.widthM * 0.5;
      const fx = Math.sin(yaw), fz = Math.cos(yaw);
      const broadRadius = Math.hypot(halfL, halfW) + 0.01;
      const candidates = typeof worldCollision?.queryObstacles === 'function'
        ? worldCollision.queryObstacles(pos.x - broadRadius, pos.z - broadRadius,
          pos.x + broadRadius, pos.z + broadRadius, nearby)
        : obstacles;
      for (const obstacle of candidates) {
        if (gone.has(obstacle) || expected.has(obstacle) || pos.y > obstacle.max[1] + 0.5) continue;
        const dx = pos.x - Math.max(obstacle.min[0], Math.min(pos.x, obstacle.max[0]));
        const dz = pos.z - Math.max(obstacle.min[2], Math.min(pos.z, obstacle.max[2]));
        if (dx * dx + dz * dz >= broadRadius * broadRadius) continue;
        const { x, z } = outPush;
        if (!pushHullFromObstacle(pos, fx, fz, fz, -fx, halfL, halfW, obstacle, outPush)) continue;
        if (!obstacle.crushable || (Math.abs(entity.state.speed) <= (obstacle.crushMin ?? CRUSH_MIN_MPS) &&
            !isPressedThrough(obstacle, entity.input))) continue;
        outPush.x = x;
        outPush.z = z;
        if (!broken.includes(obstacle)) broken.push(obstacle);
      }
      for (const other of others) {
        const contact = hullContact(pos, yaw, dims,
          { x: other.x + other.vx * aheadS, z: other.z + other.vz * aheadS }, other.yaw, other.dims);
        if (!contact) continue;
        outPush.x += contact.nx * contact.push;
        outPush.z += contact.nz * contact.push;
      }
      return outPush.x !== 0 || outPush.z !== 0;
    },

    /** After each tick. */
    finish(entity) {
      for (const obstacle of broken) {
        if (expected.has(obstacle)) continue;
        const { state } = entity;
        add(expected, obstacle);
        if (isLive && !shown.has(obstacle)) {
          add(shown, obstacle);
          const sign = Math.sign(state.speed || 1);
          onBreak?.(obstacle, Math.sin(state.yaw) * sign, Math.cos(state.yaw) * sign, Math.abs(state.speed));
        }
        state.speed *= obstacle.crushKeep ?? CRUSH_SPEED_KEEP;
      }
      broken = [];
    },

    /** Whether we showed it breaking already. */
    isShown: (obstacle) => shown.has(obstacle),
  };
}
