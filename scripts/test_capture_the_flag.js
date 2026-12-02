/**
 * Capture the Flag:
 *   - flags start on the map's stands (Checkpoint: team 1 at (-79,-5.7,28), team 2 at (79,-5.7,-28),
 *     as an official room showed), "carried by" null, at base true
 *   - touch the enemy flag -> carry it (weapon 523, no switching); die -> it drops where you fell
 *   - a dropped flag goes home after 600 ticks, or when its own team touches it
 *   - enemy flag to your stand while yours is home -> team flags + 1 (294), player captures (225)
 *   - flagsToWin ends the round; the wire carries 328-343 after 308, 294 in team scores
 *
 * Usage:  node scripts/test_capture_the_flag.js
 */
'use strict';
process.env.EVIO_ADMIN = '0';
process.env.EVIO_CLICK_TO_PLAY = '0';
process.env.EVIO_NO_PERSIST = '1';

const srv = require('../local_ws_server');
const bpw = require('../physics_world');
const ml = require('../map_loader');
const S = require('../settings');

let pass = 0, fail = 0;
function ok(desc, cond, detail = '') {
  if (cond) { console.log(`  ✓ ${desc}`); pass++; }
  else { console.error(`  ✗ ${desc}${detail ? ' — ' + detail : ''}`); fail++; }
}
const mk = (sid) => { const p = srv.createPlayerSimState({ x: 0, y: 0, z: 0 }, sid); p.healthPoints = 1; p.armorPoints = 0; p.deathStateTimer = 0; p._ownerSid = sid; p.weaponList = [4, 262]; p.equippedWeaponId = 4; p._ammoGunId = 4; if (p._ps) p._ps.Qalaptp = -1; return p; };
const sess = (sid, team) => ({ sessionId: sid, playerId: sid, accepted: true, isBot: false, playerState: mk(sid), weaponId: 4, teamId: team, _tdmTeam: true });
const at = (s, pt) => { s.playerState.position.x = pt.x; s.playerState.position.y = pt.y; s.playerState.position.z = pt.z; };

