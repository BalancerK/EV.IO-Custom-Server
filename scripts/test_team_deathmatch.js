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
  // A new round deals EVERYONE out again (official moved the human between teams too): over a few
  // rounds a human should land on both teams, and every deal stays even.
  const seen = new Set(); let even = true;
  for (let r = 0; r < 12; r++) {
    srv.startNewRound(sessions);
    seen.add(sessions.get('h1').teamId);
    if (Math.abs(count(sessions, 1) - count(sessions, 2)) > 1) even = false;
  }
  ok('new rounds reshuffle everyone, humans included (h1 saw both teams over 12 rounds)', seen.has(1) && seen.has(2), [...seen].join());
  ok('and every reshuffle is balanced', even);
  {
    // humans are spread evenly too: 2 humans + 4 bots -> one human per team
    const m2 = new Map([['x1', sess('x1', false, 0)], ['x2', sess('x2', false, 3)], ['y1', sess('y1', true, 6)], ['y2', sess('y2', true, 9)], ['y3', sess('y3', true, 12)], ['y4', sess('y4', true, 15)]]);
    let split = true;
    for (let r = 0; r < 8; r++) { srv.startNewRound(m2); if (m2.get('x1').teamId === m2.get('x2').teamId) split = false; }
    ok('two humans always end up on opposite teams', split);
  }

  console.log('\n── team-only chat ──');
  {
    const got = {};
    const mkWs = (id) => ({ readyState: 1, OPEN: 1, send: (m) => { (got[id] = got[id] || []).push(String(m)); }, bufferedAmount: 0 });
    const m3 = new Map();
    for (const [id, t] of [['c1', 1], ['c2', 1], ['c3', 2]]) { const se = sess(id, false, 0); se.ws = mkWs(id); se.displayName = id; se.teamId = t; se.playerState.teamId = t; m3.set(id, se); }
    srv.handleChatEvent(m3.get('c1'), m3, { msg: 'push B', team: true });
    ok('a team message reaches the sender and their teammate', (got.c1 || []).length === 1 && (got.c2 || []).length === 1, JSON.stringify(got));
    ok('but not the other team', !(got.c3 || []).length);
    const line = (got.c2 || [''])[0];
    ok('and is marked as team chat (client shows "[team]")', /"team":1/.test(line), line.slice(0, 120));
    for (const k of Object.keys(got)) delete got[k];
    srv.handleChatEvent(m3.get('c3'), m3, { msg: 'gg' });
    ok('an ordinary message still reaches everyone', ['c1', 'c2', 'c3'].every((k) => (got[k] || []).length === 1), JSON.stringify(Object.keys(got)));
  }

  console.log('\n── official spawn choice: farthest from the nearest enemy, teammates ignored ──');
  {
    const me = mk('sp', 0); me.teamId = 1;
    const mate = mk('sm', 0); mate.teamId = 1;
    const foe = mk('sf', 0); foe.teamId = 2;
    const m4 = new Map([['sp', { accepted: true, playerState: me }], ['sm', { accepted: true, playerState: mate }], ['sf', { accepted: true, playerState: foe }]]);
    // put the enemy on top of one spawn: the pick must be a different, far one
    const first = srv.pickSpawnFor(me, new Map());
    ok('with nobody around it is the first spawn (official)', !!first);
    if (first) {
      foe.position.x = first.x; foe.position.y = first.y; foe.position.z = first.z;
      const pick = srv.pickSpawnFor(me, m4);
      ok('an enemy standing on a spawn pushes the pick away from it', pick && Math.hypot(pick.x - first.x, pick.z - first.z) > 1,
        pick ? `${pick.x.toFixed(1)},${pick.z.toFixed(1)}` : 'none');
      // a TEAMMATE on that spawn must not push us away
      foe.healthPoints = 0;   // enemy dead -> ignored
      mate.position.x = first.x; mate.position.y = first.y; mate.position.z = first.z;
      const pick2 = srv.pickSpawnFor(me, m4);
      ok('a teammate on a spawn does not count (and dead enemies neither)', pick2 && pick2.x === first.x && pick2.z === first.z);
    }
  }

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
    ok('as 296,1,283,<kills>,284,<deaths>,285,<score>,286,<round wins>,296,2,…', body[i296 + 1] === 1 && body[i296 + 2] === 283 && body[i296 + 3] === 1 && body[body.indexOf(296, i296 + 1) + 1] === 2 && body.indexOf(286, i296) > i296,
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
