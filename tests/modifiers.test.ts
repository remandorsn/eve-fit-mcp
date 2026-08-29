import { describe, expect, it } from 'vitest';
import { AttrMods } from '../src/dogma/modifiers.js';
import { alphaSkillLimits } from '../src/sde/import.js';

describe('AttrMods operation semantics', () => {
  it('op2 adds flat values', () => {
    const m = new AttrMods();
    m.applyOp(2, 1100);
    expect(m.resolve(450)).toBe(1550);
  });

  it('op4 multiplies by factor', () => {
    const m = new AttrMods();
    m.applyOp(4, 1.1);
    expect(m.resolve(100)).toBeCloseTo(110);
  });

  it('op6 applies percentage points', () => {
    const m = new AttrMods();
    m.applyOp(6, -37.5);
    expect(m.resolve(3375)).toBeCloseTo(2109.375);
  });

  it('op0 assigns before everything, op9 after everything', () => {
    const m = new AttrMods();
    m.applyOp(0, 10);
    m.applyOp(4, 5);
    expect(m.resolve(999)).toBe(50);
    const m2 = new AttrMods();
    m2.applyOp(9, 7);
    m2.applyOp(4, 100);
    expect(m2.resolve(1)).toBe(7);
  });

  it('order is add -> multiply -> penalized percent', () => {
    const m = new AttrMods();
    m.applyOp(2, 10); // base+10
    m.applyOp(4, 2); // x2
    m.applyOp(6, 100); // +100% => x2
    // (10+10)*2 = 40 -> penalized x2 => 80
    expect(m.resolve(10)).toBe(80);
  });
});

describe('stacking penalties', () => {
  it('second identical modifier is weakened to ~86.9%', () => {
    const m = new AttrMods();
    m.applyOp(6, -37.5);
    m.applyOp(6, -37.5);
    const first = 1 - 0.375;
    const second = 1 - 0.375 * Math.exp(-1 / 7.1289);
    expect(m.resolve(1000)).toBeCloseTo(1000 * first * second, 3);
  });

  it('strongest modifier is applied unpenalized regardless of insertion order', () => {
    const a = new AttrMods();
    a.applyOp(6, -20);
    a.applyOp(6, -60);
    const b = new AttrMods();
    b.applyOp(6, -60);
    b.applyOp(6, -20);
    expect(a.resolve(100)).toBe(b.resolve(100));
  });

  it('zero-value modifiers are ignored (no penalty slot wasted)', () => {
    const m = new AttrMods();
    m.applyOp(6, 0);
    m.applyOp(6, -37.5);
    expect(m.resolve(1000)).toBeCloseTo(625, 3);
  });
});

describe('Alpha clone grades', () => {
  it('keeps the highest skill level across clone grades', () => {
    const limits = alphaSkillLimits([
      { skills: [{ typeID: 3450, level: 1 }] },
      { skills: [{ typeID: 3450, level: 3 }] },
    ]);
    expect(limits.get(3450)).toBe(3);
  });
});
