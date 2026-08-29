/**
 * Pure dogma modification math, independent from storage.
 *
 * Operation codes reverse-engineered from SDE build 3475088 dogmaEffects
 * (see tests): 0=pre-assign, 1=pre-add, 2=add, 3=subtract, 4=multiply,
 * 5=divide, 6=percentage x(1+v/100) stacking-penalized candidate,
 * 7=percentage x(1+v/100) secondary, -1/9=ignored.
 */

export interface SdeModifier {
  domain?: string;
  func?: string;
  groupID?: number;
  modifiedAttributeID?: number;
  modifyingAttributeID?: number;
  operation?: number;
  skillTypeID?: number;
}

const STACKING_VARIANCE = 7.1289;

export class AttrMods {
  assign: number | null = null;
  add = 0;
  mul = 1;
  div = 1;
  /** percentage points applied multiplicatively with stacking penalty */
  penalized: number[] = [];
  postAssign: number | null = null;

  applyOp(op: number | undefined, value: number): void {
    switch (op) {
      case 0:
        this.assign = value;
        break;
      case 1:
      case 2:
        this.add += value;
        break;
      case 3:
        this.add -= value;
        break;
      case 4:
        this.mul *= value === 0 ? 1 : value;
        break;
      case 5:
        this.div *= value === 0 ? 1 : value;
        break;
      case 6:
      case 7:
        if (value !== 0) this.penalized.push(value);
        break;
      case 9:
        this.postAssign = value;
        break;
      default:
        break; // -1 and unknown ops: ignore
    }
  }

  resolve(base: number): number {
    let v = base;
    if (this.assign !== null) v = this.assign;
    v += this.add;
    v *= this.mul;

    // Stacking penalty: strongest first, k-th gets factor exp(-k^2/7.1289)
    if (this.penalized.length > 1) {
      this.penalized.sort((a, b) => Math.abs(b) - Math.abs(a));
    }
    for (let k = 0; k < this.penalized.length; k++) {
      const strength = this.penalized[k]! / 100;
      v *= 1 + strength * Math.exp(-(k * k) / STACKING_VARIANCE);
    }

    v /= this.div;
    if (this.postAssign !== null) v = this.postAssign;
    return v;
  }
}

/** Collects modifications for every (item, attribute) pair of a fit. */
export class ModificationStore {
  #mods = new Map<object, Map<number, AttrMods>>();

  bucket(owner: object, attributeId: number): AttrMods {
    let perItem = this.#mods.get(owner);
    if (!perItem) {
      perItem = new Map();
      this.#mods.set(owner, perItem);
    }
    let m = perItem.get(attributeId);
    if (!m) {
      m = new AttrMods();
      perItem.set(attributeId, m);
    }
    return m;
  }

  resolve(owner: object, attributeId: number, base: number): number {
    const m = this.#mods.get(owner)?.get(attributeId);
    return m ? m.resolve(base) : base;
  }
}

/**
 * Groups penalized contributions per target attribute before resolution:
 * EVE penalizes per resulting attribute across all contributing sources.
 * We approximate by resolving immediately in insertion order — contributions
 * land in one AttrMods bucket per (item, attr), which preserves the penalty.
 */
export function stackingPenaltyFactors(count: number): number[] {
  const out: number[] = [];
  for (let k = 0; k < count; k++) out.push(Math.exp(-(k * k) / STACKING_VARIANCE));
  return out;
}
