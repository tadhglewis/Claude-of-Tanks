import { Vector3 } from 'three';
import { createCombatState } from '../sim/damage.js';
import { createTankState, shotRecoilScale } from '../sim/movement.js';
import { getSpec } from '../vehicles/specs.js';
import { createTank } from '../vehicles/tankFactory.js';
import { prebakeSharedTextures } from '../vehicles/materials.js';
import { INPUT_TICK_S } from './inputClock.js';
import { LocalTankPredictor } from './localTankPrediction.js';
import { createPredictedCollision } from './predictedCollision.js';
import { PresentationEventQueue } from './presentationEventQueue.js';
import { SNAPSHOT_FLAGS, decodeEntitySnapshot } from './snapshot.js';
import { createSpecialActionState } from '../sim/specialActions.js';

const POS_SCALE = 100;
const VEL_SCALE = 100;
// How long a shot that is already shown waits for the authority to confirm it.
const SHOT_CONFIRM_S = 1.5;
const _shotDir = new Vector3();
const _muzzleTip = new Vector3(); // §5.362 twin-plant flash-origin scratch

function hashString(value) {
  let hash = 2166136261;
  for (const char of String(value)) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function nextFrame() {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => resolve());
    else setTimeout(resolve, 0);
  });
}

/**
 * Reconcile viewer-filtered network snapshots into first-party tank visuals.
 * No local gameplay is simulated here; interpolation output is presentation
 * state only and every combat value comes from authority.
 */
