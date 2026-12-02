/**
 * Infection (client gameModes.infection + shared PlayerState code, bundle 1-7-1; official private
 * room recorded with lagtest/official_mode_probe.js SECOND=1):
 *   - round start: real players are humans (team 1); bots make about half the room zombies (team 2)
 *   - a zombie is flagged (240), carries only the zombie melee (343), has the zombie ability build
 *   - a zombie bite kills a human outright; the human switches to team 2 at once and respawns a zombie
 *   - rewards: human kills zombie -> armor or a tier upgrade; zombie kills human -> +10-15% sprint
 *   - no kill regen; a round with no humans left is over; late joiners are zombies
 *   - leaving the mode turns everyone back into a normal player (survival's own zombies untouched)
 *
 * Usage:  node scripts/test_infection.js
 */
'use strict';
process.env.EVIO_ADMIN = '0';
process.env.EVIO_CLICK_TO_PLAY = '0';
process.env.EVIO_NO_PERSIST = '1';

const srv = require('../local_ws_server');
const bpw = require('../physics_world');
const S = require('../settings');

let pass = 0, fail = 0;
function ok(desc, cond, detail = '') {
  if (cond) { console.log(`  ✓ ${desc}`); pass++; }
  else { console.error(`  ✗ ${desc}${detail ? ' — ' + detail : ''}`); fail++; }
}
const mk = (sid, x = 0) => { const p = srv.createPlayerSimState({ x, y: 0, z: 0 }, sid); p.healthPoints = 1; p.armorPoints = 0; p.deathStateTimer = 0; p._ownerSid = sid; if (p._ps) p._ps.Qalaptp = -1; return p; };
const sess = (sid, isBot, x) => {
  const p = mk(sid, x); p.weaponList = [4, 262]; p.equippedWeaponId = 4; p._ammoGunId = 4;
  const sent = [];
  return { sessionId: sid, playerId: sid, accepted: true, isBot, playerState: p, weaponId: 4, sent,
    ws: isBot ? null : { readyState: 1, OPEN: 1, bufferedAmount: 0, send: (m) => sent.push(String(m)) } };
};

