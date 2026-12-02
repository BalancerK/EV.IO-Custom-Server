/**
 * Search and Destroy on Depot (3 bomb sites):
 *   - start: 300-tick "Game starts in", then 1800-tick sub-rounds; an attacker (team 2) holds the bomb
 *   - plant: bomb in hand + fire within 16 u of a site for 80 ticks -> planted at feet + 1, sword out
 *   - defuse: a defender holding action 40 within 3 u for 200 ticks -> defenders win the sub-round
 *   - the bomb goes off 1200 ticks after the plant -> attackers win; a timeout before a plant wins nothing
 *   - the carrier dies -> the bomb drops; an attacker touching it takes it
 *   - sides swap after half the sub-rounds; the wire carries 352-356, 202-204 and the bomb slot
 *
 * Usage:  node scripts/test_search_and_destroy.js
 */
'use strict';
process.env.EVIO_ADMIN = '0';
process.env.EVIO_CLICK_TO_PLAY = '0';
process.env.EVIO_NO_PERSIST = '1';

const srv = require('../local_ws_server');
const bpw = require('../physics_world');
const ml = require('../map_loader');
const S = require('../settings');

let pass = 0, fail = 0;
function ok(desc, cond, detail = '') {
  if (cond) { console.log(`  ✓ ${desc}`); pass++; }
  else { console.error(`  ✗ ${desc}${detail ? ' — ' + detail : ''}`); fail++; }
}
const mk = (sid) => { const p = srv.createPlayerSimState({ x: 0, y: 0, z: 0 }, sid); p.healthPoints = 1; p.armorPoints = 0; p.deathStateTimer = 0; p._ownerSid = sid; p.weaponList = [4, 262]; p.equippedWeaponId = 4; p._ammoGunId = 4; if (p._ps) p._ps.Qalaptp = -1; return p; };
const sess = (sid) => ({ sessionId: sid, playerId: sid, accepted: true, isBot: false, playerState: mk(sid), weaponId: 4 });
const at = (s, pt, dy = 0) => { s.playerState.position.x = pt.x; s.playerState.position.y = pt.y + dy; s.playerState.position.z = pt.z; };
const kill = (s) => { s.playerState.healthPoints = 0; s.playerState.deathStateTimer = 1; };

