/**
 * map_loader.js — on-demand map catalogue, download, and physics build.
 *
 * WHY ON DEMAND
 * ─────────────
 * ev.io ships ~50 maps and the .evmap files total a few hundred MB. Shipping them all would make
 * the server repo huge and deployment slow, and almost all of them would never be used in a given
 * session. So maps are fetched from ev.io's CDN the first time they are selected, converted to a
 * collision world in memory, and cached on disk (map_cache/, gitignored) for next time.
 *
 * WHAT A MAP ACTUALLY NEEDS
 * ─────────────────────────
 * Only the .evmap file. The parser produces both the collision triangles AND the spawn points, so
 * there is NO heightmap to build — bishop_heightmap.json exists solely for the legacy hand-rolled
 * fallback sim, which never runs on the extracted-physics path. That is what makes runtime map
 * loading cheap: parse once (~0.5s for Bishop's 16.7k triangles) and keep the world in memory.
 *
 * The catalogue comes from the same JSONAPI payload the client uses
 * (server/maps.json): `data[]` are the map nodes and `included[]` holds the file
 * entities, joined via relationships.field_map.data.id.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const https = require('https');
const bpw = require('./physics_world');
const phys = require('./physics_extracted');
const extraMaps = require('./extra_maps');
const { effectsFromNames } = extraMaps;

const CMS_BASE = 'https://ev.io';
const CATALOGUE = path.join(__dirname, 'maps.json');
const CACHE_DIR = process.env.EVIO_MAP_CACHE || path.join(__dirname, 'map_cache');

// Built worlds, keyed by evmap URL. A world is a few MB of typed arrays plus the spatial grid, so
// we keep a small bounded number rather than every map ever loaded.
const _worldCache = new Map();
const WORLD_CACHE_MAX = Number(process.env.EVIO_MAP_WORLD_CACHE || 3);

let _catalogue = null;

// ── Custom maps ──────────────────────────────────────────────────────────────────────────────
// Any .evmap dropped into custom_maps/ (e.g. one exported from EV.IO Map Editor) is a selectable map,
// listed as nid "custom:<file name>". The SERVER reads it straight from disk; the CLIENT downloads
// it from this server's own port (GET /maps/<file>, served by local_ws_server.js with CORS), since
// a game client only ever fetches the URL it is sent in opcode 15. setPublicBase() sets the origin
// clients are told to use; it defaults to the loopback game port.
const CUSTOM_DIR = process.env.EVIO_CUSTOM_MAPS || path.join(__dirname, 'custom_maps');
const CUSTOM_FILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.evmap$/;
let _publicBase = (process.env.EVIO_PUBLIC_HTTP_BASE || 'http://127.0.0.1:8080').replace(/\/+$/, '');

function setPublicBase(base) { _publicBase = String(base).replace(/\/+$/, ''); }
function publicBase() { return _publicBase; }

// Absolute path of a custom map file, or null when the name is not a plain .evmap file name in
// custom_maps/ (no directories, no traversal, nothing else served).
function customMapPath(file) {
  if (typeof file !== 'string' || !CUSTOM_FILE_RE.test(file)) return null;
  const full = path.join(CUSTOM_DIR, file);
  if (path.dirname(full) !== path.resolve(CUSTOM_DIR)) return null;
  try { return fs.statSync(full).isFile() ? full : null; } catch { return null; }
}

function listCustomMaps() {
  let files = [];
  try { files = fs.readdirSync(CUSTOM_DIR).filter((f) => CUSTOM_FILE_RE.test(f)).sort(); } catch { return []; }
  return files.map((file) => {
    const base = file.replace(/\.evmap$/i, '');
    const title = base.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
    return {
      nid: `custom:${base}`,
      title,
      evmapUrl: `${_publicBase}/maps/${encodeURIComponent(file)}`,
      thumbUrl: null,
      largeImageUrl: null,
      inRotation: false,
      custom: true,
      localPath: path.join(CUSTOM_DIR, file),
    };
  });
}

/**
 * All maps: the official catalogue snapshot (maps.json) plus the hosted extra-maps list
 * (extra_maps.js), as { nid, title, evmapUrl, thumbUrl, largeImageUrl, inRotation }. An extra entry
 * replaces a snapshot entry with the same nid (a re-uploaded file wins). Re-merged whenever the
 * hosted list changes, so new maps appear without a restart.
 */
