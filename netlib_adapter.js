'use strict';

// netlib_adapter.js — WebRTC transport for the game socket, running ALONGSIDE the existing
// `ws`-based WebSocketServer (see the netlib migration plan). Wraps each connected netlib
// peer in an EventEmitter shaped enough like a `ws` WebSocket that local_ws_server.js's
// existing connection-handling code — built entirely around that library's interface —
// needs no changes at all. This file is the ONLY place in the server that knows netlib or
// WebRTC exists; everything past "how do bytes get from A to B" is untouched.
//
// `vendor/netlib.js` is a BUILD ARTIFACT, copied from `../netlib-vendor/dist/netlib.js`
// (itself a pinned, modified fork of proofnetworks/netlib — see that directory's
// VENDORED.md) so that `server/` stays self-contained and deployable via the existing
// deploy/sync.sh, which only syncs this directory. Rebuild it there and re-copy; do not
// hand-edit the copy.
//
// PROTOCOL SAFETY NOTE: netlib's receiver inspects the FIRST BYTE of any incoming binary
// message to detect its own internal tagged formats (sendJSON=0x01, sendAuto's
// 0x02-0x04 — see lib/peer.ts's onmessage handler in the vendored source). We never call
// sendJSON/sendAuto ourselves, and the one binary payload this protocol ever sends (the
// msgpack-encoded tick body, appendPlayerTickBody's output) is always a msgpack ARRAY,
// whose leading byte is always >= 0x90 (fixarray) or 0xdc/0xdd (array16/32) — never
// 0x01-0x04 — so this cannot collide in practice. If a future change ever sends binary
// data that is NOT a msgpack array on this transport, re-verify this note still holds.

const EventEmitter = require('events');
let RTC_IMPL = null;   // set by ensureWebRtcPolyfill

const WS_CONNECTING = 0;
const WS_OPEN = 1;
const WS_CLOSING = 2;
const WS_CLOSED = 3;

// Every lobby this server creates carries this in customData, so a client can find the
// right one via list()-filtering and pin its idea of "the server" to whichever peer's id
// is named here — NOT to netlib's own `leader` field, which is real but electable (see the
// migration plan for why that matters), and NOT to a `creator` field, which does not exist
// in this version of the library despite being documented in its README.
const LOBBY_APP_MARKER = 'evio-custom-server';

// The data channels, by label in this order (netlib numbers them 0, 1, 2 and both ends must agree on
// the labels, so none may be added, removed or reordered). netlib's own "unreliable" is ORDERED with
// no retransmits: when one packet is lost, every later one waits in the receiver's SCTP stack until
// the sender gives the lost one up (a fast-retransmit round, ~1 RTT plus a few packets), then they all
// arrive at once — a hitch, then a burst of 3-4 states the client throws away to catch up. Unordered
// delivers each packet the moment it lands. Ordering is a sending-side choice per message, so a peer
// still on the old setting talks to this one without trouble.
// EVIO_RTC_ORDERED=1 restores netlib's ordered channel.
const RTC_DATA_CHANNELS = {
  reliable: { ordered: true },
  unreliable: process.env.EVIO_RTC_ORDERED === '1' ? { ordered: true, maxRetransmits: 0 } : { ordered: false, maxRetransmits: 0 },
  control: { ordered: false },
};

// ── The ws-compatible peer wrapper ──────────────────────────────────────────────────────
class NetlibPeerSocket extends EventEmitter {
  constructor(network, peer, remoteLabel) {
    super();
    this._network = network;
    this._peer = peer;
    this._closed = false;
    this.readyState = WS_OPEN; // a peer only reaches us once netlib itself calls it 'connected'
    this.isAlive = true; // read/written by the existing heartbeat sweep, same as a real ws socket
    // Stand-in for req.socket.remoteAddress/remotePort — a netlib peer has no IP the way a raw
    // TCP/WS connection does (WebRTC negotiates its own transport underneath); per-peer-id is
    // already a unique, server-assigned identifier, so IP-based admission checks (rate limits,
    // maxConnectionsPerIp) are given this instead. Documented Phase-1 limitation, not a bypass:
    // those checks still run, they just key on the peer id rather than a shared residential IP.
    this.remoteLabel = remoteLabel;
  }