export function createBrowserBattleBridge({
  engineCtx,
  game,
  bus,
  viewerId,
  spectator = false,
  worldCollision = null,
  predictShots = false,
  createTankVisual = createTank,
  prepareVisualTextures = prebakeSharedTextures,
} = {}) {
  if (!engineCtx || !engineCtx.scene || !game) throw new TypeError('engineCtx and game are required');
  const id = String(viewerId || '');
  if (!id) throw new TypeError('viewerId is required');
  const entities = new Map();
  const roster = [];
  const shellById = new Map();
  const visibleRoster = [];
  const liveShells = [];
  let viewerTeam = null;
  let perspectiveTeam = null;
  let snapshotPhase = null;
  let mounted = false;
  let legacyState = null;
  const destructionCause = new Map();
  let appliedDestructibleRevision = -1;
  // Seconds left for the authority to confirm the shot that is already shown.
  let shownShotS = 0;

  const collision = createPredictedCollision({
    worldCollision,
    onBreak(obstacle, directionX, directionZ, speedMps) {
      breakObstacle(obstacle, { directionX, directionZ, speedMps, kind: obstacle.kind || 'tree', cause: 'ram' });
    },
  });

  function breakObstacle(obstacle, { directionX, directionZ, speedMps, kind, cause }) {
    if (!obstacle.crushed) {
      worldCollision.crushObstacle?.(obstacle, directionX, directionZ, speedMps);
      obstacle.crushed = true;
    }
    bus?.emit('prop:crushed', {
      kind,
      speedMps,
      cause,
      h: obstacle.max[1] - obstacle.min[1],
      pos: [(obstacle.min[0] + obstacle.max[0]) * 0.5, obstacle.min[1], (obstacle.min[2] + obstacle.max[2]) * 0.5],
      dir: [directionX, 0, directionZ],
    });
  }

  function ensureEntity(snapshot) {
    let entity = entities.get(snapshot.id);
    if (entity) {
      if (snapshot.name) entity.displayName = snapshot.name;
      return entity;
    }
    const spec = getSpec(snapshot.specId);
    const pos = new Vector3(snapshot.x, snapshot.y, snapshot.z);
    const state = createTankState(spec, pos, snapshot.yaw);
    const combat = createCombatState(spec);
    const visual = createTankVisual(spec.id, engineCtx, {
      camoSeed: 4000 + (hashString(snapshot.id) % 100000),
      camoPattern: snapshot.camo || 'factory',
      quality: snapshot.id === id ? 'high' : 'ai',
    });
    engineCtx.scene.add(visual.root);
    visual.setVisible(false);
    entity = {
      id: snapshot.id,
      specId: spec.id,
      spec,
      camo: snapshot.camo || 'factory',
      displayName: snapshot.name || null,
      networkTeam: snapshot.team,
      team: 'enemy',
      isPlayer: !spectator && snapshot.id === id,
      state,
      combat,
      specialAction: createSpecialActionState(spec),
      input: {
        throttle: 0,
        steer: 0,
        brake: false,
        fire: false,
        shellSlot: 0,
        aimPoint: state.aimPoint.clone(),
      },
      visual,
      contactGeom: visual.contactGeom || null,
      rigidGear: false,
      networkVisible: false,
      _networkPoseReady: false,
      _networkDestroyed: false,
      _lastX: snapshot.x,
      _lastZ: snapshot.z,
    };
    if (!spectator && snapshot.id === id && worldCollision?.heightField) {
      entity.predictor = new LocalTankPredictor({
        entity,
        heightField: worldCollision.heightField,
        collision,
      });
    }
    entities.set(entity.id, entity);
    roster.push(entity);
    return entity;
  }

  async function prepareRoster(players, onProgress = null) {
    const active = (players || []).filter((player) => player.team !== 'spectator');
    const warmed = new Set();
    for (let index = 0; index < active.length; index++) {
      const player = active[index];
      const quality = !spectator && player.id === id ? 'high' : 'ai';
      const camo = player.camo || 'factory';
      const warmKey = `${player.specId}:${camo}:${quality}`;
      if (!warmed.has(warmKey)) {
        warmed.add(warmKey);
        try {
          await prepareVisualTextures(
            getSpec(player.specId),
            engineCtx.anisotropy ?? 4,
            quality,
            nextFrame,
            camo,
          );
        } catch (_) { /* createTank retains its synchronous compatibility path */ }
      }
      ensureEntity({
        id: player.id,
        name: player.name,
        specId: player.specId,
        camo,
        team: player.team,
        x: 0, y: 0, z: 0, yaw: 0,
      });
      if (onProgress) onProgress((index + 1) / Math.max(1, active.length), player.specId);
      await nextFrame();
    }
  }

  /** Where the others are in the newest answer, and not where we show them. */
  function otherTanks(tanks = []) {
    return tanks.map((raw) => {
      const { x, z, vx, vz, yaw } = decodeEntitySnapshot(raw);
      return { x, z, vx, vz, yaw, dims: getSpec(raw.specId).dims };
    });
  }

  function updateEntity(entity, snapshot, dt, immediateAuthority = null) {
    entity.networkTeam = snapshot.team;
    if (!spectator && entity.id === id) viewerTeam = snapshot.team;
    const referenceTeam = spectator ? perspectiveTeam : viewerTeam;
    entity.team = snapshot.team === referenceTeam ? 'player' : 'enemy';
    entity.isPlayer = !spectator && entity.id === id;
    entity.networkVisible = true;
    const state = entity.state;
    const combat = entity.combat;
    combat.hp = snapshot.hp;
    combat.maxHp = snapshot.maxHp;
    combat.reload.t = snapshot.reloadS;
    combat.reload.totalS = Math.max(snapshot.reloadTotalS || 0, snapshot.reloadS);
    combat.reload.kind = snapshot.reloadKind || 'ready';
    if (snapshot.magazineCapacity > 0) {
      if (!combat.magazine) combat.magazine = { rounds: 0, capacity: 0 };
      combat.magazine.rounds = snapshot.magazineRounds;
      combat.magazine.capacity = snapshot.magazineCapacity;
    } else {
      combat.magazine = null;
    }
    combat.shellSlot = snapshot.shellSlot;
    combat.fire.burning = !!(snapshot.flags & SNAPSHOT_FLAGS.BURNING);
    const destroyed = !!(snapshot.flags & SNAPSHOT_FLAGS.DESTROYED);
    combat.destroyed = destroyed;
    entity.input.fire = !!(snapshot.flags & SNAPSHOT_FLAGS.FIRING);
    entity.input.shellSlot = snapshot.shellSlot;
    entity.specialAction.active = !!(snapshot.flags & SNAPSHOT_FLAGS.SPECIAL_ACTIVE);
    entity.specialAction.pendingFire = !!(snapshot.flags & SNAPSHOT_FLAGS.SPECIAL_PENDING);
    state.suspensionAim = entity.specialAction.kind === 'hydropneumatic_aim' &&
      entity.specialAction.active;
    if (destroyed) visualDestroy(entity);
    else if (!destroyed && entity._networkDestroyed) {
      if (entity.visual.resetDestroyed) entity.visual.resetDestroyed();
      entity._networkDestroyed = false;
      entity._networkDestroyPop = false;
    }
    if (entity.predictor && immediateAuthority) {
      entity.predictor.reconcile(immediateAuthority, destroyed, otherTanks(immediateAuthority.tanks));
      entity.predictor.present(dt);
    } else {
      const dx = snapshot.x - entity._lastX;
      const dz = snapshot.z - entity._lastZ;
      const forwardDistance = dx * Math.sin(snapshot.yaw) + dz * Math.cos(snapshot.yaw);
      state.trackScroll.l += forwardDistance;
      state.trackScroll.r += forwardDistance;
      state.pos.set(snapshot.x, snapshot.y, snapshot.z);
      state.verticalSpeed = snapshot.vy || 0;
      state.grounded = !(snapshot.flags & SNAPSHOT_FLAGS.AIRBORNE);
      if (state._ride) {
        state._ride.y = snapshot.y;
        state._ride.v = state.verticalSpeed;
        state._ride.grounded = state.grounded;
      }
      state.yaw = snapshot.yaw;
      state.visualPitch = snapshot.pitch;
      state.visualRoll = snapshot.roll;
      state.turretYaw = snapshot.turretYaw;
      state.gunPitch = snapshot.gunPitch;
      const speed = Math.hypot(snapshot.vx, snapshot.vz);
      const direction = snapshot.vx * Math.sin(snapshot.yaw) + snapshot.vz * Math.cos(snapshot.yaw);
      state.speed = direction < 0 ? -speed : speed;
    }
    entity._lastX = state.pos.x;
    entity._lastZ = state.pos.z;
    // Prepared network visuals live at a hidden staging origin. Seed the
    // renderer from authority exactly once before revealing them; the normal
    // main-loop sync remains the sole per-frame owner after this point.
    if (!entity._networkPoseReady) {
      entity.visual.syncFromState(state, 0);
      entity._networkPoseReady = true;
    }
    entity.visual.setVisible(true);
  }

  function visualDestroy(entity) {
    const pop = destructionCause.get(entity.id) === 'ammo_rack';
    if (entity._networkDestroyed && entity._networkDestroyPop === pop) return;
    entity._networkDestroyed = true;
    entity._networkDestroyPop = pop;
    if (entity.visual.setDestroyed) {
      entity.visual.setDestroyed({ pop });
    }
  }

  function updateShells(rawShells) {
    const live = new Set();
    for (const raw of rawShells || []) {
      const shellId = Number(raw.id);
      live.add(shellId);
      let shell = shellById.get(shellId);
      if (!shell) {
        shell = {
          id: shellId,
          shooterId: raw.shooterId,
          pos: new Vector3(),
          prevPos: new Vector3(),
          vel: new Vector3(),
          spec: {
            type: raw.type,
            tracer: raw.guided ? 'ATGM' : raw.type,
            guided: !!raw.guided,
          },
          dead: false,
          ageS: 0,
          distM: 0,
        };
        shellById.set(shellId, shell);
      }
      shell.prevPos.copy(shell.pos);
      shell.pos.set(raw.x / POS_SCALE, raw.y / POS_SCALE, raw.z / POS_SCALE);
      if (shell.prevPos.lengthSq() === 0) shell.prevPos.copy(shell.pos);
      else shell.distM += shell.prevPos.distanceTo(shell.pos);
      shell.vel.set(raw.vx / VEL_SCALE, raw.vy / VEL_SCALE, raw.vz / VEL_SCALE);
      shell.spec.type = raw.type;
      shell.spec.guided = !!raw.guided;
      shell.spec.tracer = raw.guided ? 'ATGM' : raw.type;
      shell.ageS = Math.max(0, game.timeS - (shell.spawnedAtS || game.timeS));
      if (shell.spawnedAtS == null) shell.spawnedAtS = game.timeS;
    }
    for (const [shellId, shell] of shellById) {
      if (!live.has(shellId)) { shell.dead = true; shellById.delete(shellId); }
    }
    liveShells.length = 0;
    for (const shell of shellById.values()) liveShells.push(shell);
    game.shells = liveShells;
  }

  /**
   * §5.362 fleet recoil in networked battles: play the same presentation
   * recuperator stroke the local sim would (state.js tryFire wiring) on the
   * shooter's first-party visual, so flash and barrel throw share one event.
   * Twin-plant ids flash at the firing barrel's tip: the visual owns the
   * alternation cursor here, and ballistics stay with the authority.
   */
  function kickBarrel(shooter, shellSpec, muzzlePos) {
    if (!shooter?.visual?.recoilKick) return { muzzlePos, muzzleIndex: -1 };
    const muzzleIndex = shooter.visual.recoilKick(0, shotRecoilScale(shooter.spec, shellSpec));
    if (muzzleIndex == null || !shooter.visual.gunMuzzleWorld) return { muzzlePos, muzzleIndex };
    shooter.visual.gunMuzzleWorld(_muzzleTip, muzzleIndex);
    return { muzzlePos: [_muzzleTip.x, _muzzleTip.y, _muzzleTip.z], muzzleIndex };
  }

  /**
   * Show the viewer's own shot at the click: flash, sound and recoil. The
   * shell, its hit and the ammunition wait for the authority, whose
   * `shell_fired` then arrives as already `shown`.
   */
  function showOwnShot(own, input, dt) {
    shownShotS = Math.max(0, shownShotS - dt);
    const { combat, visual, spec, specialAction } = own;
    if (!predictShots || shownShotS > 0 || !input.fire || !visual?.gunDirWorld || !visual.gunMuzzleWorld ||
        combat.destroyed || combat.reload.t > 0 || combat.magazine?.rounds <= 0 ||
        combat.modules?.gun?.state === 'red' || specialAction?.pendingFire ||
        input.shellSlot !== combat.shellSlot) return;
    const shellSpec = spec.gun.shells[combat.shellSlot];
    // A missile leaves its rail when the authority says so: the cursor steers it.
    if (!shellSpec || shellSpec.guided) return;
    shownShotS = SHOT_CONFIRM_S;
    visual.gunDirWorld(_shotDir);
    visual.gunMuzzleWorld(_muzzleTip);
    const shot = kickBarrel(own, shellSpec, [_muzzleTip.x, _muzzleTip.y, _muzzleTip.z]);
    bus?.emit('shot:shown', {
      ...shot,
      shooterId: id,
      isPlayer: true,
      shellType: shellSpec.type,
      shellName: shellSpec.name,
      weaponSound: shellSpec.soundProfile || spec.gun.soundProfile || null,
      caliberMm: shellSpec.caliberMm,
      dir: [_shotDir.x, _shotDir.y, _shotDir.z],
    });
  }

  function emitEvent(event) {
    if (!bus || typeof bus.emit !== 'function') return;
    if (event.type === 'shell_fired') {
        const shooter = entities.get(event.shooterId);
        const shells = shooter?.spec?.gun?.shells || [];
        const shellSpec = shells.find((shell) => shell.name === event.shellName)
          || shells.find((shell) => shell.type === event.shellType) || null;
        const shown = shownShotS > 0 && event.shooterId === id;
        if (shown) shownShotS = 0;
        const { muzzlePos, muzzleIndex } = shown
          ? { muzzlePos: [event.x, event.y, event.z], muzzleIndex: -1 }
          : kickBarrel(shooter, shellSpec, [event.x, event.y, event.z]);
        bus.emit('shell:fired', {
          shellId: event.shellId,
          shooterId: event.shooterId,
          isPlayer: event.shooterId === id,
          shown,
          shellType: event.shellType,
          shellName: event.shellName,
          weaponSound: event.weaponSound || shellSpec?.soundProfile
            || shooter?.spec?.gun?.soundProfile || null,
          muzzleIndex,
          caliberMm: event.caliberMm,
          velocityMps: event.velocityMps,
          timeS: event.timeS,
          muzzlePos,
          dir: [event.dx, event.dy, event.dz],
          shooterSpecId: shooter?.specId,
        });
    } else if (event.type === 'shell_hit') {
        bus.emit('shell:hit', {
          ...event,
          attackerId: event.attackerId || event.shooterId,
        });
    } else if (event.type === 'shell_impact') {
        bus.emit('shell:expired', {
          shellId: event.shellId,
          shooterId: event.shooterId,
          hitTerrain: event.kind === 'terrain',
          pos: [event.x, event.y, event.z],
        });
    } else if (event.type === 'tank_destroyed') {
        const entity = entities.get(event.id);
        bus.emit('tank:destroyed', {
          id: event.id,
          specId: entity && entity.specId,
          killerId: event.killerId,
          cause: event.cause === 'ammo_rack' ? 'ammorack' : event.cause,
          pos: entity ? [entity.state.pos.x, entity.state.pos.y, entity.state.pos.z] : null,
        });
    } else if (event.type === 'world_prop_destroyed') {
        const obstacle = worldCollision?.getObstacles?.()[event.obstacleIndex];
        // Ours broke when we drove into it.
        if (obstacle && !collision.isShown(obstacle)) breakObstacle(obstacle, event);
    } else if (event.type === 'consumable_used' && event.id === id) {
        bus.emit('ui:consumableUsed', {
          slot: event.slot,
          cooldownS: event.cooldownS,
          readyAt: event.readyAt,
        });
    } else if (event.type === 'consumable_denied' && event.id === id) {
        bus.emit('ui:consumableDenied', {
          slot: event.slot,
          reason: event.reason,
          remainingS: event.remainingS,
        });
    } else if (event.type === 'special_action' && event.id === id) {
        bus.emit('ui:specialActionResult', {
          kind: event.kind,
          active: !!event.active,
          reason: event.reason || null,
        });
    } else if (event.type === 'special_action_denied' && event.id === id) {
        bus.emit('ui:specialActionDenied', {
          kind: event.kind,
          reason: event.reason,
        });
    } else if (event.type === 'module_state') {
        bus.emit('module:state', {
          id: event.id,
          module: event.module,
          state: event.state,
          source: event.source,
        });
    } else if (event.type === 'tank_fire') {
        bus.emit('tank:fire', { id: event.id, burning: event.burning });
    } else if (event.type === 'tank_ram') {
        bus.emit('tank:ram', {
          aId: event.aId,
          bId: event.bId,
          dmgA: event.damageA,
          dmgB: event.damageB,
          closingMps: event.closingMps,
          aIsPlayer: event.aId === id,
          bIsPlayer: event.bId === id,
          pos: [event.x, event.y, event.z],
        });
    } else if (event.type === 'commander_changed') {
      // Someone entered during the battle and took over from a bot.
      const entity = entities.get(event.id);
      if (entity) entity.displayName = event.name || null;
    } else if (event.type === 'match_ended') {
        const result = spectator ? 'draw' : event.result === 'draw' ? 'draw'
          : event.result === viewerTeam ? 'victory' : 'defeat';
        game.result = result;
        game.resultReason = event.reason || 'elimination';
        bus.emit('battle:ended', {
          result,
          reason: game.resultReason,
          timeS: game.timeS,
          map: game.mapId,
          roster: resultRoster(),
        });
    }
  }

  const presentationEvents = new PresentationEventQueue({ emit: emitEvent });

  function resultRoster() {
    return [...entities.values()].map((entity) => ({
      id: entity.id,
      name: entity.displayName || entity.spec?.name || entity.specId,
      vehicle: entity.displayName || entity.spec?.name || entity.specId,
      specId: entity.specId,
      team: entity.team === 'enemy' ? 'enemy' : 'ally',
      alive: !entity.combat?.destroyed,
      isPlayer: !!entity.isPlayer,
    }));
  }

  function reconcileDestructibles(meta) {
    const revision = Number(meta?.destructibleRevision);
    if (!Number.isSafeInteger(revision) || revision < 0 ||
        revision <= appliedDestructibleRevision) return;
    const destroyed = meta?.destroyedObstacleIndices;
    if (!Array.isArray(destroyed) || !worldCollision ||
        typeof worldCollision.getObstacles !== 'function') {
      appliedDestructibleRevision = revision;
      return;
    }
    const obstacles = worldCollision.getObstacles();
    for (const rawIndex of destroyed) {
      const index = Number(rawIndex);
      if (!Number.isSafeInteger(index) || index < 0 || index >= obstacles.length) continue;
      const obstacle = obstacles[index];
      if (!obstacle || obstacle.crushed) continue;
      if (typeof worldCollision.crushObstacle === 'function') {
        worldCollision.crushObstacle(obstacle, 0, 1, 0);
      }
      obstacle.crushed = true;
    }
    appliedDestructibleRevision = revision;
  }

  function mount() {
    if (mounted) return;
    mounted = true;
    legacyState = {
      tanks: game.tanks,
      tankById: game.tankById,
      player: game.player,
      shells: game.shells,
      spotting: game.spotting,
    };
    for (const entity of game.allTanks || []) {
      if (entity.visual) entity.visual.setVisible(false);
    }
    visibleRoster.length = 0;
    for (const entity of entities.values()) visibleRoster.push(entity);
    game.tanks = visibleRoster;
    game.tankById = entities;
    game.player = spectator ? null : entities.get(id) || null;
    game.shells = [];
    game.spotting = {
      isSpotted: (targetId) => !!entities.get(targetId)?.networkVisible,
      getConcealment: () => ({
        camo: 0, base: 0, paint: 0, equip: 0, bush: 0, bloom: 0,
        moving: false, fired: false, inBush: false, spotted: false,
      }),
    };
  }

  function apply(snapshot, dt = 1 / 60, reliableEvents = []) {
    if (!snapshot) return false;
    snapshotPhase = snapshot.meta?.phase || snapshotPhase;
    // Index destruction causes before state reconciliation so an ammo-rack
    // turret pop is staged once, with the correct variant, instead of first
    // creating a generic wreck and rebuilding it when the event arrives.
    for (const event of reliableEvents) {
      if (event?.type === 'tank_destroyed') destructionCause.set(event.id, event.cause);
    }
    for (const entity of entities.values()) entity.networkVisible = false;
    // Establish the viewer's team before classifying any other entity.
    const own = spectator ? null : snapshot.entities.find((entry) => entry.id === id);
    if (own) viewerTeam = own.team;
    for (const entry of snapshot.entities) updateEntity(
      ensureEntity(entry),
      entry,
      dt,
      entry.id === id ? snapshot.immediateAuthority : null,
    );
    for (const entity of entities.values()) {
      const referenceTeam = spectator ? perspectiveTeam : viewerTeam;
      entity.team = entity.networkTeam === referenceTeam ? 'player' : 'enemy';
      if (!entity.networkVisible) entity.visual.setVisible(false);
    }
    if (!mounted) mount();
    visibleRoster.length = 0;
    for (const entity of entities.values()) {
      if (entity.networkVisible || entity.combat.destroyed) visibleRoster.push(entity);
    }
    game.tanks = visibleRoster;
    game.tankById = entities;
    game.player = spectator ? null : entities.get(id) || null;
    game.timeS = snapshot.meta?.battleTimeMs != null
      ? snapshot.meta.battleTimeMs / 1000
      : snapshot.serverTimeMs / 1000;
    game.preBattleS = snapshot.meta?.countdownMs != null
      ? snapshot.meta.countdownMs / 1000
      : 0;
    updateShells(snapshot.shells);
    presentationEvents.enqueue(reliableEvents);
    presentationEvents.flush();
    reconcileDestructibles(snapshot.meta);

    // The verdict is persistent snapshot state. Reliable events preserve the
    // cinematic chronology, but reconnects/keyframes must still converge if
    // the original match_ended event predates this client.
    if (!game.result && snapshot.meta?.result &&
        !presentationEvents.hasType('match_ended')) {
      const authorityResult = snapshot.meta.result;
      game.result = spectator ? 'draw' : authorityResult === 'draw' ? 'draw'
        : authorityResult === viewerTeam ? 'victory' : 'defeat';
      game.resultReason = snapshot.meta.resultReason || 'elimination';
      bus.emit('battle:ended', {
        result: game.result,
        reason: game.resultReason,
        timeS: game.timeS,
        map: game.mapId,
        roster: resultRoster(),
      });
    }
    return true;
  }

  function endDisconnected() {
    if (game.result) return false;
    game.result = 'draw';
    game.resultReason = 'network_disconnect';
    bus.emit('battle:ended', {
      result: game.result,
      reason: game.resultReason,
      timeS: game.timeS,
      map: game.mapId,
      roster: resultRoster(),
    });
    return true;
  }

  function setPerspective(entityId) {
    if (!spectator) return false;
    const target = entities.get(String(entityId || ''));
    if (!target) return false;
    perspectiveTeam = target.networkTeam;
    for (const entity of entities.values()) {
      entity.team = entity.networkTeam === perspectiveTeam ? 'player' : 'enemy';
    }
    return true;
  }

  /** An input that our tank follows for some ticks. `alpha` is how far the picture is into the next one. */
  function recordInput(input, ticks, inputSeq, alpha = 1) {
    if (spectator || snapshotPhase !== 'playing') return false;
    const own = entities.get(id);
    if (!own?.predictor) return false;
    showOwnShot(own, input, ticks * INPUT_TICK_S);
    return own.predictor.recordInput(input, ticks, inputSeq, alpha);
  }

  /** A picture without a whole tick since the last one. */
  function setInputAlpha(alpha) {
    const predictor = entities.get(id)?.predictor;
    if (predictor) predictor.alpha = alpha;
  }

  function getPredictionStats() {
    return entities.get(id)?.predictor?.getStats() || null;
  }

  function unmount() {
    if (!mounted || !legacyState) return;
    game.tanks = legacyState.tanks;
    game.tankById = legacyState.tankById;
    game.player = legacyState.player;
    game.shells = legacyState.shells;
    game.spotting = legacyState.spotting;
    for (const entity of game.allTanks || []) {
      if (entity.visual) entity.visual.setVisible(true);
    }
    mounted = false;
    legacyState = null;
  }

  function dispose() {
    unmount();
    for (const entity of entities.values()) entity.visual.dispose();
    entities.clear();
    roster.length = 0;
    visibleRoster.length = 0;
    liveShells.length = 0;
    shellById.clear();
    destructionCause.clear();
    presentationEvents.clear();
  }

  return {
    entities,
    roster,
    prepareRoster,
    mount,
    apply,
    endDisconnected,
    recordInput,
    setInputAlpha,
    getPredictionStats,
    getPresentationEventStats: () => presentationEvents.getStats(),
    setPerspective,
    unmount,
    dispose,
  };
}
