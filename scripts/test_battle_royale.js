/**
 * Battle Royale (client gameModes.last_man_standing), checked against the client code and an
 * official private room on Formation (lagtest/official_br.json):
 *   - map data: the drop ship's centre = mean of the 'Bot Party' nav nodes, the zone's start circle
 *   - matchState 4 on the ship: invincible, no jumping (noJumpAndSprintWhileWaiting), doors solid
 *     (collision mask 13), ticksLeftInRound from 999999; 800 ticks later state 0, gameStartedAt,
 *     invincibleCountdown 200
 *   - leaving the ship arms the glide (canUseGlideNow, 205); portals launch you 300 u up
 *   - ship damage from +300 within 120 u, zone damage outside the circle, both .00133/tick
 *   - the zone: announced 505 ticks in, half the radius, moves at 1600 over 500 ticks
 *   - the ship's colliders go when nobody is within 100 u below its centre (mask 1)
 *   - no respawn, late joiners spectate, last one standing ends the game, then a new game
 *
 * Usage:  node scripts/test_battle_royale.js
 */
'use strict';
process.env.EVIO_ADMIN = '0';
process.env.EVIO_CLICK_TO_PLAY = '0';
process.env.EVIO_NO_PERSIST = '1';

const srv = require('../local_ws_server');
const bpw = require('../physics_world');
const ml = require('../map_loader');
const S = require('../settings');
const teleport = require('../map_teleporters');

let pass = 0, fail = 0;
function ok(desc, cond, detail = '') {
  if (cond) { console.log(`  ✓ ${desc}`); pass++; }
  else { console.error(`  ✗ ${desc}${detail ? ' — ' + detail : ''}`); fail++; }
}
const near = (a, b, e) => Math.abs(a - b) <= e;
const frame = (held = [], pressed = []) => [[1, [held, pressed, [], [0, 0]]]];

