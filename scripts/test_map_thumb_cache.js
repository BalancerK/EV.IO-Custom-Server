/**
 * The map image (opcode 18) is looked up once per map, not on every tick.
 *
 * currentMapThumb() runs in every tick header for every player, and mapLoader.findMap lists the
 * custom-maps folder ON DISK on each call. A CPU profile of the VPS under load had readdirSync at
 * ~2.5 s in 5 minutes — synchronous disk I/O inside the tick loop. Ambient and effects were already
 * remembered per map; the image was not.
 *
 * Usage:  node scripts/test_map_thumb_cache.js
 */
'use strict';

process.env.EVIO_ADMIN = '0';

const ml = require('../map_loader');
const orig = ml.findMap;
let calls = 0;
ml.findMap = function (...a) { calls++; return orig.apply(this, a); };
const srv = require('../local_ws_server');

let pass = 0, fail = 0;
function ok(desc, cond, detail = '') {
  if (cond) { console.log(`  ✓ ${desc}`); pass++; }
  else { console.error(`  ✗ ${desc}${detail ? ' — ' + detail : ''}`); fail++; }
}

console.log('\n── the map image is looked up once per map ──');
const first = srv.currentMapThumb();
calls = 0;
for (let i = 0; i < 1000; i++) srv.currentMapThumb();
ok('1000 more calls touch the map catalogue (and the disk) zero times', calls === 0, `${calls} findMap calls`);
ok('and still return the image', typeof first === 'string' && /^https:\/\/ev\.io\//.test(first), String(first));

console.log(`\n${pass + fail} assertions: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