  get OPEN() { return WS_OPEN; }
  get CONNECTING() { return WS_CONNECTING; }
  get CLOSING() { return WS_CLOSING; }
  get CLOSED() { return WS_CLOSED; }

  // WebRTC data channels DO expose bufferedAmount natively, but netlib's Peer does not surface
  // it through its own public API, so there is nothing real to read here. Reporting 0
  // unconditionally means SEND_BUFFER_SKIP_BYTES's skip logic never engages for netlib peers in
  // this phase — a known, deliberate simplification, not an oversight (see the migration plan).
  // It matters less here than it did for the WS transport: the unreliable channel drops under
  // real congestion instead of queuing without bound the way a TCP socket does, which is a large
  // part of why this migration exists in the first place.
  get bufferedAmount() { return 0; }

  send(data, opts) {
    if (this.readyState !== WS_OPEN) return;
    // Routing rule from the migration plan: per-tick state/input (binary, msgpack) tolerates
    // loss by design already (a skip already behaves "like a dropped packet" in the existing
    // protocol) — unreliable channel, which is the actual fix for head-of-line blocking. Join,
    // chat, RPCs and admin/control messages (always plain strings here) need guaranteed ordered
    // delivery — reliable channel. This is transport routing, not a protocol change: the exact
    // same bytes/string are sent either way.
    const channel = (opts && opts.binary) ? 'unreliable' : 'reliable';
    try {
      this._network.send(channel, this._peer.id, data);
    } catch (err) {
      this.emit('error', err);
    }
  }

  close(code, reason) {
    if (this.readyState === WS_CLOSED) return;
    this.readyState = WS_CLOSING;
    try { this._peer.close(reason); } catch (_) {}
    // Several existing call sites do `s.ws.close(...)` then immediately act as though the
    // connection is gone (e.g. session cleanup) — finishing synchronously here matches how those
    // call sites already assume a real ws.close() behaves close enough to synchronous for their
    // purposes, rather than waiting for netlib's own async 'disconnected' event.
    this._finishClose(code, reason);
  }

  terminate() { this.close(1006, 'terminated'); }

  // No native ping/pong over a data channel (unlike raw WebSocket). Emulated with a tiny
  // reliable control message; the receiving end's message router (see wrapPeer below) replies
  // automatically and synthesizes a 'pong' event on ITS OWN socket for the heartbeat sweep on
  // that side — mirroring what a real WS pong frame does, without needing one to exist.
  ping() {
    if (this.readyState !== WS_OPEN) return;
    try { this._network.send('reliable', this._peer.id, PING_CONTROL_MESSAGE); } catch (_) {}
  }

  _finishClose(code, reason) {
    if (this._closed) return;
    this._closed = true;
    this.readyState = WS_CLOSED;
    this.emit('close', Number.isFinite(code) ? code : 1000, reason || '');
  }
}

// Reserved control-message strings, distinct from anything the real wire protocol ever sends
// (which is always `;`/`` ` ``-prefixed JSON, or a msgpack array — never these exact literal
// strings) — used only for the synthetic ping/pong emulated above.
const PING_CONTROL_MESSAGE = '\u0000EVIO_PING';
const PONG_CONTROL_MESSAGE = '\u0000EVIO_PONG';

