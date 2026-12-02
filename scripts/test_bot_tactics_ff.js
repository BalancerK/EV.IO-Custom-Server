/**
 * 1. botFriendlyFire defaults OFF, and while off a bot's grenade EFFECTS leave other bots alone —
 *    explosion knockback, the impulse fling, flash blinding and mine triggers (none of which go
 *    through applyDamage's own bot-on-bot gate). A real player is always affected.
 * 2. Sword bots: slide into a target (crouch at speed), hide behind cover when wounded with no
 *    teleport, then sneak (walk, not sprint) back to where the target was last seen.
 *
 * Usage:  node scripts/test_bot_tactics_ff.js
 */
'use strict';
process.env.EVIO_ADMIN = '0';
process.env.EVIO_CLICK_TO_PLAY = '0';
process.env.EVIO_NO_PERSIST = '1';
delete process.env.EVIO_BOT_FRIENDLY_FIRE;

const srv = require('../local_ws_server');
const bpw = require('../physics_world');
const S = require('../settings');
const botDifficulty = require('../bot_difficulty');

let pass = 0, fail = 0;
function ok(desc, cond, detail = '') {
  if (cond) { console.log(`  ✓ ${desc}`); pass++; }
  else { console.error(`  ✗ ${desc}${detail ? ' — ' + detail : ''}`); fail++; }
}
const mk = (sid, x, z = 0) => {
  const p = srv.createPlayerSimState({ x, y: 0, z }, sid);
  p.healthPoints = 1; p.armorPoints = 0; p.deathStateTimer = 0; p._ownerSid = sid;
  if (p._ps) p._ps.Qalaptp = -1;
  return p;
};
const sess = (sid, p, isBot) => ({ sessionId: sid, playerId: sid, accepted: true, isBot, playerState: p });
const vel = (p) => Math.hypot(p._ps.Qyaswvo.x, p._ps.Qyaswvo.y, p._ps.Qyaswvo.z);
const still = (p) => { p._ps.Qyaswvo.x = 0; p._ps.Qyaswvo.y = 0; p._ps.Qyaswvo.z = 0; };

