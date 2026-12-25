/**
 * test_safe_names.js — what players and hosts choose stays text on other players' pages.
 *
 * ev.io's client writes names, chat, pictures and links into its page as raw HTML. So:
 *   - the server cleans the name, avatar, clan picture/link, rarity and weapon skins of a join;
 *   - the extension cleans everything a custom lobby sends it (page-socket-hook.js), because the
 *     lobby is another player's computer. Skipped when the extension is not next to this repository.
 *
 * Usage:  node scripts/test_safe_names.js
 */
'use strict';

process.env.EVIO_ADMIN = '0';
const fs = require('fs');
const path = require('path');
const { encode, decode } = require('@msgpack/msgpack');
const { _safeName, _safeLook } = require('../local_ws_server');

let pass = 0, fail = 0;
function eq(desc, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (ok) { console.log(`  ✓ ${desc}`); pass++; } else { console.error(`  ✗ ${desc}\n      got  ${JSON.stringify(got)}\n      want ${JSON.stringify(want)}`); fail++; }
}

console.log('\n── the server: names and looks from a join ──');
eq('HTML in a name', _safeName('<img src=x onerror=a=1>'), 'img src=x onerror=a=1');
eq('ordinary names stay', ["O'Neil & Co", 'Łukasz_99', '  玩家 1 '].map(_safeName), ["O'Neil & Co", 'Łukasz_99', '玩家 1']);
eq('nothing left: no name', _safeName('<<>>"'), '');
eq('32 characters', _safeName('x'.repeat(50)).length, 32);
eq('a picture', _safeLook('thumbUrl', 'https://ev.io/a/b%20c.png?x=1&y=2'), 'https://ev.io/a/b%20c.png?x=1&y=2');
eq('a picture that leaves its attribute', _safeLook('thumbUrl', 'https://ev.io/x.png"onerror="a=1'), null);
eq('a clan page', _safeLook('clanLink', '/group/12'), '/group/12');
eq('a script as clan page', _safeLook('clanLink', 'javascript:a=1'), null);
eq('rarity', [_safeLook('skinRarity', 'Legendary'), _safeLook('skinRarity', 'a" onclick="b')], ['Legendary', null]);

const BESIDE = path.join(__dirname, '..', '..');
const HOOK = [process.env.EVIO_UI_ENHANCER, ...[BESIDE, ...fs.readdirSync(BESIDE).map((d) => path.join(BESIDE, d))].flatMap((d) => ['EV.IO-UI-Enhancer', 'EV.IO UI Enhancer'].map((n) => path.join(d, n)))]
  .filter(Boolean).map((d) => path.join(d, 'page-socket-hook.js')).find((f) => fs.existsSync(f));
if (HOOK) {
  console.log('\n── the extension: everything a lobby sends ──');
  const src = fs.readFileSync(HOOK, 'utf8').replace(/\r\n/g, '\n');
  const from = src.indexOf('    const SCRIPT_LINK ='), to = src.indexOf('    function LocalSimSocket() {');
  // eslint-disable-next-line no-new-func
  const { safeTextFrame, makePacketSafe } = new Function(`${src.slice(from, to)}\nreturn { safeTextFrame, makePacketSafe };`)();
  const packet = (v) => { const b = new Uint8Array(encode(v)); return makePacketSafe(b) ? decode(b) : 'dropped'; };
  eq('HTML in a packet', packet([3, 0, [210, '<img src="x">', { '<b>': 1 }]]), [3, 0, [210, "(img src='x')", { '(b)': 1 }]]);
  eq('script links', packet(['javascript:a', ' JaVa\tScript:a', 'data:text/html,x', 'https://ev.io/a.png']), ['javascript_a', ' JaVa Script:a', 'data_text/html,x', 'https://ev.io/a.png']);
  const all = [0, -1, 127, 128, 65536, 2 ** 40, -200, -40000, 1.5, 0.1, true, false, null, 'é玩家', 'x'.repeat(40), 'y'.repeat(300), 'z'.repeat(70000), new Array(20).fill(1), Object.fromEntries(new Array(20).fill(0).map((_, i) => ['k' + i, i])), new Array(70000).fill(7)];
  eq('everything else is untouched', JSON.stringify(packet(all)) === JSON.stringify(all), true);
  const bytes = new Uint8Array(encode([new Uint8Array([60, 62, 34]), 1]));
  eq('bytes are not text', makePacketSafe(bytes) && [...decode(bytes)[0]], [60, 62, 34]);
  const whole = new Uint8Array(encode([1, 'abc', [2, 3]]));
  eq('cut short, or more than one value', [makePacketSafe(whole.slice(0, -1)), makePacketSafe(new Uint8Array([...whole, 1])), makePacketSafe(new Uint8Array([0xdd, 255, 255, 255, 255]))], [false, false, false]);
  eq('chat from a hostile host', safeTextFrame('~0`{"from":"a","msg":"\\u003cimg src=x onerror=a\\u003e"}'), '~0`{"from":"a","msg":"&lt;img src=x onerror=a&gt;"}');
  eq('chat an honest host has escaped', safeTextFrame('~0`{"msg":"1 &lt; 2 &amp; it&#39;s"}'), '~0`{"msg":"1 &lt; 2 &amp; it&#39;s"}');
  eq('looks', safeTextFrame('~3`[{"user":"p","field":"clanHomepage","value":"java\\nscript:a"}]'), '~3`[{"user":"p","field":"clanHomepage","value":""}]');
  const answer = (o) => JSON.parse(safeTextFrame('`' + JSON.stringify(o)).slice(1));
  eq('the weapon table stays JSON, clean inside', JSON.parse(answer({ a: { field_weapon_data: '{"id":"4","n":"<b>","d":0.5}' } }).a.field_weapon_data), { id: '4', n: '&lt;b&gt;', d: 0.5 });
  eq('a weapon table that is not JSON; JSON anywhere else', answer({ field_weapon_data: '<b>', name: '["a"]' }), { field_weapon_data: '{}', name: '[&quot;a&quot;]' });
  eq('other text', [';1', 'IDabc', '`1', '`', '~4`{"type":"11","data":{"wpnId":4,"tier":2}}'].map(safeTextFrame), [';1', 'IDabc', '`1', '`', '~4`{"type":"11","data":{"wpnId":4,"tier":2}}']);
  eq('unreadable text', [safeTextFrame('~0`{<b>'), safeTextFrame('<b>')], [null, null]);
  // the cost, on a packet of 16 players' size, twenty a second
  const big = new Uint8Array(encode(new Array(16).fill(0).map((_, i) => new Array(120).fill(0).map((__, j) => (j % 9 ? j * 1.37 : 'name' + i))))), t0 = process.hrtime.bigint();
  for (let i = 0; i < 2000; i++) makePacketSafe(big);
  console.log(`  (${big.length} bytes: ${(Number(process.hrtime.bigint() - t0) / 2000 / 1000).toFixed(0)} µs a packet)`);
} else console.log('\n(the extension is not next to this repository: its half is skipped)');

console.log(`\n${pass + fail} assertions: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
