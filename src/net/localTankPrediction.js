import { Vector3 } from 'three';
import { SIM_DT, createTankState, updateTank } from '../sim/movement.js';
import { restoreMotion } from '../sim/motionState.js';
import { isSequenceNewer } from './protocol.js';
import { decodeAimIntent } from './aimIntent.js';
import { SNAPSHOT_FLAGS } from './snapshot.js';

const DEFAULT_HARD_SNAP_M = 7;
const DEFAULT_CORRECTION_TAU_S = 0.09;
const REST_SPEED_MPS = 0.08;
const REST_HORIZONTAL_DEADZONE_M = 0.03;
const REST_VERTICAL_DEADZONE_M = 0.025;
const REST_HULL_ANGLE_DEADZONE_RAD = 0.0035;
const MAX_INPUT_HISTORY = 240;
const CORRECTION_KEYS = Object.freeze([
  'x', 'y', 'z', 'yaw', 'pitch', 'roll', 'turretYaw', 'gunPitch',
]);
const POSITION_KEYS = Object.freeze(['x', 'y', 'z']);
const HULL_CORRECTION_KEYS = Object.freeze(['x', 'y', 'z', 'yaw', 'pitch', 'roll']);
const AIM_CORRECTION_KEYS = Object.freeze(['turretYaw', 'gunPitch']);

function wrapAngle(value) {
  let angle = value;
  while (angle > Math.PI) angle -= Math.PI * 2;
  while (angle < -Math.PI) angle += Math.PI * 2;
  return angle;
}

function signedSpeed(snapshot) {
  const speed = Math.hypot(snapshot.vx || 0, snapshot.vz || 0);
  const along = (snapshot.vx || 0) * Math.sin(snapshot.yaw || 0) +
    (snapshot.vz || 0) * Math.cos(snapshot.yaw || 0);
  return along < 0 ? -speed : speed;
}

function hasDriveIntent(input) {
  return Math.abs(input?.throttle || 0) > 0.01 || Math.abs(input?.steer || 0) > 0.01;
}

function canHoldRestingHull(old, predicted, snapshot, motionIntent) {
  if (motionIntent || Math.abs(predicted.speed || 0) > REST_SPEED_MPS ||
      Math.hypot(snapshot.vx || 0, snapshot.vz || 0) > REST_SPEED_MPS) return false;
  return Math.hypot(old.x - predicted.pos.x, old.z - predicted.pos.z) <=
      REST_HORIZONTAL_DEADZONE_M &&
    Math.abs(old.y - predicted.pos.y) <= REST_VERTICAL_DEADZONE_M &&
    Math.abs(wrapAngle(old.yaw - predicted.yaw)) <= REST_HULL_ANGLE_DEADZONE_RAD &&
    Math.abs(wrapAngle(old.pitch - predicted.visualPitch)) <=
      REST_HULL_ANGLE_DEADZONE_RAD &&
    Math.abs(wrapAngle(old.roll - predicted.visualRoll)) <=
      REST_HULL_ANGLE_DEADZONE_RAD;
}

function applyAuthority(state, snapshot, motion) {
  if (restoreMotion(state, motion)) return;
  state.pos.set(snapshot.x, snapshot.y, snapshot.z);
  state.yaw = snapshot.yaw;
  state.speed = signedSpeed(snapshot);
  state.visualPitch = snapshot.pitch;
  state.visualRoll = snapshot.roll;
  state.turretYaw = snapshot.turretYaw;
  state.gunPitch = snapshot.gunPitch;
  state.verticalSpeed = snapshot.vy || 0;
  state.grounded = !(snapshot.flags & SNAPSHOT_FLAGS.AIRBORNE);
  state._prevSpeed = state.speed;
  state._spring.pitch = snapshot.pitch;
  state._spring.roll = snapshot.roll;
  state._ride.y = snapshot.y;
  state._ride.v = state.verticalSpeed;
  state._ride.grounded = state.grounded;
  state._ride.airTime = 0;
  // Force the first replay tick to establish terrain support at the authority
  // pose without replacing an airborne Y/v pair.
  state._ride.supportY = NaN;
}

function applyInput(entity, input) {
  entity.input.throttle = input.throttle || 0;
  entity.input.steer = input.steer || 0;
  entity.input.brake = !!input.brake;
  entity.input.fire = !!input.fire;
  entity.input.shellSlot = input.shellSlot | 0;
  decodeAimIntent(input, entity.state.pos, entity.input.aimPoint);
}

/** One tick, like the authority's. */
function step(entity, input, heightField, collision) {
  applyInput(entity, input);
  updateTank(entity, heightField, SIM_DT,
    collision ? (pos, radius, out) => collision.collide(entity, pos, radius, out) : null);
  collision?.finish(entity);
}

