import assert from 'node:assert/strict';
import { followPoint } from './follow.js';

// A tank at 15 m/s, seen in very uneven pictures.
const camera = { x: 0, y: 0, z: 0 };
const last = { x: 0, y: 0, z: 0 };
let timeS = 0;
let random = 3;
const distances = [];
while (timeS < 4) {
  random = (random * 16807) % 2147483647;
  const dt = [1 / 60, 1 / 30, 1 / 20, 1 / 15][random % 4];
  timeS += dt;
  const tank = { x: 0, y: 0, z: 15 * timeS };
  followPoint(camera, last, tank, dt, 0.1);
  if (timeS > 1.5) distances.push(tank.z - camera.z);
}
assert.ok(Math.max(...distances) - Math.min(...distances) < 0.001, 'the camera stays at the same distance from a steady tank');

// The same drive the way the game eases, at a steady 60 pictures a second.
let eased = 0;
let tankZ = 0;
for (let picture = 0; picture < 240; picture++) { tankZ += 15 / 60; eased += (tankZ - eased) * (1 - Math.exp(-1 / 60 / 0.1)); }
assert.ok(Math.abs(distances[0] - (tankZ - eased)) < 0.001, 'which is where it is at 60 pictures a second');

const before = { ...camera };
followPoint(camera, last, { x: 9, y: 9, z: 9 }, 0, 0.1);
assert.deepEqual(camera, before, 'nothing moves while no time passes');
console.log('follow.selftest: the camera keeps its distance at every frame rate');
