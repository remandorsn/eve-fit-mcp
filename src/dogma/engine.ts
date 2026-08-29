import { config } from '../config.js';
import { AttrMods, ModificationStore, type SdeModifier } from './modifiers.js';
import type { Repo } from './repo.js';

export type SlotKind = 'ship' | 'high' | 'mid' | 'low' | 'rig' | 'drone';

export interface ModuleInput {
  typeId: number;
  chargeTypeId?: number;
}

export class FitItem {
  charge: FitItem | null = null;

  constructor(
    readonly typeId: number,
    readonly name: string,
    readonly groupId: number,
    readonly slot: SlotKind,
    private repo: Repo,
    private store: ModificationStore
  ) {}

  attr(attrId: number): number {
    return this.store.resolve(this, attrId, this.repo.baseAttrValue(this, attrId));
  }

  baseAttr(attrId: number): number {
    return this.repo.baseAttrValue(this, attrId);
  }

  bucketFor(attrId: number): AttrMods {
    return this.store.bucket(this, attrId);
  }

  hasEffect(name: string): boolean {
    return this.repo.typeHasEffect(this.typeId, name);
  }
}

export class CharacterAttrs {
  constructor(
    private repo: Repo,
    private store: ModificationStore
  ) {}

  attr(attrId: number): number {
    return this.store.resolve(this, attrId, this.repo.defaultValue(attrId));
  }

  bucketFor(attrId: number): AttrMods {
    return this.store.bucket(this, attrId);
  }
}

export interface FitInput {
  hullTypeId: number;
  high?: ModuleInput[];
  mid?: ModuleInput[];
  low?: ModuleInput[];
  rigs?: ModuleInput[];
  drones?: number[];
  /** skill level overrides; unset skills default to All-5 */
  skills?: Record<number, number>;
  accountType?: 'alpha' | 'omega';
}

export interface FitIssue {
  severity: 'error' | 'warning';
  message: string;
}

export interface FitResult {
  ship: FitItem;
  high: FitItem[];
  mid: FitItem[];
  low: FitItem[];
  rigs: FitItem[];
  drones: FitItem[];
  char: CharacterAttrs;
  skillLevel: (skillTypeId: number) => number;
  accountType: 'alpha' | 'omega';
  issues: FitIssue[];
}

const INFRA_EFFECT_NAMES = new Set([
  'hiPower',
  'medPower',
  'loPower',
  'rigSlot',
  'subSystem',
  'online',
  'structureOnline',
  'skillEffect',
]);

export function assembleFit(repo: Repo, input: FitInput): FitResult {
  const store = new ModificationStore();
  const skills = new Map<number, number>();
  const bump = (id: number) => {
    if (!skills.has(id)) skills.set(id, config.allSkillsLevel);
  };

  const mk = (typeId: number, slot: SlotKind): FitItem => {
    const t = repo.type(typeId);
    if (!t) throw new Error(`Unknown item typeId ${typeId}`);
    for (const [s] of repo.requiredSkills(typeId)) bump(s);
    return new FitItem(typeId, t.name, t.groupId, slot, repo, store);
  };

  const hullType = repo.type(input.hullTypeId);
  if (!hullType) throw new Error(`Unknown hull typeId ${input.hullTypeId}`);

  const ship = mk(input.hullTypeId, 'ship');
  const loadSlots = (list: ModuleInput[] | undefined, slot: SlotKind): FitItem[] =>
    (list ?? []).map((m) => {
      const mod = mk(m.typeId, slot);
      if (m.chargeTypeId != null) mod.charge = mk(m.chargeTypeId, slot);
      return mod;
    });

  const fit: FitResult = {
    ship,
    high: loadSlots(input.high, 'high'),
    mid: loadSlots(input.mid, 'mid'),
    low: loadSlots(input.low, 'low'),
    rigs: loadSlots(input.rigs, 'rig'),
    drones: (input.drones ?? []).map((d) => mk(d, 'drone')),
    char: new CharacterAttrs(repo, store),
    skillLevel: (id) => {
      const level = input.skills?.[id] ?? skills.get(id) ?? config.allSkillsLevel;
      return input.accountType === 'alpha' && repo.hasAlphaSkillLimits()
        ? Math.min(level, repo.alphaSkillLevel(id) ?? 0)
        : level;
    },
    accountType: input.accountType ?? 'omega',
    issues: [],
  };
  for (const [id, lvl] of Object.entries(input.skills ?? {})) skills.set(Number(id), lvl);

  applyEffects(repo, fit);
  validateFitting(repo, fit);
  return fit;
}

