import type { DatabaseSync } from 'node:sqlite';
import { openDb } from '../db.js';
import type { SdeModifier } from './modifiers.js';

export interface EffectRow {
  effectId: number;
  name: string;
  category: number;
  modifiers: SdeModifier[];
}

export interface TypeInfo {
  typeId: number;
  name: string;
  nameRu: string | null;
  groupId: number;
  categoryId: number;
  marketGroupId: number | null;
  volume: number | null;
  mass: number | null;
}

export interface SearchResult extends TypeInfo {}

/** Cached read access to the imported SDE database. */
export class Repo {
  readonly db: DatabaseSync;
  #attrIdByName = new Map<string, number>();
  #attrNameById = new Map<number, string>();
  #attrDefault = new Map<number, number>();
  #typeCache = new Map<number, TypeInfo | null>();
  #effectsCache = new Map<number, EffectRow[]>();
  #baseAttrs = new Map<number, Map<number, number>>();
  #skillsCache = new Map<number, [number, number][]>();
  #alphaSkillLimits: Map<number, number> | null = null;

  constructor(db: DatabaseSync = openDb()) {
    this.db = db;
    for (const r of db.prepare('SELECT attribute_id,name,default_value FROM attributes').all() as unknown as { attribute_id: number; name: string; default_value: number }[]) {
      const row = r;
      this.#attrIdByName.set(row.name, row.attribute_id);
      this.#attrNameById.set(row.attribute_id, row.name);
      this.#attrDefault.set(row.attribute_id, row.default_value);
    }
  }

  get sdeBuild(): string {
    const row = this.db.prepare("SELECT value FROM meta WHERE key='sde_build'").get() as
      | { value: string }
      | undefined;
    return row?.value ?? '?';
  }

  attrId(name: string): number | null {
    return this.#attrIdByName.get(name) ?? null;
  }

  attrName(id: number): string {
    return this.#attrNameById.get(id) ?? `attr#${id}`;
  }

  defaultValue(id: number): number {
    return this.#attrDefault.get(id) ?? 0;
  }

  /** All attributes of a type loaded once. */
  baseAttrs(typeId: number): Map<number, number> {
    let m = this.#baseAttrs.get(typeId);
    if (!m) {
      m = new Map();
      const rows = this.db
        .prepare(
          `SELECT a.attribute_id AS id,
                  COALESCE(t.value, a.default_value) AS value
             FROM type_attributes t
             JOIN attributes a USING(attribute_id)
            WHERE t.type_id = ?`
        )
        .all(typeId) as { id: number; value: number }[];
      // include defaults for attrs referenced by modifiers even if absent on type
      for (const r of rows) m.set(r.id, r.value);
      this.#baseAttrs.set(typeId, m);
    }
    return m;
  }

  baseAttrValue(item: { typeId: number }, attrId: number): number {
    const m = this.baseAttrs(item.typeId);
    return m.get(attrId) ?? this.defaultValue(attrId);
  }