let _merged = null, _mergedVersion = -1;
function listMaps() {
  const base = baseCatalogue();
  if (_merged && _mergedVersion === extraMaps.version()) return _merged;
  const extra = extraMaps.entries();
  const extraIds = new Set(extra.map((m) => String(m.nid)));
  _merged = base.filter((m) => !extraIds.has(String(m.nid))).concat(extra)
    .sort((x, y) => String(x.title).localeCompare(String(y.title)));
  _mergedVersion = extraMaps.version();
  return _merged;
}

// Maps without an .evmap file are skipped — they cannot be loaded.
function baseCatalogue() {
  if (_catalogue) return _catalogue;
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(CATALOGUE, 'utf8'));
  } catch (err) {
    console.warn(`[map-loader] catalogue unavailable (${err.message}); only the built-in map is selectable`);
    _catalogue = [];
    return _catalogue;
  }
  // included[] is a flat list of related entities; index it by id so relationships resolve.
  const byId = new Map();
  for (const inc of raw.included || []) byId.set(inc.id, inc);
  const fileUrl = (rel) => {
    const id = rel && rel.data && rel.data.id;
    const ent = id && byId.get(id);
    const url = ent && ent.attributes && ent.attributes.uri && ent.attributes.uri.url;
    return url ? CMS_BASE + url : null;
  };

  const termNames = (rel) => {
    const list = rel && rel.data ? (Array.isArray(rel.data) ? rel.data : [rel.data]) : [];
    return list.map((d) => { const ent = d && byId.get(d.id); return ent && ent.attributes && ent.attributes.name; });
  };
  const out = [];
  for (const node of raw.data || []) {
    const a = node.attributes || {};
    const r = node.relationships || {};
    const evmapUrl = fileUrl(r.field_map);
    if (!evmapUrl || !/\.evmap$/i.test(evmapUrl)) continue;   // not loadable
    out.push({
      nid: a.drupal_internal__nid,
      title: a.title || 'Untitled',
      evmapUrl,
      thumbUrl: fileUrl(r.field_map_thumbnail),
      // field_large_image is the full-resolution art (map_large_image/*.jpg); field_map_thumbnail is
      // the small scoreboard/picker icon (map_thumbs/*.png). The LOADING screen wants the large one —
      // we were sending the thumbnail, which the client scaled up to fill the screen, hence the blurry
      // map picture while loading. Not every map defines one, so callers fall back to the thumbnail.
      largeImageUrl: fileUrl(r.field_large_image),
      // The map's background sound (ambient_tracks/*.ogg), which official sends as
      // roomParams.ambientURL (opcode 25). 23 of the 51 catalogue maps have one.
      ambientUrl: fileUrl(r.field_ambient_track),
      // The map's weather (opcodes 20-24). 32 of the 51 catalogue maps have at least one.
      effects: effectsFromNames(termNames(r.field_environment_effect)),
      inRotation: a.field_in_public_rotation !== false,
    });
  }
  out.sort((x, y) => String(x.title).localeCompare(String(y.title)));
  _catalogue = out;
  return out;
}

function findMap(idOrTitleOrUrl) {
  const maps = [...listCustomMaps(), ...listMaps()];
  const key = String(idOrTitleOrUrl);
  return maps.find((m) => String(m.nid) === key)
      || maps.find((m) => m.title.toLowerCase() === key.toLowerCase())
      || maps.find((m) => m.evmapUrl === key)
      || null;
}

function cachePathFor(url) {
  // Keep the CDN filename; it is already unique per map and keeps the cache readable.
  const base = path.basename(new URL(url).pathname).replace(/[^\w.\-]/g, '_');
  return path.join(CACHE_DIR, base);
}