function* fitItems(fit: FitResult): Generator<FitItem> {
  yield fit.ship;
  yield* fit.high;
  yield* fit.mid;
  yield* fit.low;
  yield* fit.rigs;
  yield* fit.drones;
}

/**
 * ponytail: generic interpreter covers ~90% of effects via SDE modifierInfo;
 * exotic ones (projected fits, fleet boosts, abyssal mutations, T3 subsystem
 * preAssigns) are out of scope — add targeted handlers when a golden test fails.
 */
function applyEffects(repo: Repo, fit: FitResult): void {
  for (const item of fitItems(fit)) {
    const isShipSource = item === fit.ship;
    for (const effect of repo.effectsOf(item.typeId)) {
      if (INFRA_EFFECT_NAMES.has(effect.name)) continue;
      // ponytail: never assume overheated modules; skip overload self-buffs
      if (effect.name.startsWith('overload')) continue;

      // New-style server-side effects carry no modifierInfo; handle the ones
      // that matter for fitting stats explicitly.
      const hardcoded = HARDCODED_EFFECTS[effect.name];
      if (hardcoded) {
        hardcoded(repo, fit, item);
        continue;
      }
      for (const mod of effect.modifiers) {
        applyModifier(repo, fit, item, isShipSource, mod);
      }
    }
  }
}

/**
 * ponytail: propulsion modules use the post-rework formula
 * vel *= 1 + speedBoostFactor/shipMass, flat sig bloom, added mass.
 * Extend this table when another null-modifier effect proves relevant.
 */
const HARDCODED_EFFECTS: Record<
  string,
  (repo: Repo, fit: FitResult, item: FitItem) => void
> = {
  moduleBonusMicrowarpdrive: applyPropulsion,
  moduleBonusAfterburner: applyPropulsion,
};

function applyPropulsion(repo: Repo, fit: FitResult, item: FitItem): void {
  const A = (name: string): number => {
    const id = repo.attrId(name);
    return id == null ? 0 : item.baseAttr(id);
  };
  const shipMass = Math.max(repo.massOf(fit.ship.typeId), 1);
  const factor = 1 + A('speedBoostFactor') / shipMass;
  fit.ship.bucketFor(id(repo, 'maxVelocity')).applyOp(4, factor);
  const sigBonus = A('signatureRadiusBonus');
  if (sigBonus) fit.ship.bucketFor(id(repo, 'signatureRadius')).applyOp(2, sigBonus);
}

function applyModifier(
  repo: Repo,
  fit: FitResult,
  source: FitItem,
  isShipSource: boolean,
  mod: SdeModifier
): void {
  if (mod.func == null || mod.modifiedAttributeID == null || mod.modifyingAttributeID == null)
    return;

  let value = source.attr(mod.modifyingAttributeID);

  // Ship hull bonuses scale with pilot's level of the filtered skill
  // (pyfa does the same via its `skill=` handler argument).
  const perLevel =
    isShipSource &&
    (mod.func === 'LocationRequiredSkillModifier' || mod.func === 'OwnerRequiredSkillModifier');
  if (perLevel && mod.skillTypeID) value *= fit.skillLevel(mod.skillTypeID);

  if (mod.domain === 'charID') {
    fit.char.bucketFor(mod.modifiedAttributeID).applyOp(mod.operation, value);
    return;
  }

  for (const target of resolveTargets(repo, fit, source, mod)) {
    target.bucketFor(mod.modifiedAttributeID).applyOp(mod.operation, value);
  }
}

