/**
 * How far to push one hull out of another. Hulls are capsules along their
 * length. Returns null when they don't touch.
 */
export function hullContact(pos, yaw, dims, otherPos, otherYaw, otherDims) {
  const halfW = dims.widthM * 0.5;
  const mySeg = Math.max(dims.hullLengthM * 0.5 - halfW, 0);
  const otherHalfW = otherDims.widthM * 0.5;
  const otherSeg = Math.max(otherDims.hullLengthM * 0.5 - otherHalfW, 0);
  const minDistance = halfW + otherHalfW;
  const dx = pos.x - otherPos.x;
  const dz = pos.z - otherPos.z;
  const outer = mySeg + otherSeg + minDistance;
  if (dx * dx + dz * dz > outer * outer) return null;
  const fx = Math.sin(yaw);
  const fz = Math.cos(yaw);
  const ofx = Math.sin(otherYaw);
  const ofz = Math.cos(otherYaw);
  const parallel = fx * ofx + fz * ofz;
  const alongSelf = dx * fx + dz * fz;
  const alongOther = dx * ofx + dz * ofz;
  const denom = 1 - parallel * parallel;
  let selfT = denom > 1e-6 ? (parallel * alongOther - alongSelf) / denom : -alongSelf;
  selfT = Math.max(-mySeg, Math.min(mySeg, selfT));
  let otherT = alongOther + parallel * selfT;
  otherT = Math.max(-otherSeg, Math.min(otherSeg, otherT));
  selfT = Math.max(-mySeg, Math.min(mySeg, parallel * otherT - alongSelf));
  const wx = dx + fx * selfT - ofx * otherT;
  const wz = dz + fz * selfT - ofz * otherT;
  const distanceSq = wx * wx + wz * wz;
  if (distanceSq >= minDistance * minDistance) return null;
  const distance = Math.sqrt(Math.max(distanceSq, 1e-8));
  const isApart = distance > 1e-4;
  return {
    nx: isApart ? wx / distance : fz,
    nz: isApart ? wz / distance : -fx,
    push: minDistance - distance,
    isApart,
  };
}
