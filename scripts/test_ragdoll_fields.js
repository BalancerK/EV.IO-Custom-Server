/**
 * The last-hit fields every client's ragdoll and death effect are built from (opcodes 176-180).
 *
 * The client picks the death push from the dead player's fields (bundle 1-7-1, AnimationController):
 *   - killing weapon (177) with an aoe   -> thrown away from lastHitOrigin (176), the blast;
 *   - killed by a player                 -> pushed along lastHitVec (178), from lastHitOrigin moved by
 *                                           the body's travel since lastHitMyPosition (179);
 *   - attacker ""                        -> the rules death: a collapse;
 *   - killing weapon with shockDeath     -> the electrocuted death (Trip Mine).
 * We sent none of 177-180, so every body fell the same fixed way and trip-mine kills were plain.
 *
 * Usage:  node scripts/test_ragdoll_fields.js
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

// The player block's fields from 168 on, as an ordered list of [op, value...].
function fields(p) {
  const b = []; srv.appendPlayerTickBody(b, 'v', p);
  const out = [];
  for (let i = 0; i < b.length; i++) {
    const op = b[i];
    if (typeof op !== 'number' || op < 168 || op > 181) continue;
    if (op === 176 || op === 178 || op === 179 || op === 180) {
      if (b[i + 1] === 0) { out.push([op, b[i + 2], b[i + 3], b[i + 4]]); i += 4; continue; }
    }
    out.push([op, b[i + 1]]); i += 1;
  }
  return out;
}
const get = (f, op) => f.find((x) => x[0] === op);
const ascending = (f) => f.every((x, i) => i === 0 || f[i - 1][0] < x[0]);

(async () => {
  await bpw.ready;
  const mk = (id) => {
    const s = { sessionId: id, playerId: id, accepted: true, playerState: srv.createPlayerSimState({}, id) };
    s.playerState._ownerSid = id;
    if (s.playerState._ps) s.playerState._ps.Qalaptp = 0;   // past spawn protection
    return s;
  };

  console.log('\n── a bullet kill: the push along the shot ──');
  {
    const shooter = mk('sh'), victim = mk('v');
    const sessions = new Map([['sh', shooter], ['v', victim]]);
    const vp = victim.playerState._ps.Qdsukt4; vp.x = 10; vp.y = 0; vp.z = 0;
    shooter.playerState.equippedWeaponId = 4;
    const eye = { x: 0, y: 1.8, z: 0 };
    const hit = { victimSid: victim.playerState._ps.Q7q6byi, headshot: false, point: { x: 9.6, y: 1.2, z: 0 } };
    srv.applyHit(shooter.playerState, sessions, hit, eye, null);
    const f = fields(victim.playerState);
    ok('fields stay in ascending order (the decoder is one scan)', ascending(f), f.map((x) => x[0]).join(','));
    ok('176 origin = the shot origin', JSON.stringify(get(f, 176)) === JSON.stringify([176, 0, 1.8, 0]), JSON.stringify(get(f, 176)));
    ok('177 = the weapon', get(f, 177) && get(f, 177)[1] === 4, JSON.stringify(get(f, 177)));
    const v = get(f, 178);
    ok('178 = hit point - origin', v && Math.abs(v[1] - 9.6) < 1e-6 && Math.abs(v[2] + 0.6) < 1e-6 && Math.abs(v[3]) < 1e-6, JSON.stringify(v));
    ok('179 = victim + 1 up', JSON.stringify(get(f, 179)) === JSON.stringify([179, 10, 1, 0]), JSON.stringify(get(f, 179)));
    ok('180 = the hit point', JSON.stringify(get(f, 180)) === JSON.stringify([180, 9.6, 1.2, 0]), JSON.stringify(get(f, 180)));
  }

  console.log('\n── an explosion: thrown away from the blast, as the client computes it ──');
  {
    const thrower = mk('th'), victim = mk('v2');
    const sessions = new Map([['th', thrower], ['v2', victim]]);
    const vp = victim.playerState._ps.Qdsukt4; vp.x = 3; vp.y = 0; vp.z = 4;
    victim.playerState.position = { x: 3, y: 0, z: 4 };
    srv.dealGrenadeHit(victim.playerState, 'th', 0.5, 46, { x: 0, y: 0.5, z: 0 }, sessions);
    const f = fields(victim.playerState);
    ok('in ascending order', ascending(f), f.map((x) => x[0]).join(','));
    ok('176 = the blast centre', JSON.stringify(get(f, 176)) === JSON.stringify([176, 0, 0.5, 0]), JSON.stringify(get(f, 176)));
    ok('177 = the grenade (an aoe weapon: the explosion push)', get(f, 177) && get(f, 177)[1] === 46);
    ok('178 = victim - (blast + 1.75 up)', JSON.stringify(get(f, 178)) === JSON.stringify([178, 3, -2.25, 4]), JSON.stringify(get(f, 178)));
    ok('179 = victim + 1 up', JSON.stringify(get(f, 179)) === JSON.stringify([179, 3, 1, 4]), JSON.stringify(get(f, 179)));
  }

  console.log('\n── a trip mine: the shockDeath weapon, nothing else changed ──');
  {
    const owner = mk('ow'), victim = mk('v3');
    const sessions = new Map([['ow', owner], ['v3', victim]]);
    srv.dealGrenadeHit(victim.playerState, 'ow', 2, 176, { x: 1, y: 1, z: 1 }, sessions);
    const f = fields(victim.playerState);
    ok('177 = the trip mine (its shockDeath plays the electrocuted death)', get(f, 177) && get(f, 177)[1] === 176);
    ok('no push vector of its own (official keeps the previous ones)', !get(f, 178) && !get(f, 179));
    ok('the victim died', victim.playerState.healthPoints <= 0);
  }

  console.log('\n── a fall: killed by the rules, so the body just collapses ──');
  {
    const v = mk('v4');
    const sessions = new Map([['v4', v]]);
    v.playerState._lastHitWire = { attackerSid: 'someone', dmg: 0.2, wpnType: 4, headshot: false, src: { x: 0, y: 0, z: 0 } };
    v.playerState.position.y = -500; v.playerState._ps.Qdsukt4.y = -500;
    srv.processDeathRespawn(sessions);
    const f = fields(v.playerState);
    ok('170 attacker is "" after a world death', get(f, 170) && get(f, 170)[1] === '', JSON.stringify(get(f, 170)));
  }

  console.log(`\n${pass + fail} assertions: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