(async () => {
  await bpw.ready;
  srv._live.sessions = new Map();
  S.set('gameMode', 'infection', 'test');

  console.log('\n── round start ──');
  const m = new Map();
  for (const [sid, bot] of [['h1', false], ['h2', false], ['b1', true], ['b2', true], ['b3', true], ['b4', true], ['b5', true], ['b6', true]]) m.set(sid, sess(sid, bot, m.size * 3));
  srv._live.sessions = m;
  srv.dealInfection(m);
  const z = [...m.values()].filter((s) => s.playerState.isZombie);
  ok('half the room (4 of 8) starts as zombies', z.length === 4, String(z.length));
  ok('the zombies are bots while there are enough of them (real players start human)', z.every((s) => s.isBot) && !m.get('h1').playerState.isZombie && !m.get('h2').playerState.isZombie);
  ok('humans are team 1, zombies team 2', [...m.values()].every((s) => s.teamId === (s.playerState.isZombie ? 2 : 1)));
  const zb = z[0], zp = zb.playerState;
  ok('a zombie carries only the zombie melee', zp.weaponList.join() === '343' && zp.equippedWeaponId === 343);
  ok('with the zombie ability build [1,2,1,...]', Array.isArray(zp._ps.weaponStateArray) && zp._ps.weaponStateArray.slice(0, 3).join() === '1,2,1');
  ok('and fights with the melee AI', zb.isSwordBot === true);

  console.log('\n── a bite ──');
  const h = m.get('h1'), hp = h.playerState;
  hp.position.x = zp.position.x + 1;
  srv.applyHit(zp, m, { victimSid: hp._ps.Q7q6byi, headshot: false }, { x: zp.position.x, y: 1.6, z: 0 }, 1);
  ok('a zombie-melee hit kills a human outright', hp.healthPoints <= 0, String(hp.healthPoints));
  ok('the human switches to team 2 at once (official)', h.teamId === 2 && !hp.isZombie);
  ok('the zombie gained sprint speed and was told so', zb.sent.length === 0 /* bot: nothing to send */ && zp._ps.Qz8l93a.Q8i9f3s > 0.7 * 1.09, String(zp._ps.Qz8l93a.Q8i9f3s));
  hp.deathStateTimer = 1;
  for (let i = 0; i < 200 && hp.deathStateTimer > 0; i++) srv.processDeathRespawn(m);
  ok('...and comes back as a zombie', hp.isZombie === true && hp.weaponList.join() === '343' && h.teamId === 2, `${hp.isZombie} ${hp.weaponList}`);
  ok('a converted real player is sent a loadout delta (ability build, stats)', h.loadoutDeltaSendCount > 0);

  console.log('\n── a human kills a zombie: armor or a weapon tier ──');
  {
    const hum = m.get('h2').playerState, zz = m.get(z[1].sessionId).playerState;
    hum.armorPoints = 0; hum.weaponTiers = {};
    srv.creditKill(hum, zz, {});
    const gotArmor = hum.armorPoints === 1, gotTier = Object.values(hum.weaponTiers || {}).some((t) => t >= 2);
    ok('the human gets +1 armor or a tier upgrade', gotArmor || gotTier, `armor ${hum.armorPoints} tiers ${JSON.stringify(hum.weaponTiers)}`);
    ok('and is told (signal 11 / 12 over ~4)', m.get('h2').sent.some((x) => /^~4`.*"type":"1[12]"/.test(x)), JSON.stringify(m.get('h2').sent.slice(-1)));
  }

  console.log('\n── the wire ──');
  {
    const body = srv.buildTickBody(zb.sessionId, 100, zp, null, null);
    const i244 = body.indexOf(244);
    const i232 = body.indexOf(232, i244), i240 = body.indexOf(240, i244);
    ok('team (232) and zombie flag (240) are sent every tick', body[i232 + 1] === 2 && body[i240 + 1] === true);
    const add343 = body.findIndex((v, i) => v === 135 && body[i + 1] === 343);
    const del262 = body.findIndex((v, i) => v === 135 && body[i + 1] === -1 && body[i + 2] === 262);
    ok('a zombie gets the zombie melee slot and the sword removed', add343 > 0 && del262 > 0);
    const ok30 = body.indexOf(30) < 0 || body.indexOf(30) > i244;
    ok('no kills-to-win target in infection', ok30);
  }

  console.log('\n── rules ──');
  {
    const p = mk('rg', 0); p.healthPoints = 0.5; p.ticksSinceKill = 0; p.ticksSinceDamage = 0; p.forceRegen = false;
    for (let i = 0; i < 25; i++) { srv.tickHealthRegen(p); p.ticksSinceDamage = 0; }
    ok('no kill regen', p.healthPoints === 0.5);
    // no humans left -> round over
    for (const s of m.values()) srv.setInfected(s, true);
    srv.match.gameMode = 0; srv.match.timer = 4000;
    srv.syncTeams(m);
    ok('a round with no humans left is over', srv.match.timer <= 0, String(srv.match.timer));
    srv.match.timer = 4000; srv.match.gameMode = 0;
    const late = sess('late', false, 50); m.set('late', late);
    srv.syncTeams(m);
    ok('a late joiner comes in as a zombie', late.playerState.isZombie === true && late.teamId === 2);
  }

  console.log('\n── leaving the mode ──');
  {
    const surv = sess('sz', true, 60); surv.isZombie = true; surv.playerState.isZombie = false; m.set('sz', surv);   // a survival-style zombie bot
    S.set('gameMode', 'deathmatch', 'test');
    srv.syncTeams(m);
    const back = [...m.values()].filter((s) => s.sessionId !== 'sz');
    ok('everyone is a normal player again', back.every((s) => !s.playerState.isZombie && s.teamId === 0 && s.playerState.weaponList.includes(262)),
      back.map((s) => s.sessionId + ':' + s.playerState.isZombie + ':' + s.teamId).join(' '));
    ok("survival's own zombie flag is left alone", surv.isZombie === true);
  }

  console.log(`\n${pass + fail} assertions: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