// ── Test-map transfer ───────────────────────────────────────────────────────────────────
// A test map (uploaded from the dashboard, kept only in memory — see map_loader.js) has no public
// URL a WebRTC peer can necessarily reach, so a peer joined over netlib asks for it over the lobby's
// own reliable channel instead, in windows of chunks it requests one at a time (the asking side
// paces the transfer, so a slow link never builds up a huge send buffer):
//   peer -> server   \0EVIO_TM_REQ|<key>|<first chunk>|<count>
//   server -> peer   \0EVIO_TM|<key>|<index>|<total chunks>|<file size>|<base64 bytes>   (one per chunk)
//                    \0EVIO_TM_ERR|<key>|<reason>                                          (unknown key)
// The extension implements the same messages on both sides (background.js), so it can fetch a
// test map from this server or from another extension host alike. None of these strings ever
// reaches the game protocol.
const TEST_MAP_REQ_PREFIX = '\u0000EVIO_TM_REQ|';
const TEST_MAP_CHUNK_PREFIX = '\u0000EVIO_TM|';
const TEST_MAP_ERR_PREFIX = '\u0000EVIO_TM_ERR|';
const TEST_MAP_CHUNK_BYTES = 48 * 1024;   // 64 KiB once base64'd: well under WebRTC's message size limit
const TEST_MAP_MAX_WINDOW = 32;

/** Reply to one test-map request with the chunks it asked for. `bytesFor(key)` -> Buffer | null. */
function answerTestMapRequest(data, bytesFor, send) {
  const [key, fromRaw, countRaw] = data.slice(TEST_MAP_REQ_PREFIX.length).split('|');
  const buf = /^[0-9a-f]{32}$/.test(key || '') ? bytesFor(key) : null;
  if (!buf) {
    send(TEST_MAP_ERR_PREFIX + String(key || '').replace(/[^0-9a-f]/g, '').slice(0, 32) + '|this server is not hosting that test map');
    return 0;
  }
  const total = Math.ceil(buf.length / TEST_MAP_CHUNK_BYTES);
  const from = Math.max(0, Math.floor(Number(fromRaw) || 0));
  const count = Math.min(TEST_MAP_MAX_WINDOW, Math.max(1, Math.floor(Number(countRaw) || 1)));
  let sent = 0;
  for (let i = from; i < Math.min(total, from + count); i++) {
    const part = buf.subarray(i * TEST_MAP_CHUNK_BYTES, (i + 1) * TEST_MAP_CHUNK_BYTES);
    send([TEST_MAP_CHUNK_PREFIX + key, i, total, buf.length, Buffer.from(part).toString('base64')].join('|'));
    sent++;
  }
  return sent;
}

// ── Network bootstrap ───────────────────────────────────────────────────────────────────
// Polyfills the WebRTC globals netlib's browser-oriented source calls directly (`new
// RTCPeerConnection(...)`, `new WebSocket(...)`) with no injection point of their own — see
// lib/peer.ts and lib/signaling.ts in the vendored source. Node 20+ already has a native
// global WebSocket (used for the signaling connection itself), so only RTCPeerConnection needs
// a real polyfill, via @roamhq/wrtc (the same package the vendored library's own test suite
// uses for exactly this — see netlib-vendor/README.md's "Star topology" section).
// Which WebRTC implementation backs netlib's browser-style RTCPeerConnection.
//
// node-datachannel (libdatachannel) is the default. @roamhq/wrtc's RTCDataChannel.send() is a
// synchronous call that waits on the library's own network thread, and with real internet peers on
// the Linux VPS that wait was 47-78 ms PER SEND (measured: broadcast "maxSend" on every TICK OVERRUN,
// while the CPU sat 94% idle) — the server froze for whole ticks and both players felt it as lag at
// 70-80 ms ping. libdatachannel queues the message and returns. EVIO_RTC_IMPL=wrtc goes back; if
// node-datachannel cannot load (no prebuilt binary for the platform) wrtc is used instead.
// node-datachannel's browser-style RTCPeerConnection (0.33.x) differs from a browser in three ways
// netlib depends on, each of which stopped peers from ever connecting (two netlib peers on the VPS
// signaling: "connecting" forever):
//  1. it never fires 'negotiationneeded' — the flag that gates it starts as false, not null — and
//     netlib only sends its offer from that event;
//  2. remote ICE candidates that arrive before the remote description throw ("Got a remote candidate
//     without remote description") instead of being held, as browsers do;
//  3. restartIce() throws "Not implemented" (netlib calls it when a connection drops).
// This subclass restores the browser behaviour for all three; with it, the same two peers connect
// in ~0.2 s and both channels deliver in both directions.
function ndcCompatPeerConnection(Base) {
  return class extends Base {
    constructor(config) {
      super(config);
      this._evioHasRemote = false;
      this._evioEarlyCandidates = [];
      this._evioAnnounced = false;
    }
    createDataChannel(label, opts) {
      const ch = super.createDataChannel(label, opts);
      if (!this._evioAnnounced) {
        this._evioAnnounced = true;
        setTimeout(() => { try { this.dispatchEvent(new Event('negotiationneeded')); } catch (_) {} }, 0);
      }
      return ch;
    }
    async setRemoteDescription(description) {
      const r = await super.setRemoteDescription(description);
      this._evioHasRemote = true;
      const early = this._evioEarlyCandidates;
      this._evioEarlyCandidates = [];
      for (const c of early) { try { await super.addIceCandidate(c); } catch (_) {} }
      return r;
    }
    async addIceCandidate(candidate) {
      if (!this._evioHasRemote) { this._evioEarlyCandidates.push(candidate); return; }
      return super.addIceCandidate(candidate);
    }
    restartIce() { /* not implemented by node-datachannel; the connection's own ICE keeps going */ }
  };
}

