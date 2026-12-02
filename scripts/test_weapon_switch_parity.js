/**
 * Weapon keys and next/previous switching, exactly as the client's own sim does it (bundle 1-7-1).
 *
 *   - the primary key (action 12) cycles only carried weapons flagged primaryWeapon (Auto Rifle,
 *     Hand Cannon, Laser, Burst Rifle, Sweeper) — it used to cycle onto picked-up specials;
 *   - next/previous (actions 10/11) act while HELD, not while examining, stepping through carried
 *     weapons that have ammo or clip in ascending weapon-id order, wrapping;
 *   - a switch needs the target carried, not equipped, and with ammo or clip.
 *
 * Usage:  node scripts/test_weapon_switch_parity.js
 */
'use strict';

process.env.EVIO_ADMIN = '0';
process.env.EVIO_CLICK_TO_PLAY = '0';

const srv = require('../local_ws_server');
const bpw = require('../physics_world');

let pass = 0, fail = 0;
function ok(desc, cond, detail = '') {
  if (cond) { console.log(`  ✓ ${desc}`); pass++; }
  else { console.error(`  ✗ ${desc}${detail ? ' — ' + detail : ''}`); fail++; }
}

// weapons: Laser 9 (primary), Shotgun 7 / Desert Eagle 281 (picked-up specials), Sword 262
const player = (list, equipped, extra = {}) => {
  const p = srv.createPlayerSimState({}, 'w');
  p.weaponList = list.slice();
  p.equippedWeaponId = equipped; p._ammoGunId = equipped; p.gunAmmo = 10;
  p.pickupAmmo = {}; p._pickupMagAmmo = {};
  Object.assign(p, extra);
  return p;
};
const press = (p, a) => srv.processWeaponSwitch(p, new Set(), new Set([a]));
const hold = (p, a) => srv.processWeaponSwitch(p, new Set([a]), new Set());

(async () => {
  await bpw.ready;

  console.log('\n── the primary key never selects a picked-up special ──');
  {
    const p = player([9, 7, 281, 262], 262);
    press(p, 12);
    ok('from the sword it goes to the primary (Laser)', p.equippedWeaponId === 9, String(p.equippedWeaponId));
    press(p, 12);
    ok('pressed again with one primary carried, it stays on the Laser', p.equippedWeaponId === 9, String(p.equippedWeaponId));
  }
  {
    const p = player([9, 5, 7, 262], 9, { pickupAmmo: { 5: 20, 7: 8 } });
    press(p, 12);
    ok('with two primaries (Laser + a picked-up Hand Cannon) it alternates between them', p.equippedWeaponId === 5, String(p.equippedWeaponId));
    press(p, 12);
    ok('...and back', p.equippedWeaponId === 9, String(p.equippedWeaponId));
  }

  console.log('\n── next/previous follow ascending weapon id ──');
  {
    const p = player([9, 7, 281, 262], 9, { pickupAmmo: { 7: 8, 281: 14 } });
    hold(p, 10);
    ok('next from the Laser (9) is the Sword (262), not the Shotgun (7)', p.equippedWeaponId === 262, String(p.equippedWeaponId));
    hold(p, 10);
    ok('next from the Sword is the Desert Eagle (281)', p.equippedWeaponId === 281, String(p.equippedWeaponId));
    hold(p, 10);
    ok('next wraps to the Shotgun (7)', p.equippedWeaponId === 7, String(p.equippedWeaponId));
    hold(p, 11);
    ok('previous from the Shotgun wraps to the Desert Eagle', p.equippedWeaponId === 281, String(p.equippedWeaponId));
  }

  console.log('\n── empty weapons are skipped, and cannot be selected ──');
  {
    const p = player([9, 7, 281, 262], 262, { pickupAmmo: { 7: 8, 281: 0 }, _pickupMagAmmo: { 281: 0 } });
    hold(p, 10);
    ok('next from the Sword skips the empty Desert Eagle', p.equippedWeaponId === 7, String(p.equippedWeaponId));
    press(p, 35);
    ok('its own key does not select it either', p.equippedWeaponId === 7, String(p.equippedWeaponId));
  }

  console.log('\n── next/previous need the key held, and do nothing while examining ──');
  {
    const p = player([9, 7, 262], 9, { pickupAmmo: { 7: 8 } });
    press(p, 10);
    ok('a press without the key held does not switch', p.equippedWeaponId === 9, String(p.equippedWeaponId));
    p.isExamining = true;
    hold(p, 10);
    ok('held while examining does not switch', p.equippedWeaponId === 9, String(p.equippedWeaponId));
  }

  console.log('\n── a weapon key selects its weapon ──');
  {
    const p = player([9, 7, 262], 9, { pickupAmmo: { 7: 8 } });
    press(p, 13);
    ok('the Shotgun key selects the Shotgun', p.equippedWeaponId === 7, String(p.equippedWeaponId));
    press(p, 33);
    ok('the Sword key selects the Sword', p.equippedWeaponId === 262, String(p.equippedWeaponId));
  }

  console.log(`\n${pass + fail} assertions: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
