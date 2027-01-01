/**
 * Follow a moving point with a delay of `tauS`. Easing a share of the way in
 * each picture falls further behind in short pictures than in long ones, so
 * at an uneven frame rate the tank seems to jerk back and forth. This goes by
 * how the target moved in between, and comes out the same at every frame rate.
 *
 * All three are changed in place: `position`, and `lastTarget`, which becomes `target`.
 */
export function followPoint(position, lastTarget, target, dt, tauS) {
  if (!(dt > 0)) return;
  const keep = Math.exp(-dt / tauS);
  for (const axis of ['x', 'y', 'z']) {
    const lag = (target[axis] - lastTarget[axis]) / dt * tauS;
    position[axis] = target[axis] - lag + (position[axis] - lastTarget[axis] + lag) * keep;
    lastTarget[axis] = target[axis];
  }
}
