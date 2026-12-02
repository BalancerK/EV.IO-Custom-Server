/**
 * Swords mode (client gameModes.swords, bundle 1-7-1): "Kill 'em all. With swords."
 *   playersSpawnWithNoGun + disableAllWeaponSpawns + hideWeaponUI + movementSpeedMod 1.5.
 * Everyone carries only the sword; no weapon pickups; walk speed and sprint cap x1.5, which the
 * client applies in PlayerAttributes.create — so the server's stats must match or every step desyncs.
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
const base = computeWeaponStats(DEFAULT_ABILITY_BUILD, 1);

(async () => {
  await bpw.ready;

  console.log('\n── deathmatch is unaffected ──');
  S.set('gameMode', 'deathmatch', 'test');
  {
    const p = srv.createPlayerSimState({}, 'd');
    ok('speed modifier 1', srv.modeMovementSpeedMod() === 1);
    ok('enforceModeSpeed does nothing', srv.enforceModeSpeed(p) === false);
  }

  S.set('gameMode', 'swords', 'test');
  console.log('\n── everyone carries only the sword ──');
  const p = srv.createPlayerSimState({}, 's');
  p.weaponList = [9, 262]; p.equippedWeaponId = 9; p._ammoGunId = 9;
  ok('the loadout becomes the sword alone', srv.enforceModeLoadout(p) === true && p.weaponList.join() === '262' && p.equippedWeaponId === 262,
    `${p.weaponList.join()} eq ${p.equippedWeaponId}`);
  ok('no weapon pickups', srv.modeDisablesWeaponSpawns() === true);

  console.log('\n── walk speed and sprint cap x1.5 (client PlayerAttributes.create) ──');
  {
    const st = p._ps.Qz8l93a;
    const w0 = st.Q6o3kdb, s0 = st.Q8i9f3s;
    srv.enforceModeSpeed(p);
    ok('walk x1.5', near(st.Q6o3kdb, w0 * 1.5), `${w0} -> ${st.Q6o3kdb}`);
    ok('sprint cap x1.5', near(st.Q8i9f3s, s0 * 1.5), `${s0} -> ${st.Q8i9f3s}`);
    ok('and not again on the next tick', srv.enforceModeSpeed(p) === false && near(st.Q6o3kdb, w0 * 1.5));
    ok('the marker is not enumerable (never leaks into the stats)', !Object.keys(st).includes('__speedMod'));
    S.set('gameMode', 'deathmatch', 'test');
    srv.enforceModeSpeed(p);
    ok('switching back to deathmatch restores the speed', near(st.Q6o3kdb, w0) && near(st.Q8i9f3s, s0), `${st.Q6o3kdb}`);
    S.set('gameMode', 'swords', 'test');
    srv.enforceModeSpeed(p);
  }

  console.log('\n── stats rebuilt in the mode (loadout change) are x1.5 exactly once ──');
  {
    const p2 = srv.createPlayerSimState({}, 's2');
    const sess = { sessionId: 's2', abilitySeed: DEFAULT_ABILITY_BUILD.slice(), playerState: p2 };
    if (typeof srv.handleLoadoutRpc === 'function') {
      srv.handleLoadoutRpc(sess, p2, ['7', DEFAULT_ABILITY_BUILD.slice()]);
    } else {
      Object.assign(p2._ps.Qz8l93a, computeWeaponStats(DEFAULT_ABILITY_BUILD, 1.5));
      Object.defineProperty(p2._ps.Qz8l93a, '__speedMod', { value: 1.5, writable: true, configurable: true, enumerable: false });
    }
    srv.enforceModeSpeed(p2);
    ok('walk = base x1.5 (not x2.25)', near(p2._ps.Qz8l93a.Q6o3kdb, base.Q6o3kdb * 1.5), String(p2._ps.Qz8l93a.Q6o3kdb));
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
    // The client's speed comes from these fields (attributes.maxSprintSpeed 118 / maxMoveSpeed 121),
    // not from its own mode table: without them it walks at 1x while the server runs 1.5x.
    const op = (b, o) => { const i = b.indexOf(o); return i >= 0 ? b[i + 1] : undefined; };
    ok('join body: walk 121 and sprint 118 are x1.5', near(op(body, 121), base.Q6o3kdb * 1.5) && near(op(body, 118), base.Q8i9f3s * 1.5), `${op(body, 121)} / ${op(body, 118)}`);
    ok('join packet: the same', near(op(pkt[2], 121), base.Q6o3kdb * 1.5) && near(op(pkt[2], 118), base.Q8i9f3s * 1.5));
    ok('loadout delta: the same', near(op(d, 121), base.Q6o3kdb * 1.5) && near(op(d, 118), base.Q8i9f3s * 1.5), `${op(d, 121)} / ${op(d, 118)}`);
    S.set('gameMode', 'deathmatch', 'test');
    const dm = srv.buildFirstSpawnBody({ tick: 1, playerId: 'j', weaponId: 9, spawn: { x: 0, y: 0, z: 0, yaw: 0 } });
    ok('deathmatch join body keeps 1x speed', near(op(dm, 121), base.Q6o3kdb) && near(op(dm, 118), base.Q8i9f3s), `${op(dm, 121)} / ${op(dm, 118)}`);
    S.set('gameMode', 'swords', 'test');
  }

  console.log('\n── survives a death ──');
  {
    p.healthPoints = 0; p.deathStateTimer = 1;
    const sessions = new Map([['s', { sessionId: 's', accepted: true, playerState: p }]]);
    for (let i = 0; i < 80 && p.deathStateTimer > 0; i++) srv.processDeathRespawn(sessions);
    ok('respawned with the sword only, speed still x1.5', p.deathStateTimer === 0 && p.weaponList.join() === '262' && p._ps.Qz8l93a.__speedMod === 1.5,
      `${p.weaponList.join()} mod ${p._ps.Qz8l93a.__speedMod}`);
  }

  console.log(`\n${pass + fail} assertions: ${pass} passed, ${fail} failed`);
  S.set('gameMode', 'deathmatch', 'test');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
