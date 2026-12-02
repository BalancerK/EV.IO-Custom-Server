/**
 * Official takeDamage (bundle 1-7-1), outside survival:
 *   if (attacker.isBot) dmg *= isBoss ? BOT_BOSS_DAMAGE_MODIFIER (0.5) : BOT_DAMAGE_MODIFIER (0.2)
 * — every kind of damage a bot deals. Our botDamageMult defaults to 0.2 and is applied in
 * applyDamage, so grenades are covered as well as guns and the sword.
 *
 * Usage:  node scripts/test_bot_damage_modifier.js
 */
'use strict';
process.env.EVIO_ADMIN = '0';
process.env.EVIO_CLICK_TO_PLAY = '0';
process.env.EVIO_NO_PERSIST = '1';
delete process.env.EVIO_BOT_DAMAGE_MULT;

const srv = require('../local_ws_server');
const bpw = require('../physics_world');
const S = require('../settings');

let pass = 0, fail = 0;
function ok(desc, cond, detail = '') {
  if (cond) { console.log(`  ✓ ${desc}`); pass++; }
  else { console.error(`  ✗ ${desc}${detail ? ' — ' + detail : ''}`); fail++; }
}
const near = (a, b) => Math.abs(a - b) < 1e-6;
const mk = (sid, x) => { const p = srv.createPlayerSimState({ x, y: 0, z: 0 }, sid); p.healthPoints = 1; p.armorPoints = 0; p.deathStateTimer = 0; if (p._ps) p._ps.Qalaptp = -1; return p; };

(async () => {
  await bpw.ready;
  S.set('gameMode', 'deathmatch', 'test');
  ok('default botDamageMult is the official BOT_DAMAGE_MODIFIER 0.2', S.get('botDamageMult') === 0.2, String(S.get('botDamageMult')));

  const lost = (attackerIsBot, how) => {
    const a = mk('att', 0), v = mk('vic', 1);
    a.isBot = attackerIsBot;
    if (how === 'raw') srv.applyDamage(v, 0.5, a, { attackerIsBot, victimIsBot: false });
    return 1 - v.healthPoints;
  };
  const human = lost(false, 'raw'), bot = lost(true, 'raw');
  ok('any bot damage (here a raw/grenade-style hit) is x0.2', near(bot, human * 0.2), `human ${human} bot ${bot}`);

  // a real bot's grenade, through dealGrenadeHit
  {
    const owner = mk('gbot', 0), v1 = mk('gv1', 1), v2 = mk('gv2', 2), hOwner = mk('ghum', 0);
    owner.isBot = true;
    const sessions = new Map([
      ['gbot', { sessionId: 'gbot', accepted: true, isBot: true, playerState: owner }],
      ['ghum', { sessionId: 'ghum', accepted: true, isBot: false, playerState: hOwner }],
      ['gv1', { sessionId: 'gv1', accepted: true, isBot: false, playerState: v1 }],
      ['gv2', { sessionId: 'gv2', accepted: true, isBot: false, playerState: v2 }],
    ]);
    owner._ownerSid = 'gbot'; hOwner._ownerSid = 'ghum';
    srv.dealGrenadeHit(v1, 'gbot', 0.5, 5, { x: 0, y: 0, z: 0 }, sessions);
    srv.dealGrenadeHit(v2, 'ghum', 0.5, 5, { x: 0, y: 0, z: 0 }, sessions);
    ok('a bot\'s grenade does 0.2x a player\'s', near(1 - v1.healthPoints, (1 - v2.healthPoints) * 0.2), `bot ${1 - v1.healthPoints} player ${1 - v2.healthPoints}`);
  }

  S.set('gameMode', 'survival', 'test');
  const survBot = lost(true, 'raw');
  ok('not applied in survival (survival bots have their own multiplier)', near(survBot, human), `${survBot} vs ${human}`);
  S.set('gameMode', 'deathmatch', 'test');
  S.set('botDamageMult', 0.2, 'test');

  console.log(`\n${pass + fail} assertions: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