function ensureWebRtcPolyfill() {
  if (!globalThis.RTCPeerConnection) {
    let impl = null;
    if (process.env.EVIO_RTC_IMPL !== 'wrtc') {
      try { impl = require('node-datachannel/polyfill'); RTC_IMPL = 'node-datachannel'; }
      catch (err) { console.warn(`[netlib] node-datachannel unavailable (${err && err.message}); using @roamhq/wrtc`); }
    }
    if (!impl) { impl = require('@roamhq/wrtc'); RTC_IMPL = 'wrtc'; }
    globalThis.RTCPeerConnection = RTC_IMPL === 'node-datachannel' ? ndcCompatPeerConnection(impl.RTCPeerConnection) : impl.RTCPeerConnection;
    globalThis.RTCSessionDescription = impl.RTCSessionDescription;
    globalThis.RTCIceCandidate = impl.RTCIceCandidate;
    console.log(`[netlib] WebRTC implementation: ${RTC_IMPL}`);
  }
  // netlib's signaling connection does a plain browser-style `new WebSocket(url)` (see
  // lib/signaling.ts's connect()). Node only ships a global WebSocket from v22 — found live on
  // this VPS's Node v20.20.2 (`ReferenceError: WebSocket is not defined`, thrown from inside
  // netlib.js itself, well past this file's own code, on every netlib listener start attempt).
  // The `ws` package is already a dependency of this project for the real game socket; its
  // top-level `WebSocket` export is the browser-API-compatible wrapper (not the server class),
  // so it drops in here with no other change needed.
  if (!globalThis.WebSocket) {
    globalThis.WebSocket = require('ws').WebSocket;
  }
}

