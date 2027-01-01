/**
 * All that decides how a tank moves next, for the player who drives it. With
 * this, following the same inputs ends in the same place as at the authority.
 * The rounded pose that everyone gets is off by centimeters after each answer.
 */
const PARTS = [
  ['pos', ['x', 'y', 'z']],
  [null, ['yaw', 'speed', 'verticalSpeed', 'yawRate', 'visualPitch', 'visualRoll', 'turretYaw', 'gunPitch', 'bloomF',
    'suspensionAimPitch', '_prevSpeed', '_spool', '_fanYield', '_perch', '_swayEst']],
  ['_spring', ['pitch', 'roll', 'pitchV', 'rollV', 'recoilVX', 'recoilVZ']],
  ['_terr', ['pitch', 'roll']],
  ['_susp', ['p', 'r', 'pv', 'rv']],
  ['_ride', ['y', 'v', 'supportY', 'groundV', 'airTime']],
];
const LENGTH = PARTS.reduce((sum, [, keys]) => sum + keys.length, 1);

export function captureMotion(state) {
  const values = [state.grounded ? 1 : 0];
  for (const [part, keys] of PARTS) {
    const from = part ? state[part] : state;
    for (const key of keys) values.push(Number.isFinite(from[key]) ? Math.round(from[key] * 1e5) / 1e5 : null);
  }
  return values;
}

/** Returns false when this is not what `captureMotion` gave. */
export function restoreMotion(state, values) {
  if (!Array.isArray(values) || values.length !== LENGTH) return false;
  state.grounded = state._ride.grounded = values[0] === 1;
  let index = 1;
  for (const [part, keys] of PARTS) {
    const to = part ? state[part] : state;
    for (const key of keys) { const value = values[index++]; to[key] = value ?? NaN; }
  }
  // The ground is looked up again.
  state._sup.x = NaN;
  return true;
}
