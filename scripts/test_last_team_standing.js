/**
 * Last Team Standing (client gameModes.last_team_standing; official private room recorded tick by
 * tick with lagtest/official_mode_probe.js SECOND=1):
 *   start: state 3 with gameStartsIn 100 -> 0 ("Game starts in N sec"), then sub-round 1
 *   sub-round: 1200 ticks; no respawn; a wiped team gives the other a round win; a timeout gives none
 *   between sub-rounds: state 2 for 100 ticks, then everyone respawns, scores kept
 *   after sub-round 5: state 1 (scoreboard), then a new game (round wins reset, teams reshuffled)
 *   revive: hold action 37 by a downed teammate for 60 ticks
 *   wire: 279 subRoundCounter right before 280 (and inserts keep it there), 286 round_wins, 297
 *
 * Usage:  node scripts/test_last_team_standing.js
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
const mk = (sid, x = 0) => { const p = srv.createPlayerSimState({ x, y: 0, z: 0 }, sid); p.healthPoints = 1; p.armorPoints = 0; p.deathStateTimer = 0; p._ownerSid = sid; p.weaponList = [4, 262]; p.equippedWeaponId = 4; p._ammoGunId = 4; if (p._ps) p._ps.Qalaptp = -1; return p; };
const sess = (sid, isBot, x) => ({ sessionId: sid, playerId: sid, accepted: true, isBot, playerState: mk(sid, x), weaponId: 4 });
const kill = (s) => { s.playerState.healthPoints = 0; s.playerState.deathStateTimer = 1; };

(async () => {
  await bpw.ready;
  const m = new Map();
  for (const [sid, bot] of [['h1', false], ['h2', false], ['b1', true], ['b2', true], ['b3', true], ['b4', true]]) m.set(sid, sess(sid, bot, m.size * 3));
  srv._live.sessions = m;
  S.set('gameMode', 'last_team_standing', 'test');
  srv.syncTeams(m);
  const M = srv.match;

  console.log('\n── start ──');
  srv.tickMatch(m);
  ok('a game starts with the "Game starts in" countdown (state 3)', M.gameMode === 3 && M.gameStartsIn > 0, `state ${M.gameMode} gsi ${M.gameStartsIn}`);
  let n = 0; while (M.gameMode === 3 && n < 500) { srv.tickMatch(m); n++; }
  ok('after ~100 ticks sub-round 1 starts', M.gameMode === 0 && M.sub === 1 && n >= 98 && n <= 101, `${n} ticks, sub ${M.sub}`);
  ok('sub-round clock = 1200 ticks', M.timer === S.get('ltsRoundTicks'), String(M.timer));

  console.log('\n── no respawn, a wipe wins the sub-round ──');
  const t1 = [...m.values()].filter((s) => s.teamId === 1), t2 = [...m.values()].filter((s) => s.teamId === 2);
  ok('two teams of 3', t1.length === 3 && t2.length === 3);
  kill(t2[0]);
  for (let i = 0; i < 200; i++) srv.processDeathRespawn(m);
  ok('a dead player stays down (no respawn)', t2[0].playerState.deathStateTimer > 0 && t2[0].playerState.healthPoints <= 0);
  t2.forEach(kill);
  srv.tickMatch(m);
  ok('team 2 wiped -> team 1 wins the sub-round', srv.teamScore(1).round_wins === 1 && M.gameMode === 2, `rw ${srv.teamScore(1).round_wins} state ${M.gameMode}`);
  n = 0; while (M.gameMode === 2 && n < 500) { srv.tickMatch(m); n++; }
  ok('a 100-tick break, then sub-round 2 with everyone back up', M.sub === 2 && M.gameMode === 0 && n >= 99 && n <= 101
    && [...m.values()].every((s) => s.playerState.healthPoints > 0 && !(s.playerState.deathStateTimer > 0)), `${n} ticks sub ${M.sub}`);
  ok('round wins carry over between sub-rounds', srv.teamScore(1).round_wins === 1);

  console.log('\n── a timeout wins nothing ──');
  M.timer = 1; srv.tickMatch(m);
  ok('time up -> state 2, no round win', M.gameMode === 2 && srv.teamScore(1).round_wins === 1 && (srv.teamScore(2).round_wins | 0) === 0);

  console.log('\n── revive ──');
  {
    n = 0; while (M.gameMode === 2 && n < 500) { srv.tickMatch(m); n++; }
    const a = t1[0], b = t1[1];
    kill(b); b.playerState.position.x = a.playerState.position.x + 1; b.playerState.position.z = a.playerState.position.z;
    a.playerState.heldActions = new Set([37]);
    for (let i = 0; i < 59; i++) srv.tickLtsRevives(m);
    ok('not yet after 59 ticks', b.playerState.healthPoints <= 0);
    srv.tickLtsRevives(m);
    ok('holding revive by a downed teammate for 60 ticks brings them back', b.playerState.healthPoints > 0 && !(b.playerState.deathStateTimer > 0));
    ok('the reviver is credited', (a.playerState.revives | 0) === 1);
    const foe = t2[0]; kill(foe); foe.playerState.position.x = a.playerState.position.x + 1; foe.playerState.position.z = a.playerState.position.z;
    for (let i = 0; i < 80; i++) srv.tickLtsRevives(m);
    ok('an enemy cannot be revived', foe.playerState.healthPoints <= 0);
    a.playerState.heldActions = new Set();
  }

  console.log('\n── game over and a new game ──');
  {
    while (M.sub < S.get('ltsSubRounds')) { M.timer = 1; srv.tickMatch(m); n = 0; while (M.gameMode === 2 && n < 500) { srv.tickMatch(m); n++; } }
    M.timer = 1; srv.tickMatch(m);
    ok('after the last sub-round: the game-over scoreboard (state 1)', M.gameMode === 1, String(M.gameMode));
    n = 0; while (M.gameMode === 1 && n < 1000) { srv.tickMatch(m); n++; }
    ok('then a new game: countdown again, sub 0, round wins reset', M.gameMode === 3 && M.sub === 0 && srv.teamScore(1).round_wins === 0);
  }

  console.log('\n── the wire ──');
  {
    n = 0; while (M.gameMode === 3 && n < 500) { srv.tickMatch(m); n++; }
    const p = m.get('h1').playerState;
    const body = srv.buildTickBody('h1', 100, p, null, null);
    const i280 = body.lastIndexOf(280);
    ok('279 subRoundCounter sits right before 280', body[i280 - 2] === 279 && body[i280 - 1] === M.sub);
    const i296 = body.indexOf(296, i280);
    ok('team scores carry round_wins (286)', body.indexOf(286, i296) > i296);
    ok('297 gameStartsIn follows the team scores', body.indexOf(297, i296) > body.indexOf(286, i296));
    // an insert before 280 must land before 279
    body.splice(srv._before280(body), 0, 244, 'x');
    const j = body.lastIndexOf(280);
    ok('a block spliced "before 280" lands before 279', body[j - 2] === 279 && body.indexOf(244, 0) >= 0);
  }

  console.log(`\n${pass + fail} assertions: ${pass} passed, ${fail} failed`);
  S.set('gameMode', 'deathmatch', 'test');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