function resolveTargets(
  repo: Repo,
  fit: FitResult,
  source: FitItem,
  mod: SdeModifier
): FitItem[] {
  switch (mod.func) {
    case 'ItemModifier':
      // domain selects the single target: itemID -> self, shipID -> hull
      if (mod.domain === 'itemID') return [source];
      if (mod.domain === 'shipID') return [fit.ship];
      return [];
    case 'LocationModifier':
      return [...fitItems(fit)];
    case 'LocationGroupModifier':
      return mod.groupID ? [...fitItems(fit)].filter((i) => i.groupId === mod.groupID) : [];
    case 'LocationRequiredSkillModifier':
    case 'OwnerRequiredSkillModifier':
      return mod.skillTypeID
        ? [...fitItems(fit)].filter(
            (i) =>
              repo.requiresSkill(i.typeId, mod.skillTypeID!) ||
              (i.charge != null && repo.requiresSkill(i.charge.typeId, mod.skillTypeID!))
          )
        : [];
    default:
      return []; // SkillLevelModifier, SystemModifier, EffectStopper, ...
  }
}

// --- fitting validation -----------------------------------------------------

export interface FittingSummary {
  cpu: [number, number];
  power: [number, number];
  slots: { high: [number, number]; mid: [number, number]; low: [number, number] };
  rigs: [number, number];
  calibration: [number, number];
  hardpoints: { turret: [number, number]; launcher: [number, number] };
  droneBay: [number, number];
  droneBandwidth: [number, number];
}

export function fittingSummary(repo: Repo, fit: FitResult): FittingSummary {
  const A = (name: string): number => attrById(repo, fit.ship, name);

  let cpu = 0;
  let power = 0;
  let calibration = 0;
  let turretHp = 0;
  let launcherHp = 0;
  const count = { high: 0, mid: 0, low: 0, rig: 0 };

  for (const m of [...fit.high, ...fit.mid, ...fit.low, ...fit.rigs]) {
    cpu += pos(m.attr(id(repo, 'cpu')));
    power += pos(m.attr(id(repo, 'power')));
    if (m.hasEffect('turretFitted')) turretHp++;
    if (m.hasEffect('launcherFitted')) launcherHp++;
    if (m.slot === 'high') count.high++;
    else if (m.slot === 'mid') count.mid++;
    else if (m.slot === 'low') count.low++;
    else if (m.slot === 'rig') {
      count.rig++;
      calibration += pos(m.baseAttr(id(repo, 'upgradeCost')));
    }
  }

  let droneM3 = 0;
  let droneBw = 0;
  for (const d of fit.drones) {
    droneM3 += repo.volumeOf(d.typeId) ?? 0;
    droneBw += d.attr(id(repo, 'droneBandwidthUsed'));
  }

  return {
    cpu: [cpu, A('cpuOutput')],
    power: [power, A('powerOutput')],
    slots: {
      high: [count.high, A('hiSlots')],
      mid: [count.mid, A('medSlots')],
      low: [count.low, A('lowSlots')],
    },
    rigs: [count.rig, A('rigSlots')],
    calibration: [calibration, A('upgradeCapacity')],
    hardpoints: {
      turret: [turretHp, A('turretSlotsLeft')],
      launcher: [launcherHp, A('launcherSlotsLeft')],
    },
    droneBay: [droneM3, A('droneCapacity')],
    droneBandwidth: [droneBw, A('droneBandwidth')],
  };
}