(async () => {
  await bpw.ready;
  const L = await ml.loadMap('Formation');
  bpw.setActiveWorld({ world: L.world, spawns: L.spawns, teleporters: L.teleporters, navmesh: L.navmesh,
    pickupPoints: L.pickupPoints, objectivePoints: L.objectivePoints, bombSites: L.bombSites, brCircle: L.brCircle,
    vertices: L.vertices, indices: L.indices, groupIds: L.groupIds, name: L.map.title });

  console.log('\n── map data ──');
  const sc = srv.brShipCentre();
  ok('ship centre = official (0.545, 619.5, 1.659)', near(sc.x, 0.5455, 0.01) && near(sc.y, 619.5, 0.01) && near(sc.z, 1.659, 0.01), JSON.stringify(sc));
  const c0 = srv.brInitialCircle();
  ok('zone starts as the map circle (0, 0, r 640)', c0.r === 640 && c0.x === 0 && c0.z === 0, JSON.stringify(c0));

  srv.match.mapTitle = 'Formation';
  S.set('gameMode', 'last_man_standing', 'test');
  const m = new Map();
  const mk = (sid, bot) => {
    const sp = L.spawns[m.size % L.spawns.length];
    const p = srv.createPlayerSimState({ x: sp.x, y: sp.y, z: sp.z, yaw: 0 }, sid);
    const s = { sessionId: sid, playerId: sid, displayName: sid, accepted: true, isBot: !!bot, playerState: p, weaponId: 262 };
    m.set(sid, s); return s;
  };
  const h1 = mk('h1'), h2 = mk('h2'), b1 = mk('b1', true);
  srv._live.sessions = m;
  srv._live.globalTick = 1000;
  const tick = (n = 1, frames) => {
    for (let i = 0; i < n; i++) {
      srv._live.globalTick++;
      srv.tickMatch(m);
      for (const s of m.values()) srv.integratePlayerSim(s.playerState, 0.05, srv._live.globalTick, frames && frames[s.sessionId] ? frames[s.sessionId] : frame());
    }
  };
  tick(1);
  const M = srv.match;
  ok('a new game puts everyone on the ship in matchState 4', M.gameMode === 4 && M.br && !M.br.loading, `state ${M.gameMode}`);
  ok('ticksLeftInRound counts down from 999999', M.timer >= 999990 && M.timer <= 999999, String(M.timer));
  ok('invincible while waiting (999999)', h1.playerState._ps.Qalaptp > 900000);
  ok('everyone starts with the sword only', h1.playerState.weaponList.length === 1 && h1.playerState.weaponList[0] === 262 && h1.playerState.equippedWeaponId === 262, JSON.stringify(h1.playerState.weaponList));
  ok('the doors are solid while waiting (mask 13)', bpw.world.Qqrpmv6 === 13, String(bpw.world.Qqrpmv6));
  tick(5);
  {
    const p = h1.playerState, y0 = p.position.y;
    tick(1, { h1: frame([4], [4]) });
    tick(2, { h1: frame([4], []) });
    ok('no jumping on the ship while waiting', p.position.y <= y0 + 0.01, `y ${y0.toFixed(2)} -> ${p.position.y.toFixed(2)}`);
    const x0 = p.position.x, z0 = p.position.z;
    tick(10, { h1: frame([0], []) });
    ok('but walking about the ship is free (no intermission freeze)', Math.hypot(p.position.x - x0, p.position.z - z0) > 0.5 && !(p._ps.Qpjho15 > 0), `moved ${Math.hypot(p.position.x - x0, p.position.z - z0).toFixed(2)}`);
    const bp = b1.playerState, bx = bp.position.x, bz = bp.position.z;
    for (let i = 0; i < 120; i++) { const f = srv.brBotFrame(b1, srv._live.globalTick + 1); srv.foldClientInputIntoSim(bp, [0, 0, 0, 0, 0, [f]]); tick(1, { b1: [f] }); }
    ok('bots stroll about the deck while waiting', Math.hypot(bp.position.x - bx, bp.position.z - bz) > 0.5 && bp.position.y > 600, `moved ${Math.hypot(bp.position.x - bx, bp.position.z - bz).toFixed(2)}`);
  }
  {
    // someone joining during the wait arrives with their account gun: it goes, they get the sword
    const j = mk('joiner');
    j.playerState.weaponList = [4, 262]; j.playerState.equippedWeaponId = 4;
    tick(1);
    ok('a player joining during the wait gets the sword only', j.playerState.weaponList.length === 1 && j.playerState.equippedWeaponId === 262 && j.playerState._ps.Qalaptp > 900000, JSON.stringify(j.playerState.weaponList));
    m.delete('joiner');
  }
  const body = srv.buildTickBody('h1', 100, h1.playerState, null, null);
  const i280 = body.lastIndexOf(280);
  ok('the wire says state 4, 298 = 999999', body[i280 + 1] === 4 && body[body.indexOf(298, i280) + 1] === 999999);
  ok('zone 299-305 and ship 309-311 ride after 298', body.indexOf(299, i280) > body.indexOf(298, i280) && body[body.indexOf(303, i280) + 1] === 640
    && near(body[body.indexOf(310, i280) + 1], 619.5, 0.01));

  console.log('\n── start ──');
  const created = 999999 - M.timer;
  tick(800 - created - 1);
  ok('still waiting one tick before 800', M.gameMode === 4, `elapsed ${999999 - M.timer}`);
  tick(1);
  ok('800 ticks in: matchState 0, gameStartedAt set', M.gameMode === 0 && M.br.startedAt === srv._live.globalTick, `state ${M.gameMode}`);
  ok('invincibleCountdown 200 at the start (199 the next tick)', near(h1.playerState._ps.Qalaptp, 199, 1), String(h1.playerState._ps.Qalaptp));
  ok('ship still solid, doors open (mask 9)', bpw.world.Qqrpmv6 === 9, String(bpw.world.Qqrpmv6));

  console.log('\n── glide and portals ──');
  {
    const ps = h1.playerState._ps, p = h1.playerState;
    // step off the deck: airborne beside the ship, grounded at the start of the tick
    p.position.x = sc.x + 60; p.position.y = sc.y - 5; p.position.z = sc.z;
    ps.Qdsukt4.x = p.position.x; ps.Qdsukt4.y = p.position.y; ps.Qdsukt4.z = p.position.z;
    ps.Q9t2fit = true; p.grounded = true;
    tick(1);
    ok('leaving the ship arms the glide (canUseGlideNow)', ps.Qf62txz === true);
    const b2 = srv.buildTickBody('h1', 100, h1.playerState, null, null);
    ok('205 canUseGlideNow is on the wire', b2.includes(205) && b2[b2.indexOf(205) + 1] === true);
    const tps = { Qdsukt4: { x: 0, y: 10, z: 0 }, Qqg4go0: 0, Qyaswvo: { x: 0, y: 0, z: 0 }, Qu5q59u: -1 };
    const tpl = bpw.teleporters.findIndex((t) => t.Qcnqzx4 && t.Qcnqzx4.length && !(t.Qrtt124 && t.Qrtt124.length));
    if (tpl >= 0) {
      const t = bpw.teleporters[tpl];
      tps.Qdsukt4 = { x: t.Qdsukt4.x, y: t.Qdsukt4.y - 1, z: t.Qdsukt4.z };
      const y0 = tps.Qdsukt4.y;
      teleport.applyMapTeleporters(tps, bpw.teleporters, 1, [], true);
      ok('a portal launches you 300 u up where you stand', near(tps.Qdsukt4.y, y0 + 300, 1e-6) && near(tps.Qdsukt4.x, t.Qdsukt4.x, 1e-6) && tps.Qgxywsl === true);
    } else ok('Formation has portals', false);
  }

  console.log('\n── ship and zone damage ──');
  {
    const p2 = h2.playerState;
    p2.healthPoints = 1;
    tick(298);
    ok('no ship damage before +300', p2.healthPoints === 1, String(p2.healthPoints));
    tick(10);
    ok('ship damage from +300 within 120 u (.00133/tick)', p2.healthPoints < 1 && near(1 - p2.healthPoints, 0.0133, 0.001), String(p2.healthPoints));
  }
  {
    const el = srv._live.globalTick - M.br.startedAt;
    tick(505 - el - 1);
    ok('no new circle before 505', M.br.zone.er === 640);
    tick(1);
    const z = M.br.zone;
    ok('505 ticks in: the next circle (r 320) moves at 1600', z.er === 320 && z.startTime === 1600 && Math.hypot(z.ex, z.ez) <= 320 + 1e-6, JSON.stringify(z));
    const mid = srv.brZoneAt(1600 + 250);
    ok('half way through the move the radius is 480', near(mid.r, 480, 1e-6));
  }
  console.log('\n── loot ──');
  {
    const blk = srv.buildWeaponPickupBlock();
    const n = blk.length / 14, pool = [4, 5, 9, 336, 701, 6, 7, 8, 281, 282, 283];
    let weapons = 0, items = 0, badW = 0, tiers = { 0: 0, 2: 0, 3: 0, 4: 0 }, shown = 0;
    for (let k = 0; k < blk.length; k += 14) {
      const wid = blk[k + 5], item = blk[k + 7], hide = blk[k + 9], glow = blk[k + 11];
      if (hide === 0) shown++;
      if (item >= 0) items++; else { weapons++; if (!pool.includes(wid)) badW++; tiers[glow] = (tiers[glow] || 0) + 1; }
    }
    ok(`every loot spot is stocked at the start (${n} spots on Formation)`, n === 109 && shown === 109, `${n} spots, ${shown} shown`);
    ok('guns come from the battle royale pool (primaries too)', weapons > 50 && badW === 0, `${weapons} guns, ${badW} outside the pool`);
    ok('some spots hold health/armor items', items > 5 && items < 60, `${items} items`);
    ok('tier weights .6/.2/.15/.05: tier 1 the most, tier 4 the least', tiers[0] > tiers[2] && tiers[2] >= tiers[4], JSON.stringify(tiers));
    // pick one up
    const p1 = h1.playerState;
    const pts = bpw.pickupPoints;
    let idx = -1;
    for (let k = 0, j = 0; k < blk.length; k += 14, j++) if (blk[k + 7] < 0) { idx = j; break; }
    const wid = blk[idx * 14 + 5], glow = blk[idx * 14 + 11];
    p1.healthPoints = 1; p1.deathStateTimer = 0;
    p1.position.x = pts[idx].x; p1.position.y = pts[idx].y - 1; p1.position.z = pts[idx].z;
    const before = p1.equippedWeaponId;
    srv.processWeaponPickups(m, srv._live.globalTick);
    ok('picking up a gun out of the sword puts it in hand', before === 262 && p1.equippedWeaponId === wid && p1.weaponList.includes(wid), `${before} -> ${p1.equippedWeaponId} (${wid})`);
    ok('the weapon carries the spot\'s tier (134)', (p1.weaponTiers[wid] | 0) >= 1 && (p1.weaponTiers[wid] | 0) <= 4);
    srv.enforceModeLoadout(p1);   // runs every tick for every player
    ok('the per-tick loadout pass keeps a looted gun (the sword-only set is start-only)', p1.weaponList.includes(wid) && p1.equippedWeaponId === wid, JSON.stringify(p1.weaponList));
    const wb = srv.buildTickBody('h1', 100, p1, null, null);
    let k135 = -1; for (let q = 0; q < wb.length - 7; q++) if (wb[q] === 135 && wb[q + 1] === wid && wb[q + 6] === 134) { k135 = q; break; }
    ok('the tier goes out on the weapon slot (135 ... 134 tier)', k135 >= 0 && wb[k135 + 7] === p1.weaponTiers[wid], `slot ${k135} tier ${k135 >= 0 ? wb[k135 + 7] : '-'} vs ${p1.weaponTiers[wid]}`);
    const after = srv.buildWeaponPickupBlock();
    srv._live.globalTick += 2000;
    const later = srv.buildWeaponPickupBlock();
    srv._live.globalTick -= 2000;
    ok('noWeaponRespawn: a looted spot stays empty', after[idx * 14 + 9] > 1e8 && later[idx * 14 + 9] > 1e8);
    ok('damage: x0.7 (Auto Rifle), the Sniper Rifle\'s own brDmg 50', Math.abs(srv.brDamageMult(4) - 0.7) < 1e-9 && Math.abs(srv.brDamageMult(6) - 50 / 75) < 1e-9);
    const st = { tsls: 2, tslm: 99, grounded: true, zooming: false };
    ok('a tier-2 primary fires tighter (getSpread .06 - .01 x tier)', Math.abs(srv.clientGetSpread(4, st, 1, 2) - 0.04) < 1e-9 && Math.abs(srv.clientGetSpread(4, { ...st, zooming: true }, 1, 2) - 0.02) < 1e-9);
  }

  console.log('\n── abilities ──');
  {
    const BR = [0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    const st0 = h1.playerState._ps.Qz8l93a;
    ok('everyone plays the battle royale build (Jump 1, nothing else)', JSON.stringify(h1.abilitySeed) === JSON.stringify(BR) && JSON.stringify(b1.abilitySeed) === JSON.stringify(BR));
    ok('its stats: jump power .77, one jump, no grenades', Math.abs(st0.Qfh4lso - 0.77) < 1e-9 && st0.Q7v2lyo === 1 && !st0.Qcwj9qw && !st0.Q3krbfo);
    ok('the build goes to the client (93 + a 194 bump)', h1.loadoutDeltaSendCount > 0 && Number.isFinite(h1.buildChangeTick));
    const mine = [3, 2, 0, 2, 1, 0, 0, 0, 1, 1, 0, 0, 0, 1, 0, 0, 1, 0, 0];
    srv.handleLoadoutRpc(h1, h1.playerState, '`7`' + JSON.stringify(JSON.stringify(mine)));
    ok('a saved build is kept aside, not applied (noCustomAbilities)', JSON.stringify(h1.abilitySeed) === JSON.stringify(BR) && JSON.stringify(h1._brOwnSeed) === JSON.stringify(mine));
    S.set('brItemChance', 1, 'test');
    let byItem = {};
    const stock = (need) => {
      for (let tries = 0; tries < 30; tries++) {
        srv._resetPickupState(); const blk = srv.buildWeaponPickupBlock(); byItem = {};
        for (let k = 0, j = 0; k < blk.length; k += 14, j++) if (blk[k + 7] >= 2 && byItem[blk[k + 7]] === undefined) byItem[blk[k + 7]] = j;
        if (need.every((i) => byItem[i] !== undefined)) return;
      }
    };
    stock([2, 3, 4, 5, 6, 7, 8, 9, 10]);
    ok('ability items (2-10) spawn among the loot', Object.keys(byItem).length === 9, JSON.stringify(Object.keys(byItem)));
    const pts = bpw.pickupPoints, p1 = h1.playerState;
    p1.healthPoints = 1; p1.deathStateTimer = 0;
    const grab = (item) => { const j = byItem[item]; p1.position.x = pts[j].x; p1.position.y = pts[j].y - 1; p1.position.z = pts[j].z; srv.processWeaponPickups(m, srv._live.globalTick); };
    const t194 = h1.buildChangeTick; srv._live.globalTick += 3;
    grab(3);
    ok('a Jump item: Jump 1 -> 2 (two jumps), the bar redraws', h1.abilitySeed[1] === 2 && p1._ps.Qz8l93a.Q7v2lyo === 2 && h1.buildChangeTick > t194, JSON.stringify(h1.abilitySeed));
    grab(5);
    ok('an HE Grenade item gives the HE grenade', h1.abilitySeed[8] === 1 && p1._ps.Qz8l93a.Qcwj9qw === 1);
    grab(2);
    ok('a Teleport item gives teleport level 1 (range 14)', h1.abilitySeed[0] === 1 && p1._ps.Qz8l93a.Qkrh1tv === 14);
    ok('ability items come fully charged (HE and teleport usable at once)', p1._ps.Qctsdxg === 1 && p1._ps.Qctsdxd === 1, `${p1._ps.Qctsdxg} ${p1._ps.Qctsdxd}`);
    {
      const blk2 = srv.buildWeaponPickupBlock(), j = byItem[2];
      ok('a looted spot keeps what it held, hidden (no re-roll)', blk2[j * 14 + 7] === 2 && blk2[j * 14 + 9] > 1e8);
    }
    h1.abilitySeed[1] = 5;
    stock([3, 5]);
    grab(3); grab(5);
    ok('levels stop at the table: Jump 5, HE Grenade 1', h1.abilitySeed[1] === 5 && h1.abilitySeed[8] === 1, JSON.stringify(h1.abilitySeed));
    S.set('brItemChance', 0.25, 'test');
    srv._resetPickupState();
  }

  console.log('\n── bots ──');
  {
    const bp = b1.playerState;
    bp.healthPoints = 1; bp.deathStateTimer = 0;
    let walked = 0, teleported = false;
    for (let i = 0; i < 500 && !b1._brDropped; i++) {
      const before = { x: bp.position.x, z: bp.position.z };
      const f = srv.brBotFrame(b1, srv._live.globalTick + 1);
      if (Math.hypot(bp.position.x - before.x, bp.position.z - before.z) > 3) teleported = true;
      srv.foldClientInputIntoSim(bp, [0, 0, 0, 0, 0, [f]]);
      tick(1, { b1: [f] });
      walked = i;
    }
    ok('a bot walks to an exit and off the ship on its own', b1._brDropped && b1._brGlideTo && !teleported, `after ${walked} ticks, teleported ${teleported}`);
    const aimedAt = b1._brGlideTo && { ...b1._brGlideTo };
    let glided = false, landedAt = -1;
    for (let i = 0; i < 1200; i++) {
      const f = srv.brBotFrame(b1, srv._live.globalTick + 1);
      if (!f) { landedAt = i; break; }
      srv.foldClientInputIntoSim(bp, [0, 0, 0, 0, 0, [f]]);   // the look turn, as the server's input path applies it
      tick(1, { b1: [f] });
      if (bp._ps.Qf62txz) glided = true;
    }
    ok('it glides down', glided);
    ok('and lands below the ship', landedAt >= 0 && bp.position.y < sc.y - 100, `after ${landedAt} ticks at y ${bp.position.y.toFixed(1)}`);
    ok('with a random primary in hand (botsSpawnWithRndPrimary)', [4, 336, 9, 5].includes(bp.equippedWeaponId), String(bp.equippedWeaponId));
    const z = M.br.zone, g = aimedAt;
    ok('it aimed to land inside where the zone is going', g && Math.hypot(g.x - z.ex, g.z - z.ez) <= z.er, JSON.stringify(g));
  }

  {
    // everyone well below the ship -> the colliders go
    for (const s of m.values()) { const p = s.playerState; p.position.y = 50; if (p._ps) p._ps.Qdsukt4.y = 50; p.position.x = 0; p.position.z = 0; if (p._ps) { p._ps.Qdsukt4.x = 0; p._ps.Qdsukt4.z = 0; } }
    tick(1);
    ok('nobody near the ship -> its colliders go (mask 1)', M.br.shipGone && bpw.world.Qqrpmv6 === 1, String(bpw.world.Qqrpmv6));
    const p1 = h1.playerState; p1.healthPoints = 1;
    const z = srv.brZoneAt(srv._live.globalTick - M.br.startedAt);
    p1.position.x = z.x + z.r + 20; p1.position.z = z.z; p1._ps.Qdsukt4.x = p1.position.x; p1._ps.Qdsukt4.z = p1.position.z;
    srv._live.globalTick++; srv.tickMatch(m);
    ok('outside the zone: .00133/tick', near(1 - p1.healthPoints, 0.00133, 0.0002), String(p1.healthPoints));
  }

  console.log('\n── no respawn, late joiners, the end ──');
  {
    const late = mk('late');
    srv._live.globalTick++; srv.tickMatch(m);
    ok('a late joiner watches this game', !(late.playerState.healthPoints > 0) && late.playerState.deathStateTimer > 0);
    const p2 = h2.playerState; p2.healthPoints = 0; p2.deathStateTimer = 1;
    for (let i = 0; i < 200; i++) { srv._live.globalTick++; srv.tickDeath ? srv.tickDeath(m) : null; }
    ok('the dead stay dead (no respawn)', !(p2.healthPoints > 0));
    const pb = b1.playerState; pb.healthPoints = 0; pb.deathStateTimer = 1;
    srv._live.globalTick++; srv.tickMatch(m);
    ok('one left standing -> the game ends 20 ticks later', M.br.endAt === srv._live.globalTick + 19 || M.br.endAt === srv._live.globalTick + 20, `${M.br.endAt} vs ${srv._live.globalTick}`);
    for (let i = 0; i < 20; i++) { srv._live.globalTick++; srv.tickMatch(m); }
    ok('game over (state 1), h1 wins', M.gameMode === 1 && M.br.winners.length === 1 && M.br.winners[0] === 'h1', JSON.stringify(M.br.winners));
    {
      const ob = srv.buildTickBody('h1', 100, h1.playerState, null, null);
      const i10 = ob.indexOf(10);
      ok('the end screen gets roundEndAt (header 10 = the game-over tick)', i10 >= 0 && i10 < ob.indexOf(30 > 0 ? 244 : 0) + 999 && ob[i10 + 1] === M.br.overAt, `${ob[i10 + 1]} vs ${M.br.overAt}`);
    }
    const gen = M.mapGeneration, id = M.br.id;
    for (let i = 0; i < 400; i++) { srv._live.globalTick++; srv.tickMatch(m); }
    // the next game loads the next map of the rotation (Baron) — wait for it
    for (let i = 0; i < 200 && M.br.loading; i++) await new Promise((r) => setTimeout(r, 50));
    ok('then a new game on the next map (Baron), a fresh load', M.br.id === id + 1 && M.gameMode === 4 && M.mapGeneration > gen && /baron/i.test(M.mapTitle || ''), `${M.mapTitle} state ${M.gameMode}`);
    ok('everyone is back on the ship, alive', [...m.values()].every((s) => s.playerState.healthPoints > 0 && s.playerState.position.y > 500));
    ok('Baron ship centre = official (2.47, 539.3, 34.0)', near(srv.brShipCentre().x, 2.47, 0.02) && near(srv.brShipCentre().z, 34.02, 0.02));
  }

  {
    const mine = [3, 2, 0, 2, 1, 0, 0, 0, 1, 1, 0, 0, 0, 1, 0, 0, 1, 0, 0];
    S.set('gameMode', 'deathmatch', 'test');
    ok('leaving battle royale gives players their own build back', JSON.stringify(h1.abilitySeed) === JSON.stringify(mine) && h1.playerState._ps.Qz8l93a.Q7v2lyo === 2, JSON.stringify(h1.abilitySeed));
  }
  console.log(`\n${pass + fail} assertions: ${pass} passed, ${fail} failed`);
  S.set('gameMode', 'deathmatch', 'test');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
