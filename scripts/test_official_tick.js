/**
 * test_official_tick.js — the order and rules inside one player tick that official servers use, taken from the
 * client's PlayerState.tick (1-7-1) and recorded official sessions:
 *   - stamina refills BEFORE the movement decides on sprinting;
 *   - a slide started the moment of landing gets no speed boost (two ticks on the ground are needed);
 *   - the teleport's cost and refusals (getEnergyCostForPlayer, playerCanUseAbility).
 *
 * Usage:  node scripts/test_official_tick.js
 */
'use strict';

const phys = require('../physics_extracted');

let pass = 0, fail = 0;
function ok(desc, cond, detail = '') {
  if (cond) { console.log(`  ✓ ${desc}`); pass++; }
  else { console.error(`  ✗ ${desc}${detail ? ' — ' + detail : ''}`); fail++; }
}

// one big floor, top at y = 0
const S = 200;
const vertices = new Float32Array([-S, 0, -S, -S, 0, S, S, 0, S, S, 0, -S]);
const indices = new Uint32Array([0, 1, 2, 0, 2, 3]);
const world = phys.buildPhysicsWorld(phys.classifyGeometry(vertices, indices, null), 100);
const settings = phys.makeGameSettings();
const player = (y = 0.05) => {
  const ps = phys.createPlayerState('p', { x: 0, y, z: 0 }, 0);
  if (world.Q5sqd2w) world.Q5sqd2w('p');
  return ps;
};
let tick = 1000;
const step = (ps, held = [], pressed = []) => {
  tick++;
  const s = { Qa7phk3: { p: ps }, Qbu40n9: 0 };
  world.Qcw4fab([s, s], 0, 'p');
  phys.tickMovement(settings, ps, phys.makeRawFrames([{ held: new Set(held), pressed: new Set(pressed) }]), world,
    { Qbu40n9: 0, Qwhlcfo: tick, Qsvkg5s: settings });
};

console.log('\n── stamina refills before the movement ──');
{
  const ps = player();
  for (let i = 0; i < 10; i++) step(ps);
  ok('the player stands on the floor', ps.Q9t2fit === true, `y=${ps.Qdsukt4.y}`);
  ps.Q2xg3ev = false; ps.Qwhpz0q = 0.147;                // one refill (0.0045) short of the 0.15 a sprint needs
  step(ps, [0, 7]);
  ok('a sprint starts on the tick that reaches 0.15', ps.Q2xg3ev === true, `stamina ${ps.Qwhpz0q}`);
  const before = ps.Qwhpz0q;
  step(ps, [0, 7]);
  ok('no refill while sprinting', ps.Qwhpz0q < before, `${before} -> ${ps.Qwhpz0q}`);
}

console.log('\n── a slide on the moment of landing gets no boost ──');
{
  // the player lands on some tick; slide `wait` ticks later at full speed
  const speedAfter = (wait) => {
    const ps = player(1.2);
    ps.Qyaswvo.set(0, 0, -0.66);
    let landed = 0;
    for (let i = 0; i < 60 && !landed; i++) { step(ps, [0]); if (ps.Q9t2fit) landed = i; }
    for (let i = 0; i < wait; i++) { ps.Qyaswvo.set(0, 0, -0.66); step(ps, [0]); }
    ps.Qyaswvo.set(0, 0, -0.66);
    const boostAt = ps.Qkm4yk4;
    step(ps, [0, 8]);
    return ps.Qkm4yk4 !== boostAt;
  };
  ok('one tick after landing: no boost', speedAfter(0) === false);
  ok('two ticks after landing: boost', speedAfter(1) === true);
}

console.log('\n── the teleport: cost and refusals ──');
{
  const jumped = (change, weapons, cfg) => {
    const ps = player();
    for (let i = 0; i < 5; i++) step(ps);
    ps.Qz8l93a = { ...ps.Qz8l93a, Qkrh1tv: 14, Qn97q6u: 0 };
    ps.Qctsdxd = 0.4; ps.weaponStateArray = [3];
    change(ps);
    const from = ps.Qdsukt4.z; tick++;
    const s = { Qa7phk3: { p: ps }, Qbu40n9: 0 };
    world.Qcw4fab([s, s], 0, 'p');
    const held = ps._crouch ? [8, 9] : [9];
    phys.tickMovement(settings, ps, phys.makeRawFrames([{ held: new Set(held), pressed: new Set([9]) }]), world,
      { Qbu40n9: 0, Qwhlcfo: tick, Qsvkg5s: settings }, cfg, weapons);
    return { moved: Math.abs(ps.Qdsukt4.z - from) > 3, left: +ps.Qctsdxd.toFixed(3) };
  };
  const plain = jumped(() => {});
  ok('three points: a third of the charge', plain.moved && plain.left === 0.067, JSON.stringify(plain));
  ok('not enough charge: refused', !jumped((p) => { p.Qctsdxd = 0.3; }).moved);
  ok("a client's own copy of the build (abilityBuild) counts too", jumped((p) => { p.weaponStateArray = undefined; p.Q3i8qs3 = [3]; }).moved);
  ok('carrying the flag: refused', !jumped((p) => { p.Qwf7j5k = { 523: { Qwhw4u9: 1, Qwhxdz7: 1 } }; }).moved);
  ok('crouching: refused', !jumped((p) => { p._crouch = true; }).moved);
  const w = { dataById: { 1: { noTP: true } } };
  ok('a weapon without teleport: refused', !jumped((p) => { p.Qslw9vf = 1; }, w).moved);
  ok('a fifth of the cost in god mode', jumped((p) => { p.Qlmde40 = true; }).left === 0.333, String(jumped((p) => { p.Qlmde40 = true; }).left));
}

console.log('\n' + '─'.repeat(60));
console.log(`${pass + fail} assertions: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
