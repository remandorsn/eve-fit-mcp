import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { openDb } from '../src/db.js';
import { Repo } from '../src/dogma/repo.js';
import { evaluate } from '../src/calc/stats.js';

const DB_EXISTS = fs.existsSync('data/eve-sde.db');
const d = it;

describe.skipIf(!DB_EXISTS)('integration against imported SDE', () => {
  const repo = new Repo(openDb());

  d('finds Rifter by name', () => {
    expect(repo.typeIdByName('Rifter')).toBe(587);
  });

  d('evaluates classic Rifter fit with known stats', () => {
    const { stats } = evaluate(repo, {
      hullTypeId: 587,
      high: [
        { typeId: 2881, chargeTypeId: 183 }, // 150mm AC II + Fusion S
        { typeId: 2881, chargeTypeId: 183 },
        { typeId: 2881, chargeTypeId: 183 },
      ],
      mid: [{ typeId: 440 }, { typeId: 527 }, { typeId: 3831 }], // MWD II, Web II, MSE II
      low: [{ typeId: 519 }, { typeId: 519 }], // Gyro II x2
      rigs: [{ typeId: 31674 }], // Small Projectile Burst Aerator II
    });
    // shield base 450 + MSE II flat 1100 (op2 add)
    expect(stats.defense.shieldHp).toBeCloseTo(1550);
    // MWD post-rework: 365 * (1 + 1500000/mass)
    expect(stats.misc.maxVelocity).toBeGreaterThan(800);
    expect(stats.misc.maxVelocity).toBeLessThan(950);
    // sig 42 + 475 MWD bloom
    expect(stats.misc.signatureRadius).toBeCloseTo(517);
    // 3x ~30 dps
    expect(stats.offense.totalDps).toBeGreaterThan(85);
    expect(stats.offense.totalDps).toBeLessThan(95);
    // fit is over CPU -> must be flagged
    expect(stats.summary.cpu[0]).toBeGreaterThan(stats.summary.cpu[1]);
    expect(stats.defense.ehpAverage).toBeGreaterThan(3000);
  });

  d('flags slot overflow', () => {
    const { fit } = evaluate(repo, {
      hullTypeId: 587,
      mid: Array.from({ length: 5 }, () => ({ typeId: 527 })), // 5 webs in 3 mids
    });
    expect(fit.issues.some((i) => i.message.includes('Mid slots'))).toBe(true);
  });

  d('rejects invalid slots, charges, skills, and active drone counts', () => {
    const shipInHigh = evaluate(repo, { hullTypeId: 587, high: [{ typeId: 587 }] });
    expect(shipInHigh.fit.issues.some((i) => i.message.includes('cannot be fitted'))).toBe(true);

    const wrongCharge = evaluate(repo, {
      hullTypeId: 587,
      high: [{ typeId: 2881, chargeTypeId: 12563 }], // Scorch S cannot load in an autocannon
    });
    expect(wrongCharge.fit.issues.some((i) => i.message.includes('cannot be loaded'))).toBe(true);

    const missingSkill = evaluate(repo, {
      hullTypeId: 587,
      high: [{ typeId: 2881 }],
      skills: { 3302: 0 }, // Small Projectile Turret
    });
    expect(missingSkill.fit.issues.some((i) => i.message.includes('Small Projectile Turret 5'))).toBe(true);

    const tenDrones = evaluate(repo, { hullTypeId: 626, drones: Array(10).fill(2454) });
    expect(tenDrones.fit.issues.some((i) => i.message.includes('Active drones'))).toBe(true);
    expect(tenDrones.stats.offense.droneDps).toBeCloseTo(40);

    const capStableAtPeak = evaluate(repo, { hullTypeId: 626, mid: [{ typeId: 440 }] });
    expect(capStableAtPeak.stats.cap.activeDrainPerSec).toBeGreaterThan(capStableAtPeak.stats.cap.avgRegenPerSec);
    expect(capStableAtPeak.stats.cap.stable).toBe(true);
  });

  d('explains when Alpha clone grades have not been imported', () => {
    const db = openDb();
    const saved = db.prepare('SELECT skill_type_id, max_level FROM alpha_skill_limits').all() as {
      skill_type_id: number;
      max_level: number;
    }[];
    db.exec('DELETE FROM alpha_skill_limits');
    const { fit } = evaluate(new Repo(db), { hullTypeId: 587, accountType: 'alpha' });
    for (const r of saved) db.prepare('INSERT INTO alpha_skill_limits VALUES (?,?)').run(r.skill_type_id, r.max_level);
    expect(fit.issues.some((i) => i.message.includes('Alpha skill limits are not imported'))).toBe(true);
  });

  d('search ranks exact match first', () => {
    const rows = repo.search('rifter');
    expect(rows[0]!.typeId).toBe(587);
  });
});
