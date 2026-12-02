/**
 * Swords mode (client gameModes.swords, bundle 1-7-1): "Kill 'em all. With swords."
 *   playersSpawnWithNoGun + disableAllWeaponSpawns + hideWeaponUI (+ movementSpeedMod 1.5 officially).
 * Everyone carries only the sword; no weapon pickups. We deliberately keep DEATHMATCH movement
 * instead of official's 1.5x (players know it). The client takes its speed from the wire fields
 * (maxSprintSpeed 118 / maxMoveSpeed 121), so those must carry the deathmatch values.
 *
 * Usage:  node scripts/test_swords_mode.js
 */
'use strict';

process.env.EVIO_ADMIN = '0';
process.env.EVIO_CLICK_TO_PLAY = '0';

const srv = require('../local_ws_server');
const bpw = require('../physics_world');
const S = require('../settings');
const { computeWeaponStats, DEFAULT_ABILITY_BUILD } = require('../ability_stats');

let pass = 0, fail = 0;
function ok(desc, cond, detail = '') {
  if (cond) { console.log(`  ✓ ${desc}`); pass++; }
  else { console.error(`  ✗ ${desc}${detail ? ' — ' + detail : ''}`); fail++; }
}
const near = (a, b) => Math.abs(a - b) < 1e-12;
const ops135 = (b) => { const o = []; for (let i = 0; i < b.length; i++) if (b[i] === 135 && typeof b[i + 1] === 'number' && b[i + 1] >= 0) o.push(b[i + 1]); return o; };
const op = (b, o) => { const i = b.indexOf(o); return i >= 0 ? b[i + 1] : undefined; };
const base = computeWeaponStats(DEFAULT_ABILITY_BUILD, 1);

(async () => {
  await bpw.ready;

  S.set('gameMode', 'swords', 'test');
  console.log('\n── everyone carries only the sword ──');
  const p = srv.createPlayerSimState({}, 's');
  p.weaponList = [9, 262]; p.equippedWeaponId = 9; p._ammoGunId = 9;
  ok('the loadout becomes the sword alone', srv.enforceModeLoadout(p) === true && p.weaponList.join() === '262' && p.equippedWeaponId === 262,
    `${p.weaponList.join()} eq ${p.equippedWeaponId}`);
  ok('no weapon pickups', srv.modeDisablesWeaponSpawns() === true);

  console.log('\n── deathmatch movement, not official\'s 1.5x ──');
  {
    const st = p._ps.Qz8l93a;
    ok('the mode has no speed modifier', srv.modeMovementSpeedMod() === 1);
    srv.enforceModeSpeed(p);
    ok('walk and sprint cap stay at the deathmatch values', near(st.Q6o3kdb, base.Q6o3kdb) && near(st.Q8i9f3s, base.Q8i9f3s),
      `${st.Q6o3kdb} / ${st.Q8i9f3s}`);
  }

  console.log('\n── packets ──');
  {
    const body = srv.buildFirstSpawnBody({ tick: 1, playerId: 'j', weaponId: 9, spawn: { x: 0, y: 0, z: 0, yaw: 0 } });
    ok('join body: only the sword slot', ops135(body).join() === '262', ops135(body).join());
    const i127 = body.indexOf(127);
    ok('equipped (127) = the sword', i127 >= 0 && body[i127 + 1] === 262, String(body[i127 + 1]));
    const pkt = srv.buildStatePacket({ tick: 1, playerId: 'j', weaponId: 9, spawn: { x: 0, y: 0, z: 0, yaw: 0 } });
    ok('join packet: only the sword slot', ops135(pkt[2]).join() === '262', ops135(pkt[2]).join());
    const d = srv.buildLoadoutDelta({ playerId: 'j', weaponId: 9, equippedWeaponId: 262 });
    const removes = []; for (let i = 0; i < d.length; i++) if (d[i] === 135 && d[i + 1] === -1) removes.push(d[i + 2]);
    ok('loadout delta: no primary, and removes it', !ops135(d).includes(9) && removes.includes(9), `${ops135(d).join()} rm ${removes}`);
    ok('join body: walk 121 and sprint 118 are the deathmatch values', near(op(body, 121), base.Q6o3kdb) && near(op(body, 118), base.Q8i9f3s), `${op(body, 121)} / ${op(body, 118)}`);
    ok('join packet: the same', near(op(pkt[2], 121), base.Q6o3kdb) && near(op(pkt[2], 118), base.Q8i9f3s));
    ok('loadout delta: the same', near(op(d, 121), base.Q6o3kdb) && near(op(d, 118), base.Q8i9f3s), `${op(d, 121)} / ${op(d, 118)}`);
  }

  console.log('\n── survives a death ──');
  {
    p.healthPoints = 0; p.deathStateTimer = 1;
    const sessions = new Map([['s', { sessionId: 's', accepted: true, playerState: p }]]);
    for (let i = 0; i < 80 && p.deathStateTimer > 0; i++) srv.processDeathRespawn(sessions);
    ok('respawned with the sword only, on deathmatch movement', p.deathStateTimer === 0 && p.weaponList.join() === '262' && near(p._ps.Qz8l93a.Q6o3kdb, base.Q6o3kdb),
      `${p.weaponList.join()} walk ${p._ps.Qz8l93a.Q6o3kdb}`);
  }

  console.log(`\n${pass + fail} assertions: ${pass} passed, ${fail} failed`);
  S.set('gameMode', 'deathmatch', 'test');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