function download(url, redirectsLeft = 5) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'user-agent': 'evio-local-server' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        if (redirectsLeft <= 0) return reject(new Error('too many redirects'));
        const next = new URL(res.headers.location, url).toString();
        return resolve(download(next, redirectsLeft - 1));
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode} for ${url}`));
      }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks)));
    }).on('error', reject);
  });
}

/** Fetch the .evmap bytes, using the disk cache when present. */
async function fetchEvmap(url) {
  const cached = cachePathFor(url);
  if (fs.existsSync(cached)) {
    const buf = fs.readFileSync(cached);
    if (buf.length > 0) return { buf, fromCache: true, path: cached };
  }
  const t0 = Date.now();
  const buf = await download(url);
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  // Write via a temp file so an interrupted download can never leave a truncated cache entry that
  // would then be parsed as a valid map.
  const tmp = cached + '.part';
  fs.writeFileSync(tmp, buf);
  fs.renameSync(tmp, cached);
  console.log(`[map-loader] downloaded ${path.basename(cached)} `
    + `(${(buf.length / 1048576).toFixed(1)} MB in ${Date.now() - t0} ms) -> ${CACHE_DIR}`);
  return { buf, fromCache: false, path: cached };
}

/**
 * Load a map and build its collision world. Resolves to
 * { map, world, spawns, tris, fromCache, buildMs }.
 */
async function loadMap(idOrTitleOrUrl) {
  const map = findMap(idOrTitleOrUrl);
  if (!map) throw new Error(`unknown map: ${idOrTitleOrUrl}`);

  // A custom map can be re-exported under the same name, so its cache key includes the file's
  // modification time: a new export is rebuilt, an unchanged one is reused.
  let cacheKey = map.evmapUrl;
  if (map.localPath) {
    try { cacheKey += `#${fs.statSync(map.localPath).mtimeMs}`; } catch { throw new Error(`custom map file missing: ${map.localPath}`); }
  }
  const hit = _worldCache.get(cacheKey);
  if (hit) return { ...hit, fromCache: true, buildMs: 0 };

  const { buf, fromCache } = map.localPath
    ? { buf: fs.readFileSync(map.localPath), fromCache: true }
    : await fetchEvmap(map.evmapUrl);
  const t0 = Date.now();
  const built = bpw.buildWorldFromEvmapBuffer(buf, map.title);
  const buildMs = Date.now() - t0;
  if (!built.spawns || !built.spawns.length) {
    throw new Error(`${map.title} has no spawn points — cannot host it`);
  }

  // Shared with the built-in map path so every map is seated identically.
  const spawns = bpw.resolveSpawnsToFloor(built.world, built.spawns, map.title);
  const entry = { map, world: built.world, spawns, teleporters: built.teleporters || [],
                  navmesh: built.navmesh || [], pickupPoints: built.pickupPoints || [], objectivePoints: built.objectivePoints || [], bombSites: built.bombSites || [], brCircle: built.brCircle || null,
                  vertices: built.vertices, indices: built.indices, groupIds: built.groupIds,
                  tris: built.indices.length / 3 };
  _worldCache.set(cacheKey, entry);
  // Bound the in-memory cache (worlds are multi-MB); evict the oldest.
  while (_worldCache.size > WORLD_CACHE_MAX) {
    _worldCache.delete(_worldCache.keys().next().value);
  }
  return { ...entry, fromCache, buildMs };
}

// ── Test maps ────────────────────────────────────────────────────────────────────────────────
// A .evmap uploaded from the dashboard to try out with other players. It lives ONLY in memory: it
// is never written to map_cache/ or custom_maps/, never enters the world cache, and never appears
// in listMaps()/listAllMaps()/findMap(), so it vanishes from the server the moment another map is
// loaded (or the server restarts). Clients download it from GET /maps/test/<key>.evmap on the game
// port, or, for players joined over WebRTC, in chunks over the lobby's reliable channel (see
// netlib_adapter.js) — either way straight from this one in-memory copy.
const TEST_MAP_MAX_BYTES = 32 * 1024 * 1024;
const TEST_KEY_RE = /^[0-9a-f]{32}$/;
let _testMap = null;   // { key, name, buf, size } while a test map is the active map