// Starts the netlib Network, creates (or, on failure, discovers-and-verifies) our lobby, and
// calls `onConnection(fakeWs, fakeReq)` for every peer that joins — the exact same shape
// `wss.on("connection", (ws, req) => ...)` already uses, so the caller can feed it into the
// identical connection-handling code path with zero changes there.
//
// `fakeReq` carries only what local_ws_server.js's connection handler actually reads from a
// real req (checked against its call sites): `.socket.remoteAddress`/`.remotePort` and
// `.headers`. A WebRTC peer has neither a real remote IP the way a TCP connection does nor
// HTTP headers at all — remoteAddress is set to a synthetic, uniquely-identifying label
// (`netlib:<peerId>`) instead, and headers is empty. IP-scoped admission checks therefore key
// on the peer id rather than a shared residential IP for netlib connections specifically; see
// NetlibPeerSocket's own comment for why this is an accepted Phase-1 simplification, not a
// bypass of those checks.
// SUPERVISED: the listener survives the signaling service going away. netlib reconnects a dropped
// signaling socket by itself (the server recognises the returning peer by id + secret), but two
// outcomes left this server with no lobby for good, still running, invisible to every player:
//   - 'reconnect-failed': signaling had already forgotten us (down too long), so netlib CLOSES the
//     whole Network;
//   - 'failed': netlib gives up after ~42 reconnect attempts (roughly 45 s of outage).
// Signaling unreachable at startup was the same story (the start promise rejected, nothing retried).
// Each of those now tears the Network down and hosts a fresh lobby, retrying with backoff. After a
// successful reconnect the lobby is looked up by code, and re-hosted if signaling lost it.
// Players connected through a lost Network are disconnected (their peer connections close with it);
// they rejoin the new lobby the way they found the first one.
//
// Returns a handle whose `network` and `lobbyCode` follow the CURRENT generation.
const DEFAULT_RESTART_DELAYS_MS = [2000, 5000, 10000, 20000, 30000, 60000];
// How long signaling may take to say 'ready' (or 'failed'), and to create our lobby. Signaling
// that accepts the socket but never answers (seen 2026-12-09: its Postgres had been restarted by
// an unattended upgrade and its store was wedged) used to leave the server waiting forever with
// no lobby and nothing in the log. Past the deadline the attempt is dropped and retried.
const DEFAULT_START_TIMEOUT_MS = 30000;

