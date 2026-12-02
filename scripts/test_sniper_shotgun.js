/**
 * Sniper Shotgun mode (client gameModes.sniper_shotgun, bundle 1-7-1):
 *   playersSpawnWithNoGun + spawnWithInfAmmoWeapons [Sniper 6, Shotgun 7] + disableAllWeaponSpawns.
 * Everyone carries Sniper, Shotgun and the sword, infinite reserve, equipped on the Sniper (the
 * first non-sword weapon in ascending id); no weapon pickups exist.
 *
 * Usage:  node scripts/test_sniper_shotgun.js
 */
'use strict';

process.env.EVIO_ADMIN = '0';
process.env.EVIO_CLICK_TO_PLAY = '0';

const srv = require('../local_ws_server');
const bpw = require('../physics_world');
const S = require('../settings');

let pass = 0, fail = 0;
function ok(desc, cond, detail = '') {
  if (cond) { console.log(`  ✓ ${desc}`); pass++; }
  else { console.error(`  ✗ ${desc}${detail ? ' — ' + detail : ''}`); fail++; }
}
const ops135 = (b) => { const o = []; for (let i = 0; i < b.length; i++) if (b[i] === 135 && typeof b[i + 1] === 'number' && b[i + 1] >= 0) o.push(b[i + 1]); return o; };

(async () => {
  await bpw.ready;

  console.log('\n── deathmatch is unaffected ──');
  {
    S.set('gameMode', 'deathmatch', 'test');
    const p = srv.createPlayerSimState({}, 'd'); p.weaponList = [4, 262]; p.equippedWeaponId = 4;
    ok('no mode loadout', srv.modeLoadoutDef() === null && srv.enforceModeLoadout(p) === false && p.weaponList.join() === '4,262');
    ok('pickups stay on', srv.modeDisablesWeaponSpawns() === false);
  }

  S.set('gameMode', 'sniper_shotgun', 'test');
  console.log('\n── a player is put on Sniper + Shotgun + sword, equipped on the Sniper ──');
  const p = srv.createPlayerSimState({}, 's');
  p.weaponList = [9, 262]; p.equippedWeaponId = 9; p._ammoGunId = 9;
  ok('the loadout is replaced', srv.enforceModeLoadout(p) === true && p.weaponList.join() === '6,7,262', p.weaponList.join());
  ok('the Sniper is equipped (first non-sword weapon, ascending)', p.equippedWeaponId === 6 && p._ammoGunId === 6);
  ok('with a full Sniper clip', p.gunAmmo > 0, String(p.gunAmmo));
  ok('and nothing changes on the next call', srv.enforceModeLoadout(p) === false);
  const ammo = (nid) => srv.weaponSlotAmmo ? srv.weaponSlotAmmo(p, nid) : null;
  if (srv.weaponSlotAmmo) ok('both guns have infinite reserve', ammo(6).reserve > 999 && ammo(7).reserve > 999, JSON.stringify([ammo(6), ammo(7)]));

  console.log('\n── each gun keeps its own magazine across a switch, as the client does ──');
  {
    p.gunAmmo = 2;                                                     // two Sniper rounds left
    srv.processWeaponSwitch(p, new Set(), new Set([13]));              // Shotgun key
    srv.preTickFire(p, []);                                            // the magazine follows the switch
    const shotgunMag = p.gunAmmo;
    ok('switching to the Shotgun gives the Shotgun its clip', p.equippedWeaponId === 7 && shotgunMag > 0, `eq ${p.equippedWeaponId} mag ${shotgunMag}`);
    srv.processWeaponSwitch(p, new Set(), new Set([14]));              // Sniper key
    srv.preTickFire(p, []);
    ok('switching back, the Sniper still has its 2 rounds (no free refill)', p.equippedWeaponId === 6 && p.gunAmmo === 2, `eq ${p.equippedWeaponId} mag ${p.gunAmmo}`);
  }

  console.log('\n── no weapon pickups ──');
  ok('weapon spawns are disabled', srv.modeDisablesWeaponSpawns() === true);

  console.log('\n── the join packet already carries the mode weapons ──');
  {
    const body = srv.buildFirstSpawnBody({ tick: 1, playerId: 'j', weaponId: 9, spawn: { x: 0, y: 0, z: 0, yaw: 0 } });
    const slots = ops135(body);
    ok('slots: Sniper, Shotgun, sword — no loadout gun', slots.join() === '6,7,262', slots.join());
    const i127 = body.indexOf(127);
    ok('equipped (127) = the Sniper', i127 >= 0 && body[i127 + 1] === 6, String(body[i127 + 1]));
    // The actual join packet is built by buildStatePacket, which used state_builder's own body
    // builder — it must carry the mode weapons too, or every joiner gets their loadout gun.
    const pkt = srv.buildStatePacket({ tick: 1, playerId: 'j', weaponId: 9, spawn: { x: 0, y: 0, z: 0, yaw: 0 } });
    ok('the join packet (buildStatePacket) has the same slots', ops135(pkt[2]).join() === '6,7,262', ops135(pkt[2]).join());
    // The client re-sends its primary on join and on every loadout change; the delta that answers it
    // must not hand the loadout gun back (it showed in the weapon bar, unequipable) — and removes it.
    const d = srv.buildLoadoutDelta({ playerId: 'j', weaponId: 9, equippedWeaponId: 6 });
    const removes = []; for (let i = 0; i < d.length; i++) if (d[i] === 135 && d[i + 1] === -1) removes.push(d[i + 2]);
    ok('a loadout delta grants no primary slot', !ops135(d).includes(9), ops135(d).join());
    ok('and removes one the client may already hold', removes.includes(9), JSON.stringify(removes));
  }

  console.log('\n── the set survives a death ──');
  {
    p.healthPoints = 0; p.deathStateTimer = 1;
    const sessions = new Map([['s', { sessionId: 's', accepted: true, playerState: p }]]);
    for (let i = 0; i < 80 && p.deathStateTimer > 0; i++) srv.processDeathRespawn(sessions);
    ok('respawned with Sniper + Shotgun + sword, on the Sniper', p.deathStateTimer === 0 && p.weaponList.join() === '6,7,262' && p.equippedWeaponId === 6,
      `${p.weaponList.join()} eq ${p.equippedWeaponId}`);
  }

  console.log(`\n${pass + fail} assertions: ${pass} passed, ${fail} failed`);
  S.set('gameMode', 'deathmatch', 'test');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