function validateFitting(repo: Repo, fit: FitResult): void {
  if (fit.accountType === 'alpha' && !repo.hasAlphaSkillLimits()) {
    fit.issues.push({
      severity: 'error',
      message: 'Alpha skill limits are not imported. Run: npm run sde:update',
    });
  }
  const s = fittingSummary(repo, fit);
  const check = (label: string, used: number, max: number, unit = ''): void => {
    if (used > max + 1e-6)
      fit.issues.push({
        severity: 'error',
        message: `${label}: ${f(used)}${unit} used of ${f(max)}${unit}`,
      });
  };
  check('CPU', s.cpu[0], s.cpu[1], ' tf');
  check('Powergrid', s.power[0], s.power[1], ' MW');
  check('High slots', s.slots.high[0], s.slots.high[1]);
  check('Mid slots', s.slots.mid[0], s.slots.mid[1]);
  check('Low slots', s.slots.low[0], s.slots.low[1]);
  check('Rig slots', s.rigs[0], s.rigs[1]);
  check('Calibration', s.calibration[0], s.calibration[1], ' cal');
  check('Turret hardpoints', s.hardpoints.turret[0], s.hardpoints.turret[1]);
  check('Launcher hardpoints', s.hardpoints.launcher[0], s.hardpoints.launcher[1]);
  check('Drone bay', s.droneBay[0], s.droneBay[1], ' m3');
  check('Drone bandwidth', s.droneBandwidth[0], s.droneBandwidth[1], ' Mbit/s');
  check('Active drones', fit.drones.length, activeDroneLimit(repo, fit));

  const slotEffects: Record<'high' | 'mid' | 'low' | 'rig', string> = {
    high: 'hiPower',
    mid: 'medPower',
    low: 'loPower',
    rig: 'rigSlot',
  };
  for (const m of [...fit.high, ...fit.mid, ...fit.low, ...fit.rigs]) {
    const expected =
      m.slot === 'high' || m.slot === 'mid' || m.slot === 'low' || m.slot === 'rig'
        ? slotEffects[m.slot]
        : null;
    if (!expected) continue;
    if (!m.hasEffect(expected)) {
      fit.issues.push({ severity: 'error', message: `${m.name} cannot be fitted in a ${m.slot} slot` });
    }
    if (m.charge && !chargeFits(repo, m)) {
      fit.issues.push({ severity: 'error', message: `${m.charge.name} cannot be loaded into ${m.name}` });
    }
  }

  const checkedSkills = new Set<string>();
  for (const item of fitItems(fit)) {
    for (const requiredItem of [item, ...(item.charge ? [item.charge] : [])]) {
      for (const [skillTypeId, required] of repo.requiredSkills(requiredItem.typeId)) {
        const key = `${requiredItem.typeId}:${skillTypeId}`;
        if (checkedSkills.has(key)) continue;
        checkedSkills.add(key);
        if (fit.skillLevel(skillTypeId) < required) {
          fit.issues.push({
            severity: 'error',
            message: `${requiredItem.name} requires ${repo.type(skillTypeId)?.name ?? skillTypeId} ${required}`,
          });
        }
      }
    }
  }
}

function chargeFits(repo: Repo, module: FitItem): boolean {
  const charge = module.charge!;
  for (let i = 1; i <= 5; i++) {
    if (module.attr(id(repo, `chargeGroup${i}`)) === charge.groupId) return true;
  }
  return false;
}

export function activeDroneLimit(repo: Repo, fit: FitResult): number {
  const dronesSkillId = repo.typeIdByName('Drones');
  return dronesSkillId === null ? 0 : Math.max(0, Math.floor(fit.skillLevel(dronesSkillId)));
}

// --- small lookup caches ----------------------------------------------------

const idCache = new Map<string, number>();

function id(repo: Repo, name: string): number {
  let v = idCache.get(name);
  if (v === undefined) {
    v = repo.attrId(name) ?? -1;
    idCache.set(name, v);
  }
  return v;
}

function attrById(repo: Repo, item: FitItem, name: string): number {
  const i = id(repo, name);
  return i < 0 ? 0 : item.attr(i);
}

function pos(v: number): number {
  return Number.isFinite(v) && v > 0 ? v : 0;
}

function f(n: number): string {
  return Number(n.toFixed(2)).toString();
}
