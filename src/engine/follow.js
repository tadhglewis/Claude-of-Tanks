const FRAME_S = 1 / 60;

/**
 * Follow a moving point with a delay of `tauS`. Easing a share of the way in
 * each picture falls further behind in short pictures than in long ones, so
 * at an uneven frame rate the tank seems to jerk back and forth. This goes by
 * how the target moved in between, and at every frame rate comes out where
 * easing does at a steady 60 pictures a second.
 *
 * All three are changed in place: `position`, and `lastTarget`, which becomes `target`.
 */
export function followPoint(position, lastTarget, target, dt, tauS) {
  if (!(dt > 0)) return;
  const behindS = FRAME_S / (Math.exp(FRAME_S / tauS) - 1);
  const keep = Math.exp(-dt / tauS);
  for (const axis of ['x', 'y', 'z']) {
    const lag = (target[axis] - lastTarget[axis]) / dt * behindS;
    position[axis] = target[axis] - lag + (position[axis] - lastTarget[axis] + lag) * keep;
    lastTarget[axis] = target[axis];
  }
}
