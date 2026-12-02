/**
 * Three fixes:
 *  1. Survival has no time limit (official FullGameState.create: ticksLeftInRound = 999999 for
 *     survival) — the run ends only when no real player is left; intermission is 500 ticks
 *     (ROUND_COMPLETE_MESSAGE_TICKS_SURVIVAL), the length the client counts "Next round in" from.
 *  2. A dead player (or bot) throws no grenade / impulse.
 *  3. Swords mode: the botCount pool spawns real sword bots, and a mode change swaps them.
 *
 * Usage:  node scripts/test_survival_round_swordbots.js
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

(async () => {
  await bpw.ready;
  const L = srv._live;

  console.log('\n── survival: no time limit ──');
  {
    S.set('gameMode', 'survival', 'test');
    srv.startNewRound(new Map());
    ok('a survival round starts with the official endless clock (999999)', srv.match.timer === 999999, String(srv.match.timer));
    ok('intermission is 500 ticks (ROUND_COMPLETE_MESSAGE_TICKS_SURVIVAL)', srv.intermissionTicksForMode() === 500);
    // A player standing, 4 minutes and more pass: the round goes on.
    const p = srv.createPlayerSimState({}, 'h'); p.healthPoints = 1; p.deathStateTimer = 0;
    const sessions = new Map([['h', { sessionId: 'h', accepted: true, isBot: false, playerState: p }]]);
    for (let i = 0; i < 6000; i++) srv.tickMatch(sessions);
    ok('still playing after 5 minutes with a player standing', srv.match.gameMode === 0, `gameMode ${srv.match.gameMode} timer ${srv.match.timer}`);
    // Everyone down: the run ends.
    p.healthPoints = 0; p.deathStateTimer = 50;
    srv.tickMatch(sessions);
    ok('ends the moment nobody is left standing', srv.match.gameMode !== 0 && srv.match.timer <= 0, `gameMode ${srv.match.gameMode}`);
    let n = 0; while (srv.match.gameMode !== 0 && n < 2000) { srv.tickMatch(sessions); n++; }
    ok('and the next run starts after 500 ticks', n >= 499 && n <= 501 && srv.match.timer === 999999, `${n} ticks, timer ${srv.match.timer}`);
  }

  console.log('\n── deathmatch keeps its clock ──');
  {
    S.set('gameMode', 'deathmatch', 'test');
    ok('round length back to roundTicks', srv.roundTicksForMode() === S.get('roundTicks') && srv.intermissionTicksForMode() === S.get('intermissionTicks'));
    // switching away mid-survival-run caps the clock
    srv.match.gameMode = 0; srv.match.timer = 999999;
    srv.tickMatch(new Map());
    ok('a survival clock left running is cut to a normal round', srv.match.timer <= S.get('roundTicks'), String(srv.match.timer));
  }

  console.log('\n── a dead player throws nothing ──');
  {
    const p = srv.createPlayerSimState({}, 'g');
    p._ps.weaponStateArray = p._ps.weaponStateArray || [];
    const arr = p._ps.weaponStateArray; for (let i = 0; i < 20; i++) if (!Number.isFinite(arr[i])) arr[i] = 0;
    arr[16] = 1; arr[8] = 1;   // impulse + HE
    for (const f of ['Q0zr2st', 'Qctsdxa', 'Qctsdxg']) p._ps[f] = 1;
    const actions = Object.keys(srv.GRENADE_ACTIONS || {}).map(Number);
    const before = srv.activeEntities ? srv.activeEntities.size : null;
    p.healthPoints = 0; p.deathStateTimer = 40;
    srv.processGrenadeCast(p, new Set(actions));
    ok('no grenade entity from a dead player', p.lastGrenadeSid === undefined && (before === null || srv.activeEntities.size === before),
      `lastGrenadeSid ${p.lastGrenadeSid}`);
    // control: the same player alive does throw (so the check above is not passing by accident)
    p.healthPoints = 1; p.deathStateTimer = 0; p._grenadeThrowCd = 0;
    srv.processGrenadeCast(p, new Set(actions));
    ok('control: the same player alive does throw', p.lastGrenadeSid !== undefined, `lastGrenadeSid ${p.lastGrenadeSid}`);
  }

  console.log('\n── swords mode: the bot pool is real sword bots ──');
  {
    const bots = new Map(); let id = 0;
    L.spawnBot = (opts = {}) => { const b = { playerId: 'b' + (++id), isBot: true, isSwordBot: !!opts.swordOnly, isSurvivalBot: false, botPool: opts.pool || null };
      bots.set(b.playerId, b); return b; };
    L.removeBot = (pid) => bots.delete(pid);
    L.listBots = () => [...bots.values()];
    S.set('swordBotCount', 0, 'test');
    S.set('gameMode', 'deathmatch', 'test');
    S.set('botCount', 3, 'test');
    ok('deathmatch: 3 gun bots', bots.size === 3 && [...bots.values()].every((b) => !b.isSwordBot), JSON.stringify([...bots.values()].map((b) => b.isSwordBot)));
    S.set('gameMode', 'swords', 'test');
    const all = [...bots.values()];
    ok('switching to swords swaps them for 3 sword bots', all.length === 3 && all.every((b) => b.isSwordBot && b.botPool === 'plain'), JSON.stringify(all.map((b) => [b.isSwordBot, b.botPool])));
    S.set('swordBotCount', 2, 'test');
    ok('swordBotCount stays its own pool (3 + 2)', bots.size === 5);
    S.set('botCount', 1, 'test');
    ok('botCount trims only its own bots', bots.size === 3 && [...bots.values()].filter((b) => b.botPool === 'plain').length === 1);
    S.set('gameMode', 'deathmatch', 'test');
    const after = [...bots.values()];
    ok('back to deathmatch: the pool bot is a gun bot again, the 2 sword-pool bots stay',
      after.filter((b) => b.botPool === 'plain' && !b.isSwordBot).length === 1 && after.filter((b) => b.isSwordBot && b.botPool !== 'plain').length === 2,
      JSON.stringify(after.map((b) => [b.isSwordBot, b.botPool])));
    S.set('botCount', 0, 'test'); S.set('swordBotCount', 0, 'test');
    L.spawnBot = null; L.removeBot = null; L.listBots = null;
  }

  console.log(`\n${pass + fail} assertions: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