function poseOf(state) {
  return {
    x: state.pos.x, y: state.pos.y, z: state.pos.z,
    yaw: state.yaw, pitch: state.visualPitch, roll: state.visualRoll,
    turretYaw: state.turretYaw, gunPitch: state.gunPitch,
  };
}

/** The picture comes between two ticks. */
function between(from, to, alpha) {
  const pose = {};
  for (const key of CORRECTION_KEYS) {
    pose[key] = POSITION_KEYS.includes(key) ? from[key] + (to[key] - from[key]) * alpha
      : from[key] + wrapAngle(to[key] - from[key]) * alpha;
  }
  return pose;
}

function copyPresentation(target, source, pose, correction) {
  target.pos.set(pose.x + correction.x, pose.y + correction.y, pose.z + correction.z);
  target.yaw = wrapAngle(pose.yaw + correction.yaw);
  target.speed = source.speed;
  target.verticalSpeed = source.verticalSpeed;
  target.grounded = source.grounded;
  target.landingImpactMps = source.landingImpactMps;
  target.slopeBlocked = source.slopeBlocked;
  target.yawRate = source.yawRate;
  target.visualPitch = pose.pitch + correction.pitch;
  target.visualRoll = pose.roll + correction.roll;
  target.turretYaw = wrapAngle(pose.turretYaw + correction.turretYaw);
  target.gunPitch = pose.gunPitch + correction.gunPitch;
  target.turretYawRate = source.turretYawRate;
  target.bloomF = source.bloomF;
  target.atGunLimit = source.atGunLimit;
  target.gunLimitSpec = source.gunLimitSpec;
  target.trackScroll.l = source.trackScroll.l;
  target.trackScroll.r = source.trackScroll.r;
  target.aimPoint.copy(source.aimPoint);
}

/**
 * Predict only the locally controlled tank's movement and gun articulation.
 * Combat, hits, props, and every other entity stay authoritative. On each
 * raw authority sample, confirmed inputs are discarded and the remaining
 * input history is replayed through the exact shared movement integrator.
 */
export class LocalTankPredictor {
  constructor({
    entity,
    heightField,
    collision = null,
    hardSnapDistanceM = DEFAULT_HARD_SNAP_M,
    correctionTauS = DEFAULT_CORRECTION_TAU_S,
  } = {}) {
    if (!entity || !entity.spec || !entity.state) throw new TypeError('prediction entity is required');
    if (!heightField || typeof heightField.getHeightAt !== 'function') {
      throw new TypeError('prediction height field is required');
    }
    this.entity = entity;
    this.heightField = heightField;
    this.collision = collision;
    this.hardSnapDistanceM = hardSnapDistanceM;
    this.correctionTauS = correctionTauS;
    const source = entity.state;
    const state = createTankState(entity.spec, source.pos, source.yaw);
    this.simEntity = {
      spec: entity.spec,
      state,
      combat: entity.combat || null,
      // The authority has no model to measure, and goes by the spec.
      contactGeom: null,
      rigidGear: false,
      input: {
        throttle: 0,
        steer: 0,
        brake: false,
        fire: false,
        shellSlot: 0,
        aimPoint: state.aimPoint.clone(),
      },
    };
    this.history = [];
    this.ticks = 0;
    /** Where the tank was one tick before, and how far the picture is from there to now. */
    this.before = poseOf(state);
    this.alpha = 1;
    this.initialized = false;
    this.lastRecordedSeq = null;
    this.lastAuthorityTick = -1;
    this.motionIntent = false;
    this.holdRestingHull = false;
    this.correction = {
      x: 0, y: 0, z: 0, yaw: 0, pitch: 0, roll: 0, turretYaw: 0, gunPitch: 0,
    };
    this.stats = {
      reconciliations: 0,
      hardSnaps: 0,
      replayedInputs: 0,
      droppedHistory: 0,
      maxPositionErrorM: 0,
      lastPositionErrorM: 0,
      restingHullHolds: 0,
    };
  }

