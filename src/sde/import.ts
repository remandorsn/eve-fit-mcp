import fs from 'node:fs';
import { Unzip, UnzipInflate } from 'fflate';
import type { UnzipFile } from 'fflate';
import type { DatabaseSync } from 'node:sqlite';
import { parse } from 'yaml';
import { setMeta } from '../db.js';

export interface ModifierInfo {
  domain?: string;
  func?: string;
  groupID?: number;
  modifiedAttributeID?: number;
  modifyingAttributeID?: number;
  operation?: number;
  skillTypeID?: number;
}

const WANTED = new Set([
  'types.jsonl',
  'groups.jsonl',
  'categories.jsonl',
  'marketGroups.jsonl',
  'dogmaAttributes.jsonl',
  'dogmaEffects.jsonl',
  'typeDogma.jsonl',
]);

class LineSplitter {
  #buf = '';
  constructor(private onLine: (line: string) => void) {}
  push(text: string, final = false): void {
    this.#buf += text;
    let idx: number;
    while ((idx = this.#buf.indexOf('\n')) >= 0) {
      const line = this.#buf.slice(0, idx);
      this.#buf = this.#buf.slice(idx + 1);
      if (line.trim()) this.onLine(line);
    }
    if (final && this.#buf.trim()) {
      this.onLine(this.#buf);
      this.#buf = '';
    }
  }
}

function locName(v: unknown): string | null {
  if (typeof v === 'string') return v;
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  return (o.en as string) ?? (o.ru as string) ?? null;
}

export interface ImportResult {
  build: number;
  counts: Record<string, number>;
}

export async function importSde(
  zipPath: string,
  db: DatabaseSync,
  buildNumber: number,
  legacyZipPath: string
): Promise<ImportResult> {
  const counts: Record<string, number> = {};
  const bump = (k: string) => {
    counts[k] = (counts[k] ?? 0) + 1;
    if (counts[k] % 200000 === 0) console.error(`  ... ${k}: ${counts[k]}`);
  };

  // groups/categories are referenced by types; collect in memory during the pass,
  // backfill categories afterwards (zip entry order is not guaranteed).
  const groupCategory = new Map<number, number>();

  db.exec('BEGIN');
  try {
    db.exec(`
      DELETE FROM type_effects; DELETE FROM type_attributes; DELETE FROM effects;
      DELETE FROM attributes; DELETE FROM market_groups; DELETE FROM types;
      DELETE FROM groups; DELETE FROM categories;
    `);

    const insCategory = db.prepare('INSERT OR REPLACE INTO categories VALUES (?,?)');
    const insGroup = db.prepare('INSERT INTO groups VALUES (?,?,?)');
    const insMarketGroup = db.prepare('INSERT OR REPLACE INTO market_groups VALUES (?,?,?)');
    const insType = db.prepare(
      'INSERT INTO types VALUES (?,?,?,?,?,?,?,?,?,?,?)'
    );
    const insAttr = db.prepare(
      'INSERT OR IGNORE INTO attributes VALUES (?,?,?,?,?,?)'
    );
    const insTypeAttr = db.prepare('INSERT INTO type_attributes VALUES (?,?,?)');
    const insEffect = db.prepare('INSERT OR REPLACE INTO effects VALUES (?,?,?,?)');
    const insTypeEffect = db.prepare('INSERT INTO type_effects VALUES (?,?,?)');

    await streamZip(zipPath, (baseName, file) => {
      if (!WANTED.has(baseName)) return;
      console.error(`importing ${baseName} ...`);
      const decoder = new TextDecoder();
      const split = new LineSplitter((line) => {
        const row = JSON.parse(line) as Record<string, unknown> & { _key?: number };
        const id = Number(row._key);
        switch (baseName) {
          case 'categories.jsonl': {
            insCategory.run(id, locName(row.name) ?? `cat ${id}`);
            bump('categories');
            break;
          }
          case 'groups.jsonl': {
            const catId = Number(row.categoryID ?? row.category_id ?? -1);
            groupCategory.set(id, catId);
            insGroup.run(id, locName(row.name) ?? `group ${id}`, catId);
            bump('groups');
            break;
          }
          case 'marketGroups.jsonl': {
            insMarketGroup.run(
              id,
              locName(row.name),
              row.parentID == null ? null : Number(row.parentID)
            );
            bump('marketGroups');
            break;
          }
          case 'types.jsonl': {
            const published = row.published === true || row.published === 1;
            const name = locName(row.name);
            if (!published || name == null) return; // keep only usable items
            const gid = Number(row.groupID);
            insType.run(
              id,
              name,
              name.toLowerCase(),
              locName((row.name as Record<string, unknown>).ru) ?? null,
              locName(row.description),
              gid,
              groupCategory.get(gid) ?? -1,
              row.marketGroupID == null ? null : Number(row.marketGroupID),
              typeof row.volume === 'number' ? row.volume : null,
              typeof row.mass === 'number' ? row.mass : null,
              1
            );
            bump('types');
            break;
          }
          case 'dogmaAttributes.jsonl': {
            insAttr.run(
              id,
              String(row.name ?? id),
              locName(row.displayName),
              typeof row.defaultValue === 'number' ? row.defaultValue : 0,
              row.highIsGood === true ? 1 : row.highIsGood === false ? 0 : null,
              row.stackable === true ? 1 : row.stackable === false ? 0 : null
            );
            bump('attributes');
            break;
          }
          case 'dogmaEffects.jsonl': {
            const mods = Array.isArray(row.modifierInfo)
              ? (row.modifierInfo as ModifierInfo[]).filter(
                  (m) => m.func && m.modifiedAttributeID != null && m.modifyingAttributeID != null
                )
              : [];
            insEffect.run(
              id,
              String(row.name ?? ''),
              Number(row.effectCategoryID ?? row.effectCategory ?? -1),
              mods.length ? JSON.stringify(mods) : null
            );
            bump('effects');
            break;
          }
          case 'typeDogma.jsonl': {
            const attrs = row.dogmaAttributes as
              | { attributeID: number; value: number }[]
              | undefined;
            const effs = row.dogmaEffects as { effectID: number; isDefault?: boolean }[] | undefined;
            if (attrs)
              for (const a of attrs) {
                if (a.value != null) insTypeAttr.run(id, a.attributeID, a.value);
              }
            if (effs)
              for (const e of effs) {
                insTypeEffect.run(id, e.effectID, e.isDefault ? 1 : 0);
                bump('typeEffects');
              }
            bump('typeDogma');
            break;
          }
        }
      });

      file.ondata = (err, data, final) => {
        if (err) throw err;
        split.push(decoder.decode(data, { stream: true }), final);
        if (final) split.push(decoder.decode(), true);
      };
      file.start();
    });

    // Zip entry order is not guaranteed, so groups may have arrived after types.
    db.exec(`
      UPDATE types
         SET category_id = COALESCE(
           (SELECT category_id FROM groups WHERE groups.group_id = types.group_id),
           -1
         )
    `);
    counts.alphaSkills = await importAlphaSkillLimits(legacyZipPath, db);
    setMeta(db, 'sde_build', String(buildNumber));
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }

  return { build: buildNumber, counts };
}

async function importAlphaSkillLimits(zipPath: string, db: DatabaseSync): Promise<number> {
  let yaml = '';
  let found = false;
  await streamZip(zipPath, (baseName, file) => {
    if (baseName !== 'cloneGrades.yaml') return;
    found = true;
    const decoder = new TextDecoder();
    file.ondata = (err, data, final) => {
      if (err) throw err;
      yaml += decoder.decode(data, { stream: !final });
      if (final) yaml += decoder.decode();
    };
    file.start();
  });
  if (!found) throw new Error('Legacy SDE is missing fsd/cloneGrades.yaml');

  const limits = alphaSkillLimits(yaml);
  db.exec('DELETE FROM alpha_skill_limits');
  const insert = db.prepare('INSERT INTO alpha_skill_limits VALUES (?,?)');
  for (const [typeId, level] of limits) insert.run(typeId, level);
  return limits.size;
}

export function alphaSkillLimits(yaml: string): Map<number, number> {
  const grades = parse(yaml) as Record<string, { skills?: { typeID: number; level: number }[] }>;
  const limits = new Map<number, number>();
  for (const grade of Object.values(grades)) {
    for (const skill of grade.skills ?? []) {
      limits.set(skill.typeID, Math.max(limits.get(skill.typeID) ?? 0, skill.level));
    }
  }
  return limits;
}

/** Streams wanted entries of a zip through the given handler without loading whole archive into memory. */
function streamZip(
  zipPath: string,
  onEntry: (baseName: string, file: UnzipFile) => void
): Promise<void> {
  return new Promise((resolve, reject) => {
    const unzip = new Unzip();
    unzip.register(UnzipInflate);
    const size = fs.statSync(zipPath).size;
    let read = 0;
    let reported = 0;
    const stream = fs.createReadStream(zipPath, { highWaterMark: 1 << 20 });
    stream.on('data', (chunk) => {
      read += (chunk as Buffer).length;
      const pct = Math.floor((read / size) * 100);
      if (pct >= reported + 20) {
        reported = pct;
        console.error(`  zip read ${pct}%`);
      }
      try {
        unzip.push(chunk as Buffer, false);
      } catch (e) {
        reject(e instanceof Error ? e : new Error(String(e)));
        stream.destroy();
      }
    });
    stream.on('end', () => {
      try {
        unzip.push(new Uint8Array(0), true);
        resolve();
      } catch (e) {
        reject(e instanceof Error ? e : new Error(String(e)));
      }
    });
    stream.on('error', reject);
    unzip.onfile = (file) => {
      const base = file.name.split('/').pop() ?? '';
      try {
        onEntry(base, file);
      } catch (e) {
        reject(e instanceof Error ? e : new Error(String(e)));
        stream.destroy();
      }
    };
  });
}
