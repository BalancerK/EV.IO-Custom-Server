/**
 * Team deathmatch (client gameModes.team_deathmatch, bundle 1-7-1; behaviour watched on an official
 * private room with lagtest/official_mode_probe.js):
 *   - everyone on team 1 or 2, split evenly by moving bots only; bots reshuffled each new round
 *   - teammates cannot hurt each other (NO_FRIENDLY_FIRE), grenades included
 *   - team kills/deaths/score on the wire (296,<team>,283,284,285 after 280), player team = 232,
 *     roomParams.kills2win = 30 (50)
 *   - the first team to 50 kills ends the round
 *   - no kill-triggered regen (team_deathmatch leaves regenXTicksAfterKill undefined)
 *
 * Usage:  node scripts/test_team_deathmatch.js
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
const sess = (sid, isBot, x) => ({ sessionId: sid, playerId: sid, accepted: true, isBot, playerState: mk(sid, x) });
const teams = (m) => [...m.values()].map((s) => s.teamId);
const count = (m, t) => teams(m).filter((x) => x === t).length;

(async () => {
  await bpw.ready;
  S.set('gameMode', 'team_deathmatch', 'test');

  console.log('\n── team assignment ──');
  const sessions = new Map();
  for (const [sid, bot] of [['h1', false], ['b1', true], ['b2', true], ['b3', true], ['b4', true], ['b5', true], ['b6', true]]) sessions.set(sid, sess(sid, bot, sessions.size * 3));
  srv.syncTeams(sessions);
  ok('everyone is on team 1 or 2', teams(sessions).every((t) => t === 1 || t === 2), teams(sessions).join());
  ok('7 players split 4 v 3 (as official)', Math.abs(count(sessions, 1) - count(sessions, 2)) === 1, `${count(sessions, 1)} v ${count(sessions, 2)}`);
  ok('the player state carries the team too', [...sessions.values()].every((s) => s.playerState.teamId === s.teamId));
  sessions.set('h2', sess('h2', false, 40));
  srv.syncTeams(sessions);
  ok('a joining human goes to the smaller team (4 v 4)', count(sessions, 1) === 4 && count(sessions, 2) === 4);
  sessions.delete('b1'); sessions.delete('b2'); sessions.delete('b3');
  srv.syncTeams(sessions);
  ok('teams are rebalanced by moving bots when players leave', Math.abs(count(sessions, 1) - count(sessions, 2)) <= 1, `${count(sessions, 1)} v ${count(sessions, 2)}`);
  const h1Team = sessions.get('h1').teamId;
  srv.startNewRound(sessions);
  ok('a new round keeps the humans on their team', sessions.get('h1').teamId === h1Team);
  ok('and stays balanced after reshuffling the bots', Math.abs(count(sessions, 1) - count(sessions, 2)) <= 1);

  console.log('\n── no friendly fire ──');
  {
    const a = mk('fa', 0), mate = mk('fb', 1), foe = mk('fc', -1);
    a.teamId = 1; mate.teamId = 1; foe.teamId = 2;
    srv.applyDamage(mate, 0.5, a, {});
    ok('a teammate takes no damage', mate.healthPoints === 1, String(mate.healthPoints));
    srv.applyDamage(foe, 0.5, a, {});
    ok('an enemy does', foe.healthPoints < 1, String(foe.healthPoints));
    // grenade effects: a teammate is not flung by your impulse
    const m = new Map([['fa', { sessionId: 'fa', accepted: true, isBot: false, playerState: a }], ['fb', { sessionId: 'fb', accepted: true, isBot: false, playerState: mate }], ['fc', { sessionId: 'fc', accepted: true, isBot: false, playerState: foe }]]);
    for (const p of [mate, foe]) { p._ps.Qyaswvo.x = 0; p._ps.Qyaswvo.y = 0; p._ps.Qyaswvo.z = 0; }
    srv.applyImpulse({ x: 0, y: 1, z: 0 }, m, 'fa');
    const v = (p) => Math.hypot(p._ps.Qyaswvo.x, p._ps.Qyaswvo.y, p._ps.Qyaswvo.z);
    ok('your impulse does not fling a teammate', v(mate) === 0, String(v(mate)));
    ok('but does fling an enemy', v(foe) > 0);
    const trig = srv.nearestEnemyWithin({ x: 1, y: 0, z: 0 }, 1.5, 'fa', new Map([['fa', m.get('fa')], ['fb', m.get('fb')]]));
    ok('a teammate does not set off your mine', !trig);
  }

  console.log('\n── enemy BOTS fight even with botFriendlyFire off (teams decide in a team mode) ──');
  {
    S.set('botFriendlyFire', false, 'test');
    const a = mk('ba', 0), mate = mk('bb', 1), foe = mk('bc', -1);
    a.teamId = 1; mate.teamId = 1; foe.teamId = 2;
    srv.applyDamage(foe, 0.5, a, { attackerIsBot: true, victimIsBot: true });
    ok('a bot damages an enemy-team bot', foe.healthPoints < 1, String(foe.healthPoints));
    srv.applyDamage(mate, 0.5, a, { attackerIsBot: true, victimIsBot: true });
    ok('but never a teammate bot', mate.healthPoints === 1);
  }

  console.log('\n── team scores, the kill target, the wire ──');
  {
    srv.resetTeamScores();
    srv.match.gameMode = 0; srv.match.timer = 4000;
    const killer = mk('k', 0), victim = mk('v', 1);
    killer.teamId = 1; victim.teamId = 2;
    srv.creditKill(killer, victim, {});
    ok('a kill: +1 kill for the killer\'s team', srv.teamScore(1).kills === 1);
    ok('+1 death for the victim\'s team', srv.teamScore(2).deaths === 1);
    ok('the team score gains the killer\'s points', srv.teamScore(1).score > 0, String(srv.teamScore(1).score));
    const body = srv.buildTickBody('k', 100, killer, null, null);
    const i280 = body.lastIndexOf(280), i296 = body.indexOf(296, i280);
    ok('team scores ride right after 280', i296 === i280 + 2, `280@${i280} 296@${i296}`);
    ok('as 296,1,283,<kills>,284,<deaths>,285,<score>,296,2,…', body[i296 + 1] === 1 && body[i296 + 2] === 283 && body[i296 + 3] === 1 && body[i296 + 8] === 296 && body[i296 + 9] === 2,
      JSON.stringify(body.slice(i296, i296 + 16)));
    const i298 = body.indexOf(298, i280);
    ok('before 298 (the decoder needs them before 297/298)', i298 > i296 + 15);
    const i30 = body.indexOf(30);
    ok('kills2win (30) = 50 in the header', i30 >= 0 && i30 < body.indexOf(244) && body[i30 + 1] === 50);
    const i232 = body.indexOf(232, body.indexOf(244));
    ok('the player block carries team 232', i232 > 0 && body[i232 + 1] === 1);
    srv.teamScore(1).kills = 49;
    srv.creditKill(killer, victim, {});
    ok('the 50th kill ends the round', srv.teamScore(1).kills === 50 && srv.match.timer <= 0, `kills ${srv.teamScore(1).kills} timer ${srv.match.timer}`);
    srv.startNewRound(new Map());
    ok('a new round resets team scores', srv.teamScore(1).kills === 0 && srv.teamScore(2).deaths === 0);
  }

  console.log('\n── no kill regen in team deathmatch ──');
  {
    const p = mk('r', 0); p.healthPoints = 0.5; p.ticksSinceDamage = 0; p.ticksSinceKill = 0; p.forceRegen = false;
    for (let i = 0; i < 25; i++) { srv.tickHealthRegen(p); p.ticksSinceDamage = 0; }
    ok('20 ticks after a kill, health does not jump back', p.healthPoints === 0.5 && !p.forceRegen, `${p.healthPoints}`);
    S.set('gameMode', 'deathmatch', 'test');
    const q = mk('r2', 0); q.healthPoints = 0.5; q.ticksSinceDamage = 0; q.ticksSinceKill = 0; q.forceRegen = false;
    for (let i = 0; i < 25; i++) { srv.tickHealthRegen(q); q.ticksSinceDamage = 0; }
    ok('deathmatch still regenerates after a kill', q.healthPoints > 0.5, String(q.healthPoints));
  }

  console.log('\n── leaving the mode ──');
  {
    S.set('gameMode', 'deathmatch', 'test');
    srv.syncTeams(sessions);
    ok('back in deathmatch everyone is team 0 again', teams(sessions).every((t) => t === 0), teams(sessions).join());
    const body = srv.buildTickBody('h1', 100, sessions.get('h1').playerState, null, null);
    const i280 = body.lastIndexOf(280);
    ok('and no team scores / kills2win / team field are sent', body.indexOf(296, i280) < 0 && body.indexOf(232, body.indexOf(244)) < 0);
  }

  console.log(`\n${pass + fail} assertions: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