  #step(input, tick, live = false) {
    this.before = poseOf(this.simEntity.state);
    this.collision?.step(tick, live);
    step(this.simEntity, input, this.heightField, this.collision);
  }

  #pose() { return between(this.before, poseOf(this.simEntity.state), this.alpha); }

  /** Follow an input for its ticks, at once. `alpha` is how far the picture is into the next tick. */
  recordInput(input, ticks, inputSeq, alpha = 1) {
    if (!input || !Number.isSafeInteger(inputSeq) || inputSeq < 0) return false;
    if (this.lastRecordedSeq != null) {
      if (inputSeq === this.lastRecordedSeq) return false;
      if (!isSequenceNewer(inputSeq, this.lastRecordedSeq)) {
        // A reconnect starts a fresh MatchClientRuntime sequence. Old inputs
        // belong to the dead transport and must not be replayed into the new
        // authority stream.
        this.history.length = 0;
      }
    }
    this.lastRecordedSeq = inputSeq;
    this.motionIntent = hasDriveIntent(input);
    if (this.motionIntent) this.holdRestingHull = false;
    const fromTick = this.ticks;
    this.ticks += ticks;
    this.history.push({ input: { ...input }, ticks, fromTick, inputSeq });
    if (this.history.length > MAX_INPUT_HISTORY) {
      this.history.shift();
      this.stats.droppedHistory++;
    }
    for (let tick = fromTick; tick < this.ticks; tick++) this.#step(input, tick, true);
    this.alpha = alpha;
    return true;
  }

  /**
   * Start again from what the authority says, and follow what it hasn't used
   * yet. `ackInputTicks` is for how many ticks it followed the input
   * `ackInputSeq`, with the ticks for which ours came too late.
   */
  reconcile({
    tick, ackInputSeq = null, ackInputTicks = null, destroyedObstacleIndices = null, motion = null, entity: snapshot,
  } = {}, destroyed = false, tanks = []) {
    if (!snapshot || !Number.isSafeInteger(tick) || tick <= this.lastAuthorityTick) return false;
    this.lastAuthorityTick = tick;
    // Roster visuals are created at a harmless staging origin while the load
    // screen is up. The first authority pose is initialization, not a network
    // correction: seed both simulation and presentation directly so latency
    // cannot turn the origin-to-spawn distance into a hard snap/correction.
    if (!this.initialized) {
      this.initialized = true;
      this.holdRestingHull = false;
      applyAuthority(this.simEntity.state, snapshot, motion);
      this.before = poseOf(this.simEntity.state);
      for (const key of CORRECTION_KEYS) this.correction[key] = 0;
      this.present();
      return true;
    }
    const old = this.#pose();
    this.collision?.start({ destroyedObstacleIndices, tanks });
    applyAuthority(this.simEntity.state, snapshot, motion);
    this.before = poseOf(this.simEntity.state);
    let usedTicks = 0;
    if (ackInputSeq != null) {
      this.history = this.history.filter(({ inputSeq }) =>
        inputSeq === ackInputSeq || isSequenceNewer(inputSeq, ackInputSeq));
      usedTicks = ackInputTicks || 0;
    }
    for (const frame of this.history) {
      const skipped = Math.min(frame.ticks, usedTicks);
      usedTicks -= skipped;
      for (let index = skipped; index < frame.ticks; index++) this.#step(frame.input, frame.fromTick + index);
      if (skipped < frame.ticks) this.stats.replayedInputs++;
    }
    const predicted = this.simEntity.state;
    const now = this.#pose();
    const positionError = Math.hypot(old.x - now.x, old.y - now.y, old.z - now.z);
    this.stats.reconciliations++;
    this.stats.lastPositionErrorM = positionError;
    this.stats.maxPositionErrorM = Math.max(this.stats.maxPositionErrorM, positionError);
    if (positionError > this.hardSnapDistanceM || destroyed || snapshot.destroyed) {
      for (const key of CORRECTION_KEYS) this.correction[key] = 0;
      this.holdRestingHull = false;
      this.stats.hardSnaps++;
      return true;
    }
    for (const key of CORRECTION_KEYS) {
      const off = old[key] - now[key];
      const sum = this.correction[key] + (POSITION_KEYS.includes(key) ? off : wrapAngle(off));
      this.correction[key] = POSITION_KEYS.includes(key) ? sum : wrapAngle(sum);
    }
    const shown = {};
    for (const key of CORRECTION_KEYS) shown[key] = now[key] + this.correction[key];
    this.holdRestingHull = canHoldRestingHull(shown, predicted, snapshot,
      this.motionIntent || this.history.some((frame) => hasDriveIntent(frame.input)));
    if (this.holdRestingHull) this.stats.restingHullHolds++;
    return true;
  }

  /** Put the tank on the screen, and let what was wrong fade. Once in each picture. */
  present(elapsedS = 0) {
    const dt = Math.max(0, Math.min(Number(elapsedS) || 0, 0.1));
    const decay = this.correctionTauS > 0 ? Math.exp(-dt / this.correctionTauS) : 0;
    for (const key of AIM_CORRECTION_KEYS) this.correction[key] *= decay;
    if (!this.holdRestingHull) {
      for (const key of HULL_CORRECTION_KEYS) this.correction[key] *= decay;
    }
    copyPresentation(this.entity.state, this.simEntity.state, this.#pose(), this.correction);
  }

  getStats() {
    return {
      ...this.stats,
      pendingInputs: this.history.length,
      correctionM: Math.hypot(this.correction.x, this.correction.y, this.correction.z),
    };
  }
}
