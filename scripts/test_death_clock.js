/**
 * Death timer on the player's own clock (deathPlayerClock).
 *
 * A dead player's client counts deadCounter once per CLIENT tick. With inputPlayback a laggy
 * player's input waits in a queue, so the server must count their death in client ticks played,
 * not server ticks — otherwise it respawns them while the client, at the tick we label, still
 * counts itself dead, and the two fight for ~2 s after every death (measured on the VPS under
 * 150-400 ms bursts: up to 58% of all comparisons failed).
 *
 * Usage:  node scripts/test_death_clock.js
 */
'use strict';

process.env.EVIO_ADMIN = '0';
process.env.EVIO_CLICK_TO_PLAY = '0';

const srv = require('../local_ws_server');
const bpw = require('../physics_world');
const S = require('../settings');

let pass = 0, fail = 0;
function ok(desc, cond, detail = '') {
  if (cond) { console.log(`  ✓ ${desc}`); pass++; }
  else { console.error(`  ✗ ${desc}${detail ? ' — ' + detail : ''}`); fail++; }
}

const frame = () => [0, [[], [], [], [0, 0]]];

(async () => {
  await bpw.ready;
  S.set('inputPlayback', true, 'test');
  S.set('inputPlaybackShrinkSec', 0, 'test');
  const RESPAWN = S.get('respawnTicks');

  // Kill, past spawn protection (a fresh player is protected; the client refuses damage then too).
  const kill = (p) => { if (p._ps) p._ps.Qalaptp = 0; p._holdForPlay = false; srv.applyDamage(p, 999, null); };
  const mk = (id, isBot = false) => {
    const s = {
      sessionId: id, playerId: id, accepted: true, isBot,
      inputQueue: [], playerState: srv.createPlayerSimState({}, id),
      lastClientTick: 0, lastProcessedClientTick: -1, _idleTicks: 0, _lastInputMs: Date.now(),
    };
    s.playerState._ownerSid = id;
    return s;
  };

  console.log('\n── a laggy player respawns after RESPAWN client ticks played, not server ticks ──');
  {
    const s = mk('dc1');
    const sessions = new Map([['dc1', s]]);
    let tick = 5000, ct = 0;
    const push = (k) => { for (let i = 0; i < k; i++) s.inputQueue.push({ clientTick: ++ct, frames: [frame()] }); s.lastClientTick = ct; s._lastInputMs = Date.now(); };
    const step = () => { srv.processBufferedTick(s, tick, sessions); srv.processDeathRespawn(sessions); tick++; };
    for (let i = 0; i < 10; i++) { push(1); step(); }
    kill(s.playerState);
    srv.processDeathRespawn(sessions);
    ok('the kill tick reports deadCounter 0', srv.deathWireTicks(s.playerState) === 0, String(srv.deathWireTicks(s.playerState)));
    tick++;
    // Input arrives at HALF speed: one client tick every second server tick.
    let serverTicks = 0, played = 0;
    while (s.playerState.deathStateTimer > 0 && serverTicks < 400) {
      if (serverTicks % 2 === 0) { push(1); played++; }
      step(); serverTicks++;
      const w = srv.deathWireTicks(s.playerState);
      if (s.playerState.deathStateTimer > 0 && w !== played) { ok('deadCounter equals client ticks played', false, `played ${played} wire ${w}`); break; }
    }
    ok('deadCounter tracked the client ticks played throughout', true);
    ok('respawned after about RESPAWN client ticks', Math.abs(played - (RESPAWN - 1)) <= 1, `played ${played}, respawnTicks ${RESPAWN}`);
    ok('which took about twice as many server ticks', serverTicks >= 2 * (RESPAWN - 2), `${serverTicks} server ticks`);
  }

  console.log('\n── with the setting off, the server clock is used (the old behaviour) ──');
  {
    S.set('deathPlayerClock', false, 'test');
    const s = mk('dc2');
    const sessions = new Map([['dc2', s]]);
    kill(s.playerState);
    let n = 0;
    while (s.playerState.deathStateTimer > 0 && n < 400) { srv.processDeathRespawn(sessions); srv.processBufferedTick(s, 6000 + n, sessions); n++; }
    ok('respawns after RESPAWN server ticks with no input at all', Math.abs(n - (RESPAWN - 1)) <= 1, `${n}`);
    S.set('deathPlayerClock', true, 'test');
  }

  console.log('\n── bots keep the server clock ──');
  {
    const b = mk('bot1', true);
    const sessions = new Map([['bot1', b]]);
    kill(b.playerState);
    let n = 0;
    while (b.playerState.deathStateTimer > 0 && n < 400) { srv.processDeathRespawn(sessions); n++; }
    ok('a bot respawns after RESPAWN server ticks', Math.abs(n - (RESPAWN - 1)) <= 1, `${n}`);
  }

  console.log('\n── a death that skips applyDamage counts from that death, not an old one ──');
  {
    const s = mk('dc3');
    const sessions = new Map([['dc3', s]]);
    let tick = 7000, ct = 0;
    const push = () => { s.inputQueue.push({ clientTick: ++ct, frames: [frame()] }); s.lastClientTick = ct; s._lastInputMs = Date.now(); };
    // an old death long ago, then lots of play
    kill(s.playerState);
    while (s.playerState.deathStateTimer > 0) { push(); srv.processBufferedTick(s, tick++, sessions); srv.processDeathRespawn(sessions); }
    for (let i = 0; i < 200; i++) { push(); srv.processBufferedTick(s, tick++, sessions); srv.processDeathRespawn(sessions); }
    // admin-style kill: timer set directly
    s.playerState.healthPoints = 0; s.playerState.deathStateTimer = 1;
    srv.processDeathRespawn(sessions);
    ok('it does not respawn at once', s.playerState.deathStateTimer > 0, `timer ${s.playerState.deathStateTimer}`);
    ok('and starts counting from 0', srv.deathWireTicks(s.playerState) === 0, String(srv.deathWireTicks(s.playerState)));
  }

  console.log('\n── the respawn does not depend on how far the client runs ahead ──');
  {
    // Tried and reverted: delaying the respawn by the client's lead (8-10 ticks under heavy lag).
    // The client does not time its own respawn — it comes back when the respawn packet ARRIVES,
    // ~lead ticks after the tick it is labelled with, so ~lead comparisons around a respawn fail
    // whenever the server respawns; the delay only kept the player dead 0.45 s longer.
    const LEAD = 9;
    const respawnAfter = (lead) => {
      const s = mk('dl' + lead);
      const sessions = new Map([[s.sessionId, s]]);
      let tick = 9000, ct = 0;
      // Keep LEAD ticks queued: the client is always LEAD ticks ahead of what has been played.
      const push = () => { s.inputQueue.push({ clientTick: ++ct, frames: [frame()] }); s.lastClientTick = ct; s._lastInputMs = Date.now(); srv.notePeerPredictArrival(s, ct, tick); };
      S.set('inputPlaybackMaxBacklog', 40, 'test');
      for (let i = 0; i < lead; i++) push();
      const run = () => { srv._live.globalTick = tick; push(); srv.processBufferedTick(s, tick, sessions); srv.processDeathRespawn(sessions); tick++; };
      for (let i = 0; i < 150; i++) run();
      srv._live.globalTick = tick; kill(s.playerState); srv.processDeathRespawn(sessions);
      let played = 0;
      while (s.playerState.deathStateTimer > 0 && played < 400) { run(); played++; }
      S.set('inputPlaybackMaxBacklog', 8, 'test');
      return played;
    };
    const base = respawnAfter(0), lagged = respawnAfter(LEAD);
    ok(`a client ${LEAD} ticks ahead respawns after the same number of played ticks`, Math.abs(lagged - base) <= 1,
      `no lead: ${base}, lead ${LEAD}: ${lagged}`);
  }

  console.log('\n── a player whose input stops while dead still respawns on time ──');
  {
    const s = mk('dc4');
    const sessions = new Map([['dc4', s]]);
    let ct = 0;
    const play = (t) => { s.inputQueue.push({ clientTick: ++ct, frames: [frame()] }); s._lastInputMs = Date.now(); srv.processBufferedTick(s, t, sessions); };
    for (let i = 0; i < 5; i++) play(8000 + i);
    kill(s.playerState);
    srv.processDeathRespawn(sessions);
    for (let i = 0; i < 10; i++) { play(8100 + i); srv.processDeathRespawn(sessions); }
    const before = s.playerState.deathStateTimer;
    s._lastInputMs = Date.now() - 60000;   // the client went quiet a minute ago
    let n = 0;
    while (s.playerState.deathStateTimer > 0 && n < 400) { srv.processDeathRespawn(sessions); n++; }
    ok('it still respawns, the count carrying on from where it was', s.playerState.deathStateTimer === 0
      && Math.abs(before + n - (S.get('respawnTicks') + 1)) <= 1, `timer was ${before}, then ${n} server ticks`);
  }

  console.log(`\n${pass + fail} assertions: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