  type(typeId: number): TypeInfo | null {
    if (this.#typeCache.has(typeId)) return this.#typeCache.get(typeId)!;
    const row = this.db
      .prepare(
        'SELECT type_id,name,name_ru,group_id,category_id,market_group_id,volume,mass FROM types WHERE type_id=?'
      )
      .get(typeId) as
      | {
          type_id: number;
          name: string;
          name_ru: string | null;
          group_id: number;
          category_id: number;
          market_group_id: number | null;
          volume: number | null;
          mass: number | null;
        }
      | undefined;
    const info: TypeInfo | null = row
      ? {
          typeId: row.type_id,
          name: row.name,
          nameRu: row.name_ru,
          groupId: row.group_id,
          categoryId: row.category_id,
          marketGroupId: row.market_group_id,
          volume: row.volume,
          mass: row.mass,
        }
      : null;
    this.#typeCache.set(typeId, info);
    return info;
  }

  volumeOf(typeId: number): number | null {
    return this.type(typeId)?.volume ?? null;
  }

  massOf(typeId: number): number {
    return this.type(typeId)?.mass ?? 0;
  }

  typeHasEffect(typeId: number, effectName: string): boolean {
    return this.effectsOf(typeId).some((e) => e.name === effectName);
  }

  typeIdByName(name: string): number | null {
    const row = this.db
      .prepare('SELECT type_id FROM types WHERE name_lower = ? COLLATE NOCASE LIMIT 1')
      .get(name.toLowerCase()) as { type_id: number } | undefined;
    return row?.type_id ?? null;
  }

  search(query: string, limit = 20): SearchResult[] {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const rows = this.db
      .prepare(
        `SELECT type_id,name,name_ru,group_id,category_id,market_group_id,volume
           FROM types
          WHERE instr(name_lower, ?) > 0
          ORDER BY CASE WHEN name_lower = ? THEN 0
                        WHEN name_lower LIKE ? THEN 1
                        ELSE 2 END,
                   length(name_lower)
          LIMIT ?`
      )
      .all(q, q, `${q}%`, limit) as unknown as {
      type_id: number;
      name: string;
      name_ru: string | null;
      group_id: number;
      category_id: number;
      market_group_id: number | null;
      volume: number | null;
      mass: number | null;
    }[];
    return rows.map((r) => ({
      typeId: r.type_id,
      name: r.name,
      nameRu: r.name_ru,
      groupId: r.group_id,
      categoryId: r.category_id,
      marketGroupId: r.market_group_id,
      volume: r.volume,
      mass: r.mass,
    }));
  }

  groupName(groupId: number): string {
    const row = this.db.prepare('SELECT name FROM groups WHERE group_id=?').get(groupId) as
      | { name: string }
      | undefined;
    return row?.name ?? `group#${groupId}`;
  }

  effectsOf(typeId: number): EffectRow[] {
    let cached = this.#effectsCache.get(typeId);
    if (cached) return cached;
    const rows = this.db
      .prepare(
        `SELECT e.effect_id, e.name, e.category, e.modifiers
           FROM type_effects te JOIN effects e USING(effect_id)
          WHERE te.type_id = ?`
      )
      .all(typeId) as { effect_id: number; name: string; category: number; modifiers: string | null }[];
    cached = rows.map((r) => ({
      effectId: r.effect_id,
      name: r.name,
      category: r.category,
      modifiers: r.modifiers ? (JSON.parse(r.modifiers) as SdeModifier[]) : [],
    }));
    this.#effectsCache.set(typeId, cached);
    return cached;
  }

  /** [skillTypeId, level] pairs required by the type. */
  requiredSkills(typeId: number): [number, number][] {
    let cached = this.#skillsCache.get(typeId);
    if (cached) return cached;
    const attrs = this.baseAttrs(typeId);
    cached = [];
    for (let i = 1; i <= 6; i++) {
      const skill = attrs.get(this.attrId(`requiredSkill${i}`)!);
      const level = attrs.get(this.attrId(`requiredSkill${i}Level`)!);
      if (skill && level && skill > 0) cached.push([skill, level]);
    }
    this.#skillsCache.set(typeId, cached);
    return cached;
  }

  requiresSkill(typeId: number, skillTypeId: number): boolean {
    return this.requiredSkills(typeId).some(([s]) => s === skillTypeId);
  }

  alphaSkillLevel(skillTypeId: number): number | null {
    if (!this.#alphaSkillLimits) {
      const rows = this.db.prepare('SELECT skill_type_id,max_level FROM alpha_skill_limits').all() as {
        skill_type_id: number;
        max_level: number;
      }[];
      this.#alphaSkillLimits = new Map(rows.map((r) => [r.skill_type_id, r.max_level]));
    }
    return this.#alphaSkillLimits.get(skillTypeId) ?? null;
  }

  hasAlphaSkillLimits(): boolean {
    this.alphaSkillLevel(-1);
    return this.#alphaSkillLimits!.size > 0;
  }

}
