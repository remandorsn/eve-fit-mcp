import {
  assembleFit,
  activeDroneLimit,
  fittingSummary,
  type FitItem,
  type FitResult,
} from '../dogma/engine.js';
import type { Repo } from '../dogma/repo.js';

const DAMAGE_TYPES = ['em', 'thermal', 'kinetic', 'explosive'] as const;
type DamageType = (typeof DAMAGE_TYPES)[number];

const RESONANCE_ATTR: Record<DamageType, { shield: string; armor: string; hull: string }> = {
  em: {
    shield: 'shieldEmDamageResonance',
    armor: 'armorEmDamageResonance',
    hull: 'emDamageResonance',
  },
  thermal: {
    shield: 'shieldThermalDamageResonance',
    armor: 'armorThermalDamageResonance',
    hull: 'thermalDamageResonance',
  },
  kinetic: {
    shield: 'shieldKineticDamageResonance',
    armor: 'armorKineticDamageResonance',
    hull: 'kineticDamageResonance',
  },
  explosive: {
    shield: 'shieldExplosiveDamageResonance',
    armor: 'armorExplosiveDamageResonance',
    hull: 'explosiveDamageResonance',
  },
};

export interface DefenseStats {
  shieldHp: number;
  armorHp: number;
  hullHp: number;
  /** EHP summed over layers per incoming damage type */
  ehpByType: Record<DamageType, number>;
  ehpAverage: number;
  resistances: Record<DamageType, { shield: number; armor: number; hull: number }>;
  passiveShieldRegenPerSec: number;
  activeShieldBoostPerSec: number;
}

export interface WeaponStats {
  name: string;
  dps: number;
  alpha: number;
  volley: number;
  cycleTimeSec: number;
}

export interface OffenseStats {
  weapons: WeaponStats[];
  droneDps: number;
  totalDps: number;
}

export interface CapStats {
  capacityGj: number;
  rechargeTimeSec: number;
  peakRegenPerSec: number;
  avgRegenPerSec: number;
  activeDrainPerSec: number;
  stable: boolean;
}

export interface FitStats {
  summary: ReturnType<typeof fittingSummary>;
  defense: DefenseStats;
  offense: OffenseStats;
  cap: CapStats;
  misc: {
    signatureRadius: number;
    maxVelocity: number;
    alignTimeSec: number;
    targetRangeKm: number;
    scanResPerSec: number;
  };
}

class Names {
  #cache = new Map<string, number>();
  constructor(private repo: Repo) {}
  id(name: string): number {
    let v = this.#cache.get(name);
    if (v === undefined) {
      v = this.repo.attrId(name) ?? -1;
      this.#cache.set(name, v);
    }
    return v;
  }
  get(item: FitItem | null, name: string): number {
    if (!item || this.id(name) < 0) return 0;
    return item.attr(this.id(name));
  }
}

