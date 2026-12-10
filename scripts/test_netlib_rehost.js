/**
 * The WebRTC listener re-hosts its lobby when signaling loses it (netlib_adapter.startNetlibListener).
 *
 * netlib reconnects a dropped signaling socket by itself, but when the signaling service has
 * forgotten us ('reconnect-failed') netlib closes the whole Network, and after ~45 s of outage it
 * gives up ('failed'). Either left the server running with no lobby, invisible to every player,
 * until someone restarted it. Signaling being down at startup did the same.
 *
 * Runs against a stand-in for netlib's Network, so each case is quick and deterministic.
 *
 * Usage:  node scripts/test_netlib_rehost.js
 */
'use strict';

const { EventEmitter } = require('events');
const { startNetlibListener } = require('../netlib_adapter');

let pass = 0, fail = 0;
function ok(desc, cond, detail = '') {
  if (cond) { console.log(`  ✓ ${desc}`); pass++; }
  else { console.error(`  ✗ ${desc}${detail ? ' — ' + detail : ''}`); fail++; }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A stand-in signaling service: which lobbies exist, and whether it is reachable.
const signaling = { up: true, lobbies: new Set(), seq: 0, networks: [] };

class FakeNetwork extends EventEmitter {
  constructor() {
    super();
    this.id = `peer${++signaling.seq}`;
    this.closed = false;
    signaling.networks.push(this);
    // (hung: accepts the socket, never answers — a wedged signaling store)
    setTimeout(() => { if (signaling.hung) return; signaling.up ? this.emit('ready') : this.emit('failed'); }, 5);
  }
  async create() { if (signaling.hungCreate) return new Promise(() => {}); const code = `lobby${signaling.seq}`; signaling.lobbies.add(code); this.code = code; return code; }
  async list(filter) { return [...signaling.lobbies].filter((c) => !filter || !filter.code || c === filter.code).map((code) => ({ code })); }
  close(reason) { if (this.closed) return; this.closed = true; this.emit('close', reason); }
  send() {}
}

(async () => {
  const lobbies = [];
  const quiet = () => {};
  const start = () => startNetlibListener({
    gameId: 'g', signalingUrl: 'ws://x', onConnection: () => {},
    NetworkImpl: FakeNetwork, restartDelaysMs: [20, 40, 80],
    onLobby: (code) => lobbies.push(code), log: quiet, logError: quiet,
  });

  console.log('\n── a normal start hosts one lobby ──');
  const h = await start();
  ok('the handle reports the lobby', h.lobbyCode && h.lobbyCode === lobbies[0], `${h.lobbyCode}`);

  console.log('\n── netlib closes the network (signaling forgot us): a new lobby is hosted ──');
  {
    const before = h.lobbyCode;
    h.network.close('reconnect failed');
    ok('the old lobby is dropped at once', h.lobbyCode === null, String(h.lobbyCode));
    await sleep(100);
    ok('a new lobby is hosted', h.lobbyCode && h.lobbyCode !== before, `${before} -> ${h.lobbyCode}`);
    ok('on a new network', h.network && !h.network.closed && h.restarts === 1, `restarts ${h.restarts}`);
  }

  console.log('\n── netlib gives up reconnecting: a new lobby is hosted ──');
  {
    const before = h.lobbyCode, old = h.network;
    h.network.emit('failed');
    await sleep(100);
    ok('a new lobby is hosted', h.lobbyCode && h.lobbyCode !== before, `${before} -> ${h.lobbyCode}`);
    ok('and the old network was closed', old.closed);
  }

  console.log('\n── after a reconnect, the lobby is checked ──');
  {
    const kept = h.lobbyCode;
    h.network.emit('signalingreconnected');
    await sleep(100);
    ok('a lobby that survived is kept', h.lobbyCode === kept, `${kept} -> ${h.lobbyCode}`);
    signaling.lobbies.delete(kept);                 // signaling restarted and lost it
    h.network.emit('signalingreconnected');
    await sleep(100);
    ok('a lobby signaling lost is re-hosted', h.lobbyCode && h.lobbyCode !== kept, `${kept} -> ${h.lobbyCode}`);
  }

  console.log('\n── signaling down: retries with backoff until it is back ──');
  {
    signaling.up = false;
    const before = h.restarts;
    h.network.close('reconnect failed');
    await sleep(250);
    ok('keeps retrying while signaling is down', h.restarts - before >= 3 && h.lobbyCode === null, `${h.restarts - before} attempts`);
    signaling.up = true;
    await sleep(200);
    ok('and hosts a lobby once it is back', !!h.lobbyCode, String(h.lobbyCode));
  }

  console.log('\n── closing the handle stops everything ──');
  {
    const n = signaling.networks.length;
    h.close();
    await sleep(150);
    ok('no new network after close', signaling.networks.length === n, `${signaling.networks.length - n} new`);
  }

  console.log('\n── signaling down at startup: the server still comes up, and hosts once it can ──');
  {
    signaling.up = false;
    const h2 = await start();
    ok('start resolves without a lobby', h2.lobbyCode === null);
    signaling.up = true;
    await sleep(150);
    ok('then hosts one', !!h2.lobbyCode, String(h2.lobbyCode));
    h2.close();
  }

  console.log('\n── signaling accepts but never answers (wedged store): the server gives up on that attempt and retries ──');
  {
    const startHung = () => startNetlibListener({
      gameId: 'g', signalingUrl: 'ws://x', onConnection: () => {},
      NetworkImpl: FakeNetwork, restartDelaysMs: [20, 40, 80], startTimeoutMs: 60,
      onLobby: (code) => lobbies.push(code), log: quiet, logError: quiet,
    });
    signaling.hung = true;
    const t0 = Date.now();
    const h3 = await startHung();
    ok('start returns (no endless wait)', Date.now() - t0 < 1000, `${Date.now() - t0} ms`);
    ok('no lobby while signaling is wedged', h3.lobbyCode === null);
    const tries = signaling.networks.length;
    await sleep(250);
    ok('it keeps retrying', signaling.networks.length > tries, `${signaling.networks.length - tries} more attempts`);
    signaling.hung = false;
    await sleep(300);
    ok('hosts a lobby once signaling answers again', !!h3.lobbyCode, String(h3.lobbyCode));
    h3.close();

    // the same when the socket is ready but creating the lobby never returns
    signaling.hungCreate = true;
    const h4 = await startHung();
    ok('a lobby create that never returns does not hang the start', h4.lobbyCode === null);
    signaling.hungCreate = false;
    await sleep(400);
    ok('and it hosts once create works', !!h4.lobbyCode, String(h4.lobbyCode));
    h4.close();
  }

  console.log(`\n${pass + fail} assertions: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
