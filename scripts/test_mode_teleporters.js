/**
 * Map teleporters follow the game mode's disableMapTeleporters, as the client does.
 *
 * The client's movement step skips map portals when gameModes[id].disableMapTeleporters is true
 * (survival, survival_earn). The server ran them in every mode, so in survival walking into a
 * portal teleported you on the server only and the client was snapped there and back.
 *
 * Usage:  node scripts/test_mode_teleporters.js
 */
'use strict';
process.env.EVIO_ADMIN = '0';
const srv = require('../local_ws_server');
const S = require('../settings');
let pass = 0, fail = 0;
const ok = (d, c, x = '') => { if (c) { console.log(`  ✓ ${d}`); pass++; } else { console.error(`  ✗ ${d}${x ? ' — ' + x : ''}`); fail++; } };
console.log('\n── map teleporters by game mode ──');
S.set('gameMode', 'deathmatch', 'test');
ok('deathmatch keeps map teleporters', srv.modeDisablesMapTeleporters() === false);
S.set('gameMode', 'survival', 'test');
ok('survival disables them, as its client config does', srv.modeDisablesMapTeleporters() === true);
S.set('gameMode', 'deathmatch', 'test');
console.log(`\n${pass + fail} assertions: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