export function computeStats(repo: Repo, fit: FitResult): FitStats {
  const N = new Names(repo);
  const S = fit.ship;

  // --- defense -------------------------------------------------------------
  const shieldHp = N.get(S, 'shieldCapacity');
  const armorHp = N.get(S, 'armorHP');
  const hullHp = N.get(S, 'hp');

  const resistances = {} as DefenseStats['resistances'];
  const ehpByType = {} as Record<DamageType, number>;
  for (const dt of DAMAGE_TYPES) {
    const r = RESONANCE_ATTR[dt];
    // resonance = fraction of damage taken; resist% = 1 - resonance
    const rs = N.get(S, r.shield);
    const ra = N.get(S, r.armor);
    const rh = N.get(S, r.hull);
    resistances[dt] = { shield: 1 - rs, armor: 1 - ra, hull: 1 - rh };
    // effective HP vs this type = sum of layerHp / resonance
    const eff = (hp: number, res: number): number => hp / Math.max(res, 0.05);
    ehpByType[dt] = eff(shieldHp, rs) + eff(armorHp, ra) + eff(hullHp, rh);
  }

  const rechargeMs = N.get(S, 'shieldRechargeRate');
  const avgRegen = rechargeMs > 0 ? shieldHp / (rechargeMs / 1000) : 0;

  let boostPerSec = 0;
  for (const m of fit.mid) {
    if (m.hasEffect('shieldBoosting')) {
      boostPerSec += N.get(m, 'shieldBonus') / Math.max(N.get(m, 'duration') / 1000, 0.001);
    }
  }

  const defense: DefenseStats = {
    shieldHp,
    armorHp,
    hullHp,
    ehpByType,
    ehpAverage:
      (ehpByType.em + ehpByType.thermal + ehpByType.kinetic + ehpByType.explosive) / 4,
    resistances,
    passiveShieldRegenPerSec: avgRegen * 2.5, // peak regen at ~33% shields
    activeShieldBoostPerSec: boostPerSec,
  };

  // --- offense -------------------------------------------------------------
  /**
   * ponytail: raw sustained DPS at All-5, no tracking/optimal/range modeling —
   * add a target-profile model when the agent must compare falloff-limited fits.
   */
  const weapons: WeaponStats[] = [];
  const charMissileMult =
    fit.char.attr(idOr(repo, 'missileDamageMultiplier', 212)) || 1;

  for (const m of [...fit.high]) {
    const rofMs = N.get(m, 'speed');
    if (rofMs <= 0) continue;
    const rofSec = rofMs / 1000;
    if (m.hasEffect('turretFitted')) {
      const mult = N.get(m, 'damageMultiplier');
      const c = m.charge;
      const dmg = c ? chargeDamage(N, c) : 0;
      const volley = dmg > 0 ? dmg * mult : 0;
      weapons.push({
        name: `${m.name}${c ? ` [${c.name}]` : ''}`,
        dps: volley / rofSec,
        alpha: volley,
        volley,
        cycleTimeSec: rofSec,
      });
    } else if (m.hasEffect('useMissiles') || m.hasEffect('launcherFitted')) {
      const c = m.charge;
      const base = c ? chargeDamage(N, c) : 0;
      const volley = base * charMissileMult;
      weapons.push({
        name: `${m.name}${c ? ` [${c.name}]` : ''}`,
        dps: volley / rofSec,
        alpha: volley,
        volley,
        cycleTimeSec: rofSec,
      });
    }
  }

  let droneDps = 0;
  for (const d of fit.drones.slice(0, activeDroneLimit(repo, fit))) {
    const dmg = chargeDamage(N, d);
    const mult = N.get(d, 'damageMultiplier') || 1;
    const rofSec = (N.get(d, 'rateOfFire') || N.get(d, 'speed')) / 1000;
    if (dmg > 0 && rofSec > 0) droneDps += (dmg * mult) / rofSec;
  }

  const offense: OffenseStats = {
    weapons,
    droneDps,
    totalDps: weapons.reduce((s, w) => s + w.dps, 0) + droneDps,
  };

  // --- capacitor -----------------------------------------------------------
  /**
   * ponytail: stability via average regen vs constant drain; no per-cycle sim.
   * Swap in a cycle simulator if agents report borderline fits as stable.
   */
  const capGj = N.get(S, 'capacitorCapacity');
  const rechargeSec = N.get(S, 'rechargeRate') / 1000;
  const avgCapRegen = rechargeSec > 0 ? capGj / rechargeSec : 0;
  let drain = 0;
  for (const m of [...fit.high, ...fit.mid, ...fit.low]) {
    const need = N.get(m, 'capacitorNeed');
    const durMs = N.get(m, 'duration') || N.get(m, 'speed');
    if (need > 0 && durMs > 0) drain += need / (durMs / 1000);
  }
  const cap: CapStats = {
    capacityGj: capGj,
    rechargeTimeSec: rechargeSec,
    peakRegenPerSec: avgCapRegen * 2.5,
    avgRegenPerSec: avgCapRegen,
    activeDrainPerSec: drain,
    stable: drain <= avgCapRegen * 2.5 + 1e-9,
  };

  // --- misc ----------------------------------------------------------------
  let mass = repo.massOf(S.typeId);
  for (const m of [...fit.mid, ...fit.low]) {
    if (
      m.hasEffect('moduleBonusMicrowarpdrive') ||
      m.hasEffect('moduleBonusAfterburner')
    ) {
      mass += N.get(m, 'massAddition');
    }
  }
  const agility = N.get(S, 'agility');
  const align = Math.min(60 * 8, (Math.log(2) * mass * agility) / 500000);

  const misc = {
    signatureRadius: N.get(S, 'signatureRadius'),
    maxVelocity: N.get(S, 'maxVelocity'),
    alignTimeSec: align,
    targetRangeKm: N.get(S, 'maxTargetRange') / 1000,
    scanResPerSec: N.get(S, 'scanResolution'),
  };

  return { summary: fittingSummary(repo, fit), defense, offense, cap, misc };
}

function chargeDamage(N: Names, item: FitItem): number {
  return (
    N.get(item, 'emDamage') +
    N.get(item, 'thermalDamage') +
    N.get(item, 'kineticDamage') +
    N.get(item, 'explosiveDamage')
  );
}

function idOr(repo: Repo, name: string, fallbackId: number): number {
  return repo.attrId(name) ?? fallbackId;
}

// convenience wrapper used by tools
export function evaluate(repo: Repo, input: Parameters<typeof assembleFit>[1]): {
  fit: FitResult;
  stats: FitStats;
} {
  const fit = assembleFit(repo, input);
  const stats = computeStats(repo, fit);
  return { fit, stats };
}
