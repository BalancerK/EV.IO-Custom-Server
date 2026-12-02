/**
 * settings_ui.js — how the dashboards present settings — stays consistent with the registry:
 *   - nothing inert, debug or protocol is ever shown (tier hidden)
 *   - every shown setting belongs to a known group
 *   - every mode the dashboards offer is a real gameMode choice, and each mode's settings exist
 *   - presets only touch settings that are shown (never hidden/legacy ones like dmgGlobalMult)
 *   - /api/settings carries groups and modes
 *
 * Usage:  node scripts/test_settings_ui.js
 */
'use strict';
process.env.EVIO_ADMIN = '0';
process.env.EVIO_NO_PERSIST = '1';

require('../local_ws_server');
const S = require('../settings');

let pass = 0, fail = 0;
function ok(desc, cond, detail = '') {
  if (cond) { console.log(`  ✓ ${desc}`); pass++; }
  else { console.error(`  ✗ ${desc}${detail ? ' — ' + detail : ''}`); fail++; }
}

const L = S.list();
const byKey = new Map(L.map((s) => [s.key, s]));
const groupIds = new Set(S.UI_GROUPS.map((g) => g.id));

ok('every setting has a tier', L.every((s) => ['basic', 'advanced', 'hidden'].includes(s.tier)));
const leaked = L.filter((s) => (s.inert || s.category === 'Debug' || s.category === 'Protocol') && s.tier !== 'hidden');
ok('no inert / debug / protocol setting is shown', !leaked.length, leaked.map((s) => s.key).join());
const orphan = L.filter((s) => s.tier !== 'hidden' && !groupIds.has(s.group));
ok('every shown setting sits in a known group', !orphan.length, orphan.map((s) => s.key + '@' + s.group).join());
const basic = L.filter((s) => s.tier === 'basic' && !s.modes);
ok('the basic view is short (< 45 general settings)', basic.length < 45, String(basic.length));

const gm = byKey.get('gameMode');
const missing = S.UI_MODES.filter((m) => !gm.choices.includes(m.id));
ok('every offered mode is a gameMode choice', !missing.length, missing.map((m) => m.id).join());
const unlisted = gm.choices.filter((c) => !S.UI_MODES.some((m) => m.id === c));
ok('every gameMode choice has a display name', !unlisted.length, unlisted.join());
ok('team deathmatch has its kills target as a mode setting', (byKey.get('tdmKillsToWin').modes || []).includes('team_deathmatch'));
const surv = L.filter((s) => (s.modes || []).includes('survival'));
ok('survival has its settings as mode settings', surv.length >= 10 && !surv.some((s) => s.key === 'gameMode'), String(surv.length));

for (const p of S.listPresets()) {
  const vals = S.PRESETS[p.id].values;
  const bad = Object.keys(vals).filter((k) => !byKey.has(k) || byKey.get(k).tier === 'hidden');
  ok(`preset "${p.label}" only uses shown settings`, !bad.length, bad.join());
}
ok('presets carry no emoji field', S.listPresets().every((p) => p.emoji === undefined));

// the API route
(async () => {
  const admin = require('../admin_server');
  ok('admin_server loads', !!admin);
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'admin_server.js'), 'utf8');
  ok('/api/settings sends groups and modes', /settings: S\.list\(\), groups: S\.UI_GROUPS, modes: S\.UI_MODES/.test(src));
  console.log(`\n${pass + fail} assertions: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