(async () => {
  await bpw.ready;
  S.set('gameMode', 'deathmatch', 'test');
  ok('botFriendlyFire defaults to OFF', S.get('botFriendlyFire') === false);

  console.log("\n── a bot's grenade effects skip other bots, never real players ──");
  {
    const owner = mk('ob', 0), bot = mk('vb', 2), human = mk('vh', -2);
    const sessions = new Map([['ob', sess('ob', owner, true)], ['vb', sess('vb', bot, true)], ['vh', sess('vh', human, false)]]);
    still(bot); still(human);
    srv.applyImpulse({ x: 0, y: 1, z: 0 }, sessions, 'ob');
    ok('impulse: the other bot is not flung', vel(bot) === 0, String(vel(bot)));
    ok('impulse: the real player is', vel(human) > 0, String(vel(human)));

    bot.energyCharge = 0; human.energyCharge = 0;
    srv.applyFlashBlind({ x: 0, y: 2, z: 0 }, sessions, 'ob');
    ok('flash: the other bot is not blinded', !(bot.energyCharge > 0), String(bot.energyCharge));

    still(bot); still(human); bot.healthPoints = 1; human.healthPoints = 1;
    srv.applyExplosionDamage({ x: 0, y: 1, z: 0 }, 0.8, 8, 'ob', 5, sessions);
    ok('HE: the other bot takes no damage and no knockback', bot.healthPoints === 1 && vel(bot) === 0, `${bot.healthPoints} ${vel(bot)}`);
    ok('HE: the real player takes both', human.healthPoints < 1 && vel(human) > 0, `${human.healthPoints} ${vel(human)}`);

    const trig = srv.nearestEnemyWithin({ x: 2, y: 0, z: 0 }, 1.5, 'ob',
      new Map([['ob', sess('ob', owner, true)], ['vb', sess('vb', bot, true)]]));
    ok('mine: another bot does not set it off', !trig);

    S.set('botFriendlyFire', true, 'test');
    still(bot);
    srv.applyImpulse({ x: 0, y: 1, z: 0 }, sessions, 'ob');
    ok('with botFriendlyFire ON the other bot IS flung', vel(bot) > 0);
    S.set('botFriendlyFire', false, 'test');
    still(owner);
    srv.applyImpulse({ x: 0.5, y: 1, z: 0 }, new Map([['ob', sess('ob', owner, true)]]), 'ob');
    ok("a bot's own impulse still flings itself", vel(owner) > 0);
  }

  console.log('\n── sword bot: slide into the target ──');
  {
    const p = mk('sb', 0, 0); p.grounded = true; p.yaw = 0;
    p._ps.Qyaswvo.x = 0; p._ps.Qyaswvo.z = -0.7;   // sprinting toward -z (yaw 0 faces -z)
    const tgt = mk('tg', 0, -9);
    const session = { ...sess('sb', p, true), isSwordBot: true, _ai: { targetId: 'tg', acquiredTick: -1000, lastSeenTick: 0 } };
    const target = { session: sess('tg', tgt, false), eye: { x: 0, y: 1.6, z: -9 }, dist: 9 };
    const curve = botDifficulty.curveForLevel(10);
    let slid = false, noSprint = true;
    for (let t = 0; t < 200 && !slid; t++) {
      const f = srv._swordCombatFrame(session, curve, target, t, new Map());
      if (f.held.includes(8)) { slid = true; noSprint = !f.held.includes(7); }
    }
    ok('closing from 9u at sprint speed, it slides', slid);
    ok('a slide holds crouch and drops sprint', slid && noSprint);
    const far = { ...target, eye: { x: 0, y: 1.6, z: -30 }, dist: 30 };
    session._ai = { targetId: 'tg', acquiredTick: -1000 };
    let farSlide = false;
    for (let t = 0; t < 200; t++) if (srv._swordCombatFrame(session, curve, far, t, new Map()).held.includes(8)) farSlide = true;
    ok('but not from 30u away (too far to reach)', !farSlide);
  }

  console.log('\n── sword bot: hide when wounded, then sneak back ──');
  {
    const graph = srv._botNavGraph();
    ok('the map has a navmesh', graph.nodes.length > 0, String(graph.nodes.length));
    let setup = null;
    for (const n of graph.nodes) {
      if (n.tag && n.tag !== 'Ground') continue;
      const p = mk('hb', n.x, n.z); p.position.y = n.y || 0;
      const eye = { x: n.x + 12, y: (n.y || 0) + 1.6, z: n.z };
      const cover = srv._findCoverPoint(p, eye);
      if (cover) { setup = { p, eye, cover }; break; }
    }
    ok("a cover point out of the threat's sight is found", !!setup);
    if (setup) {
      const { p, eye, cover } = setup;
      const d = Math.hypot(cover.x - p.position.x, cover.z - p.position.z);
      ok('within reach (4-26u)', d >= 4 && d <= 26, d.toFixed(1));
      p.healthPoints = 0.3; p._ps.Qctsdxd = 0;   // wounded, no teleport charge
      const tgt = mk('ht', eye.x, eye.z);
      const target = { session: sess('ht', tgt, false), eye, dist: 12 };
      const session = { ...sess('hb', p, true), isSwordBot: true, _ai: { targetId: 'ht' } };
      let hid = false;
      for (let t = 0; t < 400 && !hid; t++) { srv._swordTacticsFrame(session, target, t); hid = session._ai._tacMode === 'hide'; }
      ok('wounded with no teleport, it decides to hide', hid);
      ok('and has a path to cover', Array.isArray(session._ai._tacPath) && session._ai._tacPath.length > 0);
      p.healthPoints = 0.9; session._ai._tacPath = [];   // reached cover and healed
      const f = srv._swordTacticsFrame(session, null, 1000);
      ok('healed in cover, it sneaks back toward the last-seen spot', session._ai._tacMode === 'sneak', String(session._ai._tacMode));
      ok('sneaking walks — no sprint key', !!f && !f.held.includes(7), JSON.stringify(f && f.held));
    }
    const zombie = { ...sess('z', mk('z', 0), true), isSwordBot: true, isSurvivalBot: true, _ai: {} };
    ok('a survival zombie never uses these tactics', srv._swordTacticsFrame(zombie, null, 0) === null);
  }

  console.log(`\n${pass + fail} assertions: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