(async () => {
  await bpw.ready;
  // load Checkpoint, which has real flag stands
  const loaded = await ml.loadMap('Checkpoint');
  bpw.setActiveWorld({ world: loaded.world, spawns: loaded.spawns, teleporters: loaded.teleporters, navmesh: loaded.navmesh,
    pickupPoints: loaded.pickupPoints, objectivePoints: loaded.objectivePoints, vertices: loaded.vertices, indices: loaded.indices,
    groupIds: loaded.groupIds, name: loaded.map.title });
  ok('the map keeps its two flag stands', (bpw.objectivePoints || []).length === 2, JSON.stringify(bpw.objectivePoints));

  S.set('gameMode', 'capture_the_flag', 'test');
  const m = new Map();
  const a = sess('a', 1), a2 = sess('a2', 1), b = sess('b', 2);
  for (const x of [a, a2, b]) m.set(x.sessionId, x);
  srv._live.sessions = m;
  srv.match.gameMode = 0; srv.match.timer = 4000; srv.match.mapGeneration = (srv.match.mapGeneration || 1) + 1;
  srv.resetCtf();
  const st = srv.ctfStands();
  ok('flags start on the stands, as official (team 1 (-79,-5.7,28), team 2 (79,-5.7,-28))',
    Math.abs(st[1].x + 79) < 0.1 && Math.abs(st[1].y + 5.7) < 0.1 && Math.abs(st[1].z - 28) < 0.1 && Math.abs(st[2].x - 79) < 0.1,
    JSON.stringify(st));
  ok('at base, carried by nobody', srv.match.ctf[1].home && srv.match.ctf[2].home && srv.match.ctf[1].carrier === null);

  console.log('\n── take, drop, return ──');
  at(a, st[2]);
  srv.tickCtf(m);
  ok('touching the enemy flag picks it up', srv.match.ctf[2].carrier === 'a' && a.playerState._ctfCarrying === 2);
  ok('the carrier holds the flag (523)', a.playerState.equippedWeaponId === 523);
  srv.processWeaponSwitch(a.playerState, new Set(), new Set([12]));
  ok('and cannot switch weapons', a.playerState.equippedWeaponId === 523);
  a.playerState.position.x += 10; srv.tickCtf(m);
  ok('the flag follows its carrier', Math.abs(srv.match.ctf[2].x - a.playerState.position.x) < 0.01);
  a.playerState.healthPoints = 0; a.playerState.deathStateTimer = 1;
  srv.tickCtf(m);
  ok('the carrier dies -> the flag drops where they fell', srv.match.ctf[2].carrier === null && !srv.match.ctf[2].home
    && Math.abs(srv.match.ctf[2].x - a.playerState.position.x) < 0.01 && a.playerState.equippedWeaponId !== 523);
  at(b, srv.match.ctf[2]);
  srv.tickCtf(m);
  ok('its own team touching it sends it home', srv.match.ctf[2].home && Math.abs(srv.match.ctf[2].x - st[2].x) < 0.01);
  // drop again and let it time out
  a.playerState.healthPoints = 1; a.playerState.deathStateTimer = 0; at(a, st[2]); at(b, { x: 0, y: -50, z: 0 });
  srv.tickCtf(m); a.playerState.position.x += 20; a.playerState.healthPoints = 0; a.playerState.deathStateTimer = 1; srv.tickCtf(m);
  for (let i = 0; i < 598; i++) srv.tickCtf(m);
  ok('a dropped flag is not home yet before 600 ticks', !srv.match.ctf[2].home);
  for (let i = 0; i < 3; i++) srv.tickCtf(m);
  ok('...and goes home after 600 ticks', srv.match.ctf[2].home);

  console.log('\n── capture ──');
  a.playerState.healthPoints = 1; a.playerState.deathStateTimer = 0; at(a, st[2]); srv.tickCtf(m);
  at(a, st[1]); srv.tickCtf(m);
  ok('enemy flag to your stand (yours home) -> +1 team flags', srv.teamScore(1).flags === 1, JSON.stringify(srv.teamScore(1)));
  ok('the capturer is credited', (a.playerState.flagCaptures | 0) === 1);
  ok('the enemy flag goes home, the carrier gets their weapon back', srv.match.ctf[2].home && a.playerState.equippedWeaponId === 4);
  // no capture while your own flag is away
  at(b, st[1]); srv.tickCtf(m);   // b takes team 1's flag
  at(a, st[2]); srv.tickCtf(m); at(a, st[1]); srv.tickCtf(m);
  ok('no capture while your own flag is not home', srv.teamScore(1).flags === 1, JSON.stringify(srv.teamScore(1)));

  console.log('\n── win and wire ──');
  srv.teamScore(1).flags = S.get('ctfFlagsToWin') - 1;
  b.playerState.healthPoints = 0; b.playerState.deathStateTimer = 1; srv.tickCtf(m);   // b drops team 1's flag
  at(a2, srv.match.ctf[1]); srv.tickCtf(m);                                             // a2 returns it
  at(a, st[1]); srv.tickCtf(m);
  ok('the flags target ends the round', srv.teamScore(1).flags === S.get('ctfFlagsToWin') && srv.match.timer <= 0, `${srv.teamScore(1).flags} timer ${srv.match.timer}`);
  srv.match.timer = 4000;
  const body = srv.buildTickBody('a', 100, a.playerState, null, null);
  const i280 = body.lastIndexOf(280), i328 = body.indexOf(328, i280);
  ok('flag fields 328.. ride after 280 (after 298)', i328 > body.indexOf(298, i280) && body[i328 + 1] === srv.match.ctf[1].x);
  ok('carriers and at-base flags are sent', body.indexOf(334, i328) > 0 && body.indexOf(336, i328) > 0 && body.indexOf(343, i328) > 0);
  ok('team scores carry flags (294)', body.indexOf(294, body.indexOf(296, i280)) > 0);

  console.log(`\n${pass + fail} assertions: ${pass} passed, ${fail} failed`);
  S.set('gameMode', 'deathmatch', 'test');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