(async () => {
  await bpw.ready;
  const loaded = await ml.loadMap('Depot');
  bpw.setActiveWorld({ world: loaded.world, spawns: loaded.spawns, teleporters: loaded.teleporters, navmesh: loaded.navmesh,
    pickupPoints: loaded.pickupPoints, objectivePoints: loaded.objectivePoints, bombSites: loaded.bombSites,
    vertices: loaded.vertices, indices: loaded.indices, groupIds: loaded.groupIds, name: loaded.map.title });
  ok('Depot keeps its 3 bomb sites', (bpw.bombSites || []).length === 3, String((bpw.bombSites || []).length));

  const m = new Map();
  for (const sid of ['a1', 'a2', 'd1', 'd2']) m.set(sid, sess(sid));
  srv._live.sessions = m;
  S.set('gameMode', 'search_and_destroy', 'test');
  srv.syncTeams(m);
  const M = srv.match;
  srv.tickMatch(m);
  ok('a 300-tick "Game starts in" first', M.gameMode === 3 && M.gameStartsIn >= 298, String(M.gameStartsIn));
  let n = 0; while (M.gameMode === 3 && n < 1000) { srv.tickMatch(m); n++; }
  ok('then sub-round 1 of 1800 ticks', M.sub === 1 && M.timer === 1800 && n >= 298 && n <= 301, `sub ${M.sub} timer ${M.timer} n ${n}`);
  const att = [...m.values()].filter((s) => s.teamId === 2), def = [...m.values()].filter((s) => s.teamId === 1);
  let carrier = m.get(M.bomb.carrier);
  ok('one attacker spawns holding the bomb', !!carrier && carrier.playerState.equippedWeaponId === 635 && M.bomb.carrier === carrier.playerId);
  {
    // the client's shot function refuses an isBomb weapon: holding fire only plants
    const cp = carrier.playerState;
    const frame = [[0.05, [[5], [], [], [0, 0]]]];   // [dt, [held, pressed, released, look]]
    const eq = cp.equippedWeaponId;
    cp.equippedWeaponId = 262; cp.fireCooldown = 0; srv.preTickFire(cp, frame);
    const swordFires = !!cp._firingThisTick;
    cp.equippedWeaponId = eq; cp.fireCooldown = 0; srv.preTickFire(cp, frame);
    ok('holding fire with the bomb is not a shot (the same input with the sword is)', swordFires && !cp._firingThisTick, `sword ${swordFires} bomb ${cp._firingThisTick}`);
  }

  console.log('\n── bots never carry the bomb ──');
  {
    for (const s of att) s.isBot = true;
    srv.sndResetBomb(m);
    ok('with only bot attackers nobody carries the bomb', M.bomb.carrier === null && att.every((s) => !s.playerState.weaponList.includes(635)));
    const bp = att[0].playerState.position;
    M.bomb.pos = { x: bp.x, y: bp.y + 1, z: bp.z };
    srv.tickMatch(m);
    ok('a bot standing on a dropped bomb does not take it', M.bomb.carrier === null && M.bomb.pos !== null);
    att[0].isBot = false;
    srv.sndResetBomb(m);
    ok('with one human attacker, the human gets it', M.bomb.carrier === att[0].playerId);
    for (const s of att) s.isBot = false;
    srv.sndResetBomb(m);
  }

  console.log('\n── drop and pick up ──');
  carrier = m.get(M.bomb.carrier);
  {
    // keep the other attacker off the carrier's spot: standing on the dropped bomb picks it up
    for (const o of att) if (o !== carrier) { o.playerState.position.x += 30; }
    kill(carrier); srv.tickMatch(m);
    ok('the carrier dies -> the bomb drops', M.bomb.carrier === null && M.bomb.pos && !carrier.playerState.weaponList.includes(635),
      JSON.stringify({ bomb: M.bomb, state: M.gameMode, sub: M.sub, carrier: carrier.sessionId, list: carrier.playerState.weaponList, teams: [...m.values()].map((s) => s.sessionId + ':' + s.teamId + ':' + s.playerState.healthPoints) }));
    const other = att.find((s) => s !== carrier);
    at(other, M.bomb.pos, -1); srv.tickMatch(m);
    ok('an attacker touching it takes it', M.bomb.carrier === other.playerId && other.playerState.weaponList.includes(635) && M.bomb.pos === null);
  }

  console.log('\n── plant ──');
  const planter = att.find((s) => M.bomb.carrier === s.playerId);
  const site = bpw.bombSites[0];
  at(planter, site);
  planter.playerState.equippedWeaponId = 635; planter.playerState.heldActions = new Set([5]);
  for (let i = 0; i < 79; i++) srv.tickMatch(m);
  ok('not planted after 79 ticks', M.bomb.plantedAt === null && planter.playerState.plantingBombTimer === 79, String(planter.playerState.plantingBombTimer));
  srv.tickMatch(m);
  ok('planted at 80 ticks (client: PLANT_BOMB_TICKS)', M.bomb.plantedAt !== null && Math.abs(M.bomb.pos.y - (site.y + 1)) < 0.01);
  ok('the planter loses the bomb and has the sword out', !planter.playerState.weaponList.includes(635) && planter.playerState.equippedWeaponId === 262);
  planter.playerState.heldActions = new Set();

  console.log('\n── defuse ──');
  {
    const d = def[0]; at(d, M.bomb.pos, -1); d.playerState.heldActions = new Set([40]);
    for (let i = 0; i < 199; i++) srv.tickMatch(m);
    ok('not defused after 199 ticks', !M.bomb.defused && d.playerState.defuseTimer === 199, String(d.playerState.defuseTimer));
    srv.tickMatch(m);
    ok('defused at 200 ticks -> defenders win the sub-round', srv.teamScore(1).round_wins === 1 && M.gameMode === 2, `rw ${srv.teamScore(1).round_wins} state ${M.gameMode}`);
    d.playerState.heldActions = new Set();
  }

  console.log('\n── detonation, timeout, wipes ──');
  {
    n = 0; while (M.gameMode === 2 && n < 500) { srv.tickMatch(m); n++; }
    ok('sub-round 2 starts, everyone up, a new carrier', M.sub === 2 && M.bomb.carrier && [...m.values()].every((s) => s.playerState.healthPoints > 0));
    const p2 = m.get(M.bomb.carrier); at(p2, bpw.bombSites[1]); p2.playerState.equippedWeaponId = 635; p2.playerState.heldActions = new Set([5]);
    for (let i = 0; i < 80; i++) srv.tickMatch(m);
    p2.playerState.heldActions = new Set();
    ok('planted', M.bomb.plantedAt !== null);
    for (let i = 0; i < 1199; i++) srv.tickMatch(m);
    ok('the bomb has not gone off at 1199 ticks', M.gameMode === 0);
    srv.tickMatch(m);
    const atk = srv.teamScore(2).round_wins;
    ok('it goes off at 1200 -> attackers win', atk === 1 && M.gameMode === 2, `rw2 ${atk}`);
    n = 0; while (M.gameMode === 2 && n < 500) { srv.tickMatch(m); n++; }
    M.timer = 1; srv.tickMatch(m);
    ok('a timeout before a plant wins nothing', srv.teamScore(1).round_wins === 1 && srv.teamScore(2).round_wins === 1 && M.gameMode === 2);
  }

  console.log('\n── sides swap at half ──');
  {
    const defBefore = [...m.values()].filter((s) => s.teamId === 1).map((s) => s.sessionId).sort().join();
    n = 0; while (M.gameMode === 2 && n < 500) { srv.tickMatch(m); n++; }   // -> sub 4 (after 3): swap
    ok('after sub-round 3 the game goes on to sub-round 4', M.sub === 4, String(M.sub));
    const nowAtt = [...m.values()].filter((s) => s.teamId === 2).map((s) => s.sessionId).sort().join();
    ok('the old defenders now attack (sides swapped at half)', nowAtt === defBefore, `${nowAtt} vs ${defBefore}`);
    ok('and the round wins went with them', srv.teamScore(2).round_wins === 1 && srv.teamScore(1).round_wins === 1);
  }

  console.log('\n── the wire ──');
  {
    const cs = m.get(M.bomb.carrier);
    const body = srv.buildTickBody(cs.sessionId, 100, cs.playerState, null, null);
    const i280 = body.lastIndexOf(280);
    ok('bomb state 352-356 after 280', body.indexOf(352, i280) > 0 && body.indexOf(356, i280) > body.indexOf(352, i280));
    ok('the carrier has the bomb slot', body.findIndex((v, i) => v === 135 && body[i + 1] === 635) > 0);
    const i244 = body.indexOf(244);
    ok('plant/defuse timers 202-204 in the player block', body.indexOf(202, i244) > 0 && body.indexOf(204, i244) > body.indexOf(202, i244));
  }

  console.log(`\n${pass + fail} assertions: ${pass} passed, ${fail} failed`);
  S.set('gameMode', 'deathmatch', 'test');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
