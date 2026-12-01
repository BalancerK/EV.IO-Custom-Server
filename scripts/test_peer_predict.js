/**
 * Peer prediction (peerPredict): what OTHER players are shown of a player whose input is buffered
 * or late. See predictPeerPosition / easedPeerPosition in local_ws_server.js.
 *
 *  - the shadow runs ahead through every queued input, and that guess equals where the
 *    authoritative sim ends up once it plays the same input (it is the same movement code);
 *  - while input is late it carries on with the last-held keys;
 *  - it never touches the authoritative state;
 *  - a correction is eased out instead of shown as one jump.
 *
 * Usage:  node scripts/test_peer_predict.js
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

const frame = (held) => [0, [held, [], [], [0, 0]]];
const pos = (s) => { const p = s.playerState._ps.Qdsukt4; return { x: p.x, y: p.y, z: p.z }; };
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

(async () => {
  await bpw.ready;
  S.set('inputPlayback', true, 'test');
  S.set('inputPlaybackShrinkSec', 0, 'test');

  const s = {
    sessionId: 'pp1', playerId: 'pp1', accepted: true,
    inputQueue: [], playerState: srv.createPlayerSimState({}, 'pp1'),
    lastClientTick: 0, lastProcessedClientTick: -1, _idleTicks: 0, _lastInputMs: Date.now(),
  };
  s.playerState._ownerSid = 'pp1';
  let tick = 1000, ct = 0;
  const push = (held) => { s.inputQueue.push({ clientTick: ++ct, frames: [frame(held)] }); s.lastClientTick = ct; srv.notePeerPredictArrival(s, ct, tick); };
  const step = () => { srv.processBufferedTick(s, tick, new Map([['pp1', s]])); tick++; };

  // settle onto the ground
  for (let i = 0; i < 40; i++) { push([]); step(); }

  console.log('\n── the shadow runs through queued input without touching the real state ──');
  {
    // 6 ticks of running held up and delivered together (a burst): first the silence, then the burst
    for (let i = 0; i < 5; i++) step();
    for (let i = 0; i < 6; i++) push([0]);
    const before = pos(s);
    const guess = srv.predictPeerPosition(s, tick);
    ok('a prediction is made while input is queued', !!guess);
    ok('the authoritative position is untouched', dist(before, pos(s)) === 0, JSON.stringify(pos(s)));
    ok('the guess is ahead of the authoritative position', guess && dist(guess, before) > 1.5,
      guess ? dist(guess, before).toFixed(3) : 'null');
    for (let i = 0; i < 6; i++) step();                 // the real sim plays the same 6 ticks
    ok('and is where the real sim ends up after playing it', guess && dist(guess, pos(s)) < 0.05,
      guess ? `off by ${dist(guess, pos(s)).toFixed(4)}` : 'null');
  }

  console.log('\n── while input is late, the last-held keys carry the player on ──');
  {
    // Section 1 left the test client's clock paused while the queue played out, which a real
    // client never does; start the clock estimate afresh.
    delete s._ppBuckets; delete s._ppLatestCt;
    push([0]); step();                                  // holding forward, queue now empty
    const here = pos(s);
    // the player's clock moves on 4 ticks with nothing arriving
    const guess = srv.predictPeerPosition(s, tick + 4);
    ok('a guess is made with an empty queue', !!guess);
    ok('it moves about four ticks of running', guess && dist(guess, here) > 1.2 && dist(guess, here) < 2.6,
      guess ? dist(guess, here).toFixed(3) : 'null');
    S.set('peerPredictMaxTicks', 2, 'test');
    const capped = srv.predictPeerPosition(s, tick + 4);
    ok('and no further than peerPredictMaxTicks', capped && dist(capped, here) < dist(guess, here) * 0.7,
      capped ? dist(capped, here).toFixed(3) : 'null');
    S.set('peerPredictMaxTicks', 10, 'test');
  }

  console.log('\n── a burst that delivers the guessed ticks does not stall the shown player ──');
  {
    // Steady running, then 4 ticks go missing and arrive together. The guess during the gap and the
    // position once the burst lands must keep advancing one tick of motion per tick.
    for (let i = 0; i < 5; i++) { push([0]); step(); }
    const shown = [];
    for (let i = 0; i < 4; i++) { shown.push(srv.predictPeerPosition(s, tick) || pos(s)); step(); }   // gap: nothing arrives
    for (let i = 0; i < 5; i++) push([0]);   // the burst: the 4 held-up ticks plus this tick's own input
    shown.push(srv.predictPeerPosition(s, tick) || pos(s)); step();
    push([0]); shown.push(srv.predictPeerPosition(s, tick) || pos(s)); step();
    const steps = shown.slice(1).map((p, i) => dist(p, shown[i]));
    ok('every shown step is about one tick of running', steps.every((d) => d > 0.3 && d < 0.6),
      steps.map((d) => d.toFixed(2)).join(' '));
  }

  console.log('\n── a client clock that slows down is followed (syncMode "adaptive") ──');
  {
    // The server can lengthen the client's tick period. Here the client sends one tick every 1.25
    // server ticks with nothing held up: input is never late, so no guessing should build up. An
    // all-time maximum of the offset stayed high and showed the player ~150 ms ahead (VPS bug).
    const c = { sessionId: 'clk' };
    let cct = 0, late = 0, n = 0;
    for (let g = 2000; g < 2400; g++) {
      if (g % 5 !== 4) { cct++; srv.notePeerPredictArrival(c, cct, g); }   // 4 client ticks per 5 server ticks
      if (g >= 2100) { late = Math.max(late, Math.round(g + srv.peerPredictClockOffset(c, g) - c._ppLatestCt)); n++; }
    }
    ok('the clock estimate follows a slower client (no phantom lateness)', late <= 1, `max late ${late} ticks over ${n}`);
  }

  console.log('\n── a correction is eased, not jumped ──');
  {
    const e = { sessionId: 'e' };
    let t = { x: 0, y: 0, z: 0 };
    srv.easedPeerPosition(e, t, true);
    for (let i = 0; i < 5; i++) { t = { x: t.x + 0.45, y: 0, z: 0 }; srv.easedPeerPosition(e, t, false); }
    const last = e._ppShown;
    t = { x: t.x + 0.45 + 3, y: 0, z: 0 };              // a wrong guess: the real input is 3 u further on
    const shown = srv.easedPeerPosition(e, t, false);
    ok('the shown step stays near normal speed', shown.x - last.x < 0.8, (shown.x - last.x).toFixed(3));
    let d = shown;
    for (let i = 0; i < 25; i++) { t = { x: t.x + 0.45, y: 0, z: 0 }; d = srv.easedPeerPosition(e, t, false); }
    ok('and catches up with the real position', Math.abs(d.x - t.x) < 0.05, (t.x - d.x).toFixed(3));
    const far = srv.easedPeerPosition(e, { x: t.x + 20, y: 0, z: 0 }, false);
    ok('a huge correction (a teleport-sized jump) is shown at once', Math.abs(far.x - (t.x + 20)) < 1e-9);
  }

  console.log(`\n${pass + fail} assertions: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