function testMapUrl(key) { return `${_publicBase}/maps/test/${key}.evmap`; }

// A display name from the uploaded file's name: no extension, no path, printable, short.
function testMapName(name) {
  const base = String(name || '').split(/[\\/]/).pop().replace(/\.evmap$/i, '')
    .replace(/[^\p{L}\p{N} ._'()-]+/gu, ' ').replace(/[\s_]+/g, ' ').trim().slice(0, 48);
  return base || 'Test map';
}

/**
 * Build a test map from uploaded bytes WITHOUT making it active (the caller does that once the
 * world swap succeeds, via setTestMap). Throws a readable error for anything that cannot be hosted.
 */
function buildTestMap(bytes, name) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || []);
  if (!buf.length) throw new Error('the file is empty');
  if (buf.length > TEST_MAP_MAX_BYTES) {
    throw new Error(`the file is ${(buf.length / 1048576).toFixed(1)} MB; test maps can be at most ${TEST_MAP_MAX_BYTES / 1048576} MB`);
  }
  const key = require('crypto').createHash('sha256').update(buf).digest('hex').slice(0, 32);
  const title = testMapName(name);
  let built;
  try { built = bpw.buildWorldFromEvmapBuffer(buf, title); } catch (err) {
    throw new Error(`not a readable .evmap file (${err && err.message || err})`);
  }
  if (!built || !built.world) throw new Error('not a readable .evmap file');
  if (!built.spawns || !built.spawns.length) throw new Error(`${title} has no spawn points — add at least one player spawn`);
  const spawns = bpw.resolveSpawnsToFloor(built.world, built.spawns, title);
  const map = { nid: `test:${key}`, title, evmapUrl: testMapUrl(key), thumbUrl: null, largeImageUrl: null,
                inRotation: false, test: true, key };
  return { map, world: built.world, spawns, teleporters: built.teleporters || [],
           navmesh: built.navmesh || [], pickupPoints: built.pickupPoints || [], objectivePoints: built.objectivePoints || [], bombSites: built.bombSites || [], brCircle: built.brCircle || null,
           vertices: built.vertices, indices: built.indices, groupIds: built.groupIds,
           tris: built.indices.length / 3, fromCache: false, buf };
}
function setTestMap(loaded) {
  _testMap = { key: loaded.map.key, name: loaded.map.title, buf: loaded.buf, size: loaded.buf.length };
}
function clearTestMap() { _testMap = null; }
/** The active test map's bytes for `key`, or null (a stale or unknown key gets nothing). */
function testMapBytes(key) {
  return (_testMap && typeof key === 'string' && TEST_KEY_RE.test(key) && key === _testMap.key) ? _testMap.buf : null;
}
/** Summary of the active test map for the dashboard, or null. */
function activeTestMap() {
  return _testMap ? { key: _testMap.key, name: _testMap.name, size: _testMap.size, url: testMapUrl(_testMap.key) } : null;
}

/** Which maps are already on disk (so the dashboard can show what is instant). */
function cachedMaps() {
  if (!fs.existsSync(CACHE_DIR)) return [];
  const names = new Set(fs.readdirSync(CACHE_DIR).filter((f) => f.endsWith('.evmap')));
  return listMaps().filter((m) => names.has(path.basename(new URL(m.evmapUrl).pathname)));
}

// The catalogue plus custom maps, custom first (for the dashboard's map picker).
function listAllMaps() { return [...listCustomMaps(), ...listMaps()]; }

module.exports = { listMaps, listAllMaps, extraMaps, listCustomMaps, findMap, loadMap, fetchEvmap, cachedMaps,
  customMapPath, setPublicBase, publicBase, CACHE_DIR, CUSTOM_DIR,
  buildTestMap, setTestMap, clearTestMap, testMapBytes, activeTestMap, testMapUrl, TEST_MAP_MAX_BYTES };