/** `promise`, or a rejection naming `what` once `ms` pass first. */
function withDeadline(promise, ms, what) {
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} did not answer within ${Math.round(ms / 1000)}s`)), ms); });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

async function startNetlibListener(opts) {
  const {
    gameId,
    signalingUrl,
    maxPlayers = 32,
    hostName,
    onConnection,
    log = console.log,
    logError = console.error,
    // Test-map bytes by key (see the test-map transfer note above); defaults to map_loader.js's.
    testMapBytes = (key) => require('./map_loader').testMapBytes(key),
    // Called with the new lobby code every time a lobby is (re-)hosted.
    onLobby = () => {},
    // For tests: a stand-in for netlib's Network, and quicker retries.
    NetworkImpl,
    restartDelaysMs = DEFAULT_RESTART_DELAYS_MS,
    startTimeoutMs = DEFAULT_START_TIMEOUT_MS,
  } = opts || {};

  if (!gameId) throw new Error('startNetlibListener: gameId is required');
  if (!signalingUrl) throw new Error('startNetlibListener: signalingUrl is required');
  if (typeof onConnection !== 'function') throw new Error('startNetlibListener: onConnection is required');

  let Network = NetworkImpl;
  let DefaultRTCConfiguration = {};
  if (!Network) {
    ensureWebRtcPolyfill();
    // eslint-disable-next-line global-require -- deferred until actually enabled, matching the
    // rest of this codebase's `_maybeStart*` pattern for optional subsystems.
    ({ Network, DefaultRTCConfiguration } = require('./vendor/netlib.js'));
  }

  const state = { network: null, lobbyCode: null, stopped: false, generation: 0, attempt: 0, timer: null, restarts: 0 };
  const sockets = new Map(); // peer.id -> NetlibPeerSocket (current generation)

  // One Network + lobby. Resolves once the lobby is up; rejects if this generation fails to start.
  async function startGeneration() {
    const gen = ++state.generation;
    const network = new Network(gameId, DefaultRTCConfiguration, signalingUrl);
    network.dataChannels = RTC_DATA_CHANNELS;   // before any peer exists: channels are made per peer
    state.network = network;
    const current = () => gen === state.generation && !state.stopped;

    function wrapPeer(peer) {
      const label = `netlib:${peer.id}`;
      const sock = new NetlibPeerSocket(network, peer, label);
      sockets.set(peer.id, sock);
      const fakeReq = { socket: { remoteAddress: label, remotePort: 0 }, headers: {} };
      try {
        onConnection(sock, fakeReq);
      } catch (err) {
        logError('[netlib] onConnection handler threw', err);
        try { sock.close(1011, 'internal error'); } catch (_) {}
      }
      return sock;
    }

    network.on('connected', (peer) => {
      if (!current()) return;
      log(`[netlib] peer connected: ${peer.id}`);
      wrapPeer(peer);
    });

    network.on('disconnected', (peer) => {
      const sock = sockets.get(peer.id);
      sockets.delete(peer.id);
      if (sock) sock._finishClose(1000, 'peer disconnected');
    });

    network.on('message', (peer, channel, data) => {
      const sock = sockets.get(peer.id);
      if (!sock) return; // message from a peer we never finished wrapping (or already closed)
      if (data === PING_CONTROL_MESSAGE) {
        try { network.send('reliable', peer.id, PONG_CONTROL_MESSAGE); } catch (_) {}
        return;
      }
      if (data === PONG_CONTROL_MESSAGE) {
        sock.isAlive = true;
        sock.emit('pong');
        return;
      }
      if (typeof data === 'string' && data.startsWith(TEST_MAP_REQ_PREFIX)) {
        try {
          answerTestMapRequest(data, testMapBytes, (msg) => network.send('reliable', peer.id, msg));
        } catch (err) { logError('[netlib] test map request failed', err); }
        return;
      }
      // isBinary mirrors what `ws` itself reports: true for anything that isn't a plain string.
      // Real WebRTC data channels always deliver non-string payloads as ArrayBuffer — never a
      // Node Buffer — so this covers both this-process-is-the-Node-signaling-peer's own binary
      // sends AND anything a browser peer ever sends.
      const isBinary = typeof data !== 'string';
      sock.emit('message', isBinary ? Buffer.from(data) : data, isBinary);
    });

    network.on('rtcerror', (err) => logError('[netlib] rtc error', err));
    network.on('signalingerror', (err) => logError('[netlib] signaling error', err));

    await withDeadline(new Promise((resolve, reject) => {
      const onReady = () => { network.off('failed', onFailed); resolve(); };
      const onFailed = () => { network.off('ready', onReady); reject(new Error('netlib signaling failed')); };
      network.once('ready', onReady);
      network.once('failed', onFailed);
    }), startTimeoutMs, 'signaling (ready)');
    if (!current()) { try { network.close('superseded'); } catch (_) {} return; }

    log(`[netlib] ready, peer id = ${network.id}`);

    const lobbyCode = await withDeadline(joinOrCreateOwnLobby(network, { maxPlayers, hostName, log, logError }), startTimeoutMs, 'signaling (lobby create)');
    if (!current()) { try { network.close('superseded'); } catch (_) {} return; }
    state.lobbyCode = lobbyCode;
    log(`[netlib] hosting lobby ${lobbyCode} as the authoritative peer (id ${network.id})`);
    try { onLobby(lobbyCode); } catch (err) { logError('[netlib] onLobby handler threw', err); }

    // From here on, losing the Network or the lobby means hosting a new one.
    network.on('close', (reason) => { if (current()) scheduleRestart(`network closed (${reason || 'no reason'})`); });
    network.on('failed', () => { if (current()) scheduleRestart('signaling gave up reconnecting'); });
    network.on('signalingreconnected', async () => {
      if (!current()) return;
      log(`[netlib] signaling reconnected — checking lobby ${lobbyCode} still exists`);
      try {
        const found = await network.list({ code: lobbyCode }, {}, 1);
        if (!current()) return;
        if (Array.isArray(found) && found.some((l) => l && l.code === lobbyCode)) log(`[netlib] lobby ${lobbyCode} still listed`);
        else scheduleRestart(`lobby ${lobbyCode} no longer listed after reconnect`);
      } catch (err) {
        logError('[netlib] lobby check after reconnect failed', err);
      }
    });
    state.attempt = 0;
  }

  function closeGeneration(reason) {
    const old = state.network;
    for (const sock of sockets.values()) { try { sock._finishClose(1001, reason); } catch (_) {} }
    sockets.clear();
    if (old) {
      try { old.close(reason); } catch (_) {}
      try { if (old.signaling) old.signaling.close(); } catch (_) {}
    }
  }

  function scheduleRestart(reason) {
    if (state.stopped || state.timer) return;
    state.generation++;              // everything from the old Network is now stale
    closeGeneration(reason);
    state.lobbyCode = null;
    const delay = restartDelaysMs[Math.min(state.attempt, restartDelaysMs.length - 1)];
    state.attempt++;
    logError(`[netlib] ${reason} — hosting a new lobby in ${Math.round(delay / 1000)}s (attempt ${state.attempt})`);
    state.timer = setTimeout(async () => {
      state.timer = null;
      if (state.stopped) return;
      state.restarts++;
      try { await startGeneration(); } catch (err) { scheduleRestart(`restart failed: ${err.message}`); }
    }, delay);
  }

  const handle = {
    get network() { return state.network; },
    get lobbyCode() { return state.lobbyCode; },
    get restarts() { return state.restarts; },
    close() {
      state.stopped = true;
      if (state.timer) { clearTimeout(state.timer); state.timer = null; }
      for (const sock of sockets.values()) { try { sock.close(1001, 'server shutting down'); } catch (_) {} }
      sockets.clear();
      try { if (state.network) state.network.close(); } catch (_) {}
    },
  };

  try {
    await startGeneration();
  } catch (err) {
    // Signaling unreachable at startup: keep trying in the background instead of giving up.
    scheduleRestart(`could not start (${err.message})`);
  }
  return handle;
}

// Always tries create() first — every call gets a fresh, server-assigned random code (there is
// no way to request a specific one; see LobbySettings in the vendored types), so a PREVIOUS run
// of this same server cannot collide with a code THIS run picks. create() only fails (returns
// '', per the vendored source — it does not throw) on a genuine signaling/store problem, in
// which case this retries a few times with a short backoff rather than silently falling back to
// joining an unrelated lobby, which would be a real authority-model change, not a transient
// hiccup.
async function joinOrCreateOwnLobby(network, { maxPlayers, hostName, log, logError }) {
  const attempts = 5;
  for (let i = 0; i < attempts; i++) {
    const code = await network.create({
      maxPlayers,
      // Required for client-side discovery: the signaling server's list() query filters on
      // `public = true` at the store level (internal/signaling/stores/postgres.go) — a private
      // lobby is simply invisible to list(), full stop, regardless of any customData filter
      // passed alongside it. Not a weaker trust model than the WS transport: "public" here only
      // means "returned by list()", not "guessable" — the actual authority check is the
      // customData.serverPeerId verification every client performs after list()+join().
      public: true,
      canUpdateBy: 'creator',
      customData: {
        app: LOBBY_APP_MARKER, serverPeerId: network.id,
        // Read by any lobby-browser the same way — e.g. the EV.IO UI Enhancer extension's own
        // Self-Hosted tab, which displays customData.hostName for a player-hosted lobby too.
        hostName: hostName || undefined,
      },
    });
    if (code) return code;
    logError(`[netlib] create() attempt ${i + 1}/${attempts} failed, retrying shortly`);
    await new Promise((r) => setTimeout(r, 1000 * (i + 1)));
  }
  throw new Error('netlib: could not create a lobby after retries — refusing to start without one');
}

module.exports = {
  startNetlibListener,
  DEFAULT_RESTART_DELAYS_MS,
  DEFAULT_START_TIMEOUT_MS,
  NetlibPeerSocket,
  LOBBY_APP_MARKER,
  RTC_DATA_CHANNELS,
  PING_CONTROL_MESSAGE,
  PONG_CONTROL_MESSAGE,
  answerTestMapRequest,
  TEST_MAP_REQ_PREFIX,
  TEST_MAP_CHUNK_PREFIX,
  TEST_MAP_ERR_PREFIX,
  TEST_MAP_CHUNK_BYTES,
};
