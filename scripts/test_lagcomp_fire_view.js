/**
 * A shot's lag-comp rewind uses the view ticks of the input that FIRED, not the newest packet.
 *
 * With inputPlayback a player's input waits in a queue, so the input being played is older than
 * the newest one received. The rewind read the newest packet's view ticks, putting targets 1-2 ticks
 * off from where the shooter saw them: measured, 18 of 31 hits the client predicted on a laggy target
 * were missed by the server, while the server's own ray agreed with the client's to 0.04 deg.
 *
 * Usage:  node scripts/test_lagcomp_fire_view.js
 */
'use strict';

process.env.EVIO_ADMIN = '0';
process.env.EVIO_CLICK_TO_PLAY = '0';

const srv = require('../local_ws_server');
const bpw = require('../physics_world');

let pass = 0, fail = 0;
function ok(desc, cond, detail = '') {
  if (cond) { console.log(`  ✓ ${desc}`); pass++; }
  else { console.error(`  ✗ ${desc}${detail ? ' — ' + detail : ''}`); fail++; }
}

(async () => {
  await bpw.ready;
  const mk = (id) => {
    const s = { sessionId: id, playerId: id, accepted: true, inputQueue: [], playerState: srv.createPlayerSimState({}, id) };
    s.playerState._ownerSid = id;
    return s;
  };
  const shooter = mk('sh'), target = mk('tg');
  const sessions = new Map([['sh', shooter], ['tg', target]]);
  // The target ran along x: at server tick T it was at x = T - 100.
  for (let t = 100; t <= 140; t++) {
    const p = target.playerState._ps.Qdsukt4; p.x = t - 100; p.y = 0; p.z = 0;
    srv.recordPositionSnapshot(target, t);
  }
  const live = { ...target.playerState._ps.Qdsukt4 };
  const sp = shooter.playerState;
  // Newest packet received: the client was drawing ticks 139-140. The input being PLAYED (queued
  // three ticks earlier) fired while it was drawing 135-136, at alpha 0.5.
  sp._viewPrevServerTick = 139; sp._viewServerTick = 140;
  sp._simClientTick = 50;
  sp._simFrameViewTicks = [136]; sp._simFramePrevViewTicks = [135];
  sp._fireAlpha = 0.5;
  sp._ps.Q7q6byi = 7; sp._sendsFirePulse = true;   // a real player: has a physics id, sends the fire pulse
  srv.serverShotSidSuffix(sp, [[0.5, [[18], [18], [], [0, 0]]]]);

  console.log('\n── the rewind follows the firing input ──');
  let seen = null;
  srv.withLagComp(sp, sessions, () => { seen = { ...target.playerState._ps.Qdsukt4 }; });
  ok('the target is rewound to where the shooter saw it when it fired (x 35.5)', seen && Math.abs(seen.x - 35.5) < 1e-6,
    seen ? `x ${seen.x} (the newest packet would give 39.5)` : 'no rewind');
  ok('and put back afterwards', Math.abs(target.playerState._ps.Qdsukt4.x - live.x) < 1e-9);

  console.log('\n── without a firing input this tick, the newest view is the fallback ──');
  sp._simClientTick = 51;    // a later played tick that did not fire
  srv.withLagComp(sp, sessions, () => { seen = { ...target.playerState._ps.Qdsukt4 }; });
  ok('rewinds to the newest view (x 39.5)', seen && Math.abs(seen.x - 39.5) < 1e-6, seen ? `x ${seen.x}` : 'no rewind');

  console.log(`\n${pass + fail} assertions: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
