import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { openDb, getMeta } from './db.js';
import { ensureSde } from './sde/ensure.js';
import { Repo } from './dogma/repo.js';
import { assembleFit } from './dogma/engine.js';
import { evaluate } from './calc/stats.js';
import { MarketApi } from './market/esi.js';

const server = new McpServer({ name: 'eve-fit', version: '0.1.0' });

let repo: Repo | null = null;
function getRepo(): Repo {
  if (!repo) repo = new Repo(openDb());
  return repo;
}

function err(e: unknown) {
  return {
    content: [
      {
        type: 'text' as const,
        text:
          e instanceof Error && /no such table|unable to open/.test(e.message)
            ? 'SDE database not ready. It downloads automatically on first server start (~100 MB, a few minutes) - retry in a minute. If it keeps failing, ask the user to run: npm run sde:update'
            : String(e instanceof Error ? e.message : e),
      },
    ],
    isError: true,
  };
}

// --- eve_search_items -------------------------------------------------------

server.registerTool(
  'eve_search_items',
  {
    title: 'Search EVE items',
    description:
      'Find EVE Online items (ships, modules, rigs, charges, drones) by name substring. ' +
      'Returns typeId needed by the other eve_* tools. Search in English.',
    inputSchema: {
      query: z.string().min(2).describe('Item name substring, e.g. "Rifter", "Shield Extender"'),
      limit: z.number().int().min(1).max(50).default(20).describe('Max results'),
    },
  },
  ({ query, limit }) => {
    try {
      const rows = getRepo().search(query, limit);
      const text =
        rows.length === 0
          ? `No items matching "${query}"`
          : ['typeId | name | group', ...rows.map((r) => `${r.typeId} | ${r.name} | ${groupName(getRepo(), r.groupId)}`)].join('\n');
      return { content: [{ type: 'text', text }] };
    } catch (e) {
      return err(e);
    }
  }
);

function groupName(repo: Repo, id: number): string {
  return repo.groupName(id);
}

// --- eve_get_item -----------------------------------------------------------

server.registerTool(
  'eve_get_item',
  {
    title: 'Get item details',
    description:
      'Full dogma attribute dump for one item type: fitting needs, slots, damages, resistances, skills required. Use after search to inspect candidates.',
    inputSchema: { typeId: z.number().int().positive() },
  },
  ({ typeId }) => {
    try {
      const repo = getRepo();
      const t = repo.type(typeId);
      if (!t) return { content: [{ type: 'text', text: `Unknown typeId ${typeId}` }], isError: true };
      const lines: string[] = [];
      lines.push(`${t.name} (typeId ${t.typeId})`);
      lines.push(`group: ${repo.groupName(t.groupId)}, category: ${categoryName(repo, t.categoryId)}, volume: ${t.volume ?? '?'}`);
      const skills = repo.requiredSkills(typeId);
      if (skills.length)
        lines.push(
          `requires: ${skills.map(([s, l]) => `${typeName(repo, s)} ${l}`).join(', ')}`
        );
      const attrs = repo.baseAttrs(typeId);
      const rows = [...attrs.entries()]
        .filter(([, v]) => v !== 0)
        .map(([id, v]) => ({ name: repo.attrName(id), v }))
        .sort((a, b) => a.name.localeCompare(b.name));
      for (const r of rows.slice(0, 150)) {
        lines.push(`${r.name}: ${round(r.v)}`);
      }
      if (rows.length > 150) lines.push(`... and ${rows.length - 150} more attributes`);
      return { content: [{ type: 'text', text: lines.join('\n') }] };
    } catch (e) {
      return err(e);
    }
  }
);

function categoryName(repo: Repo, id: number): string {
  const row = repo.db.prepare('SELECT name FROM categories WHERE category_id=?').get(id) as
    | { name: string }
    | undefined;
  return row?.name ?? `cat#${id}`;
}

function typeName(repo: Repo, id: number): string {
  return repo.type(id)?.name ?? `#${id}`;
}

function round(n: number): number | string {
  if (Number.isInteger(n)) return n;
  return Math.abs(n) >= 100 ? Number(n.toFixed(1)) : Number(n.toFixed(4));
}

// --- eve_evaluate_fit -------------------------------------------------------

const moduleSchema = z.union([
  z.number().int().positive(),
  z.object({
    typeId: z.number().int().positive(),
    chargeTypeId: z.number().int().positive().optional(),
  }),
]);

const fitSchema = {
  hullTypeId: z.number().int().positive().describe('Ship typeId'),
  high: z.array(moduleSchema).max(10).default([]).describe('High-slot modules, in order'),
  mid: z.array(moduleSchema).max(10).default([]).describe('Mid-slot modules'),
  low: z.array(moduleSchema).max(10).default([]).describe('Low-slot modules'),
  rigs: z.array(moduleSchema).max(3).default([]).describe('Rigs'),
  drones: z.array(z.number().int().positive()).max(20).default([]).describe('Drone typeIds carried'),
  accountType: z.enum(['alpha', 'omega']).default('omega')
    .describe('Account clone state; Alpha uses CCP cloneGrades skill limits, default Omega'),
  skills: z.record(z.string(), z.number().int().min(0).max(5)).optional()
    .describe('Skill level overrides {skillTypeId: level}; default All-5'),
};

server.registerTool(
  'eve_evaluate_fit',
  {
    title: 'Evaluate a ship fit',
    description:
      'Validate and compute stats for a ship fit: CPU/powergrid/slot limits, EHP vs each damage type, resistances, shield regen/boost, DPS per weapon group and drones, capacitor stability estimate, speed/agility. Skills assumed All-5 unless overridden. Always call this instead of guessing numbers.',
    inputSchema: fitSchema,
  },
  async (input) => {
    try {
      const norm = (a?: (number | { typeId: number; chargeTypeId?: number })[]) =>
        (a ?? []).map((m) => (typeof m === 'number' ? { typeId: m } : m));
      const { fit, stats } = evaluate(getRepo(), {
        hullTypeId: input.hullTypeId,
        high: norm(input.high),
        mid: norm(input.mid),
        low: norm(input.low),
        rigs: norm(input.rigs),
        drones: input.drones,
        accountType: input.accountType,
        skills: input.skills,
      });

      const s = stats.summary;
      const d = stats.defense;
      const o = stats.offense;
      const c = stats.cap;

      const L: string[] = [];
      L.push(`FIT: ${fit.ship.name} (${fit.accountType})`);
      const errs = fit.issues.filter((i) => i.severity === 'error');
      L.push(errs.length === 0 ? 'fitting: OK' : `fitting: FAILED (${errs.length})`);
      for (const i of fit.issues) L.push(`  ! ${i.message}`);

      L.push(
        `cpu ${f1(s.cpu[0])}/${s.cpu[1]} tf, pwg ${f1(s.power[0])}/${s.power[1]} MW`,
        `slots h${s.slots.high[0]}/${s.slots.high[1]} m${s.slots.mid[0]}/${s.slots.mid[1]} l${s.slots.low[0]}/${s.slots.low[1]}, rigs ${s.rigs[0]}/${s.rigs[1]} (cal ${s.calibration[0]}/${s.calibration[1]})`,
        `hardpoints turret ${s.hardpoints.turret[0]}/${s.hardpoints.turret[1]}, launcher ${s.hardpoints.launcher[0]}/${s.hardpoints.launcher[1]}`
      );

      L.push(
        `HP shield ${f1(d.shieldHp)} armor ${f1(d.armorHp)} hull ${f1(d.hullHp)}`,
        `EHP avg ${f1(d.ehpAverage)} (em ${f1(d.ehpByType.em)}, therm ${f1(d.ehpByType.thermal)}, kin ${f1(d.ehpByType.kinetic)}, expl ${f1(d.ehpByType.explosive)})`
      );
      const pct = (x: number) => `${Math.round(x * 100)}%`;
      for (const dt of ['em', 'thermal', 'kinetic', 'explosive'] as const) {
        const r = d.resistances[dt];
        L.push(`resist ${dt}: shield ${pct(r.shield)} armor ${pct(r.armor)} hull ${pct(r.hull)}`);
      }
      L.push(
        `shield regen passive peak ${f1(d.passiveShieldRegenPerSec)}/s, active boost ${f1(d.activeShieldBoostPerSec)}/s`
      );

      if (o.weapons.length) {
        for (const w of o.weapons)
          L.push(`dps ${w.name}: ${f1(w.dps)} (volley ${f1(w.volley)}, cycle ${f1(w.cycleTimeSec)}s)`);
      }
      if (o.droneDps > 0) L.push(`drone dps: ${f1(o.droneDps)}`);
      L.push(`TOTAL dps: ${f1(o.totalDps)}`);

      L.push(
        `cap ${f1(c.capacityGj)} GJ, recharge ${f1(c.rechargeTimeSec)}s, drain ${f1(c.activeDrainPerSec)}/s vs avg regen ${f1(c.avgRegenPerSec)}/s -> ${c.stable ? 'STABLE' : 'UNSTABLE (approx)'}`
      );
      L.push(
        `sig ${f1(stats.misc.signatureRadius)} m, speed ${f1(stats.misc.maxVelocity)} m/s, align ${f1(stats.misc.alignTimeSec)}s, target range ${f1(stats.misc.targetRangeKm)} km`
      );
      return { content: [{ type: 'text', text: L.join('\n') }] };
    } catch (e) {
      return err(e);
    }
  }
);

function f1(n: number): string {
  return Number(n.toFixed(1)).toString();
}

// --- eve_price_fit ----------------------------------------------------------

server.registerTool(
  'eve_price_fit',
  {
    title: 'Price items at Jita',
    description:
      'Jita 4-4 prices for a list of typeIds: lowest sell order (buy cost) and highest buy order (sell value). Cached ~30 min. Use totals to check a fit against a budget.',
    inputSchema: {
      typeIds: z.array(z.number().int().positive()).min(1).max(60),
    },
  },
  async ({ typeIds }) => {
    try {
      const market = new MarketApi();
      const prices = await market.prices(typeIds);
      let sellTotal = 0;
      let buyTotal = 0;
      let missing = false;
      const L: string[] = ['typeId | sell(min) | buy(max)'];
      for (const p of prices) {
        if (p.sellMax === null && p.buyMax === null) {
          missing = true;
          L.push(`${p.typeId} | no orders found${p.stale ? ' (stale)' : ''}`);
          continue;
        }
        sellTotal += p.sellMax ?? 0;
        buyTotal += p.buyMax ?? 0;
        L.push(`${p.typeId} | ${fmtIsk(p.sellMax)} | ${fmtIsk(p.buyMax)}`);
      }
      L.push(`TOTAL buy cost (sell orders): ${fmtIsk(sellTotal)} ISK`);
      L.push(`TOTAL sell value (buy orders): ${fmtIsk(buyTotal)} ISK`);
      if (missing) L.push('Note: some typeIds had no Jita orders (NPC-only or wrong id).');
      return { content: [{ type: 'text', text: L.join('\n') }] };
    } catch (e) {
      return err(e);
    }
  }
);

function fmtIsk(n: number | null): string {
  if (n === null) return '-';
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
  return n.toFixed(2);
}

// --- main -------------------------------------------------------------------

async function main(): Promise<void> {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  if (!getMeta(openDb(), 'sde_build')) {
    console.error('eve-fit MCP server: first start - downloading EVE SDE (~100 MB, a few minutes)...');
    void ensureSde()
      .then(() => console.error('eve-fit MCP server: SDE ready.'))
      .catch((e) => console.error('eve-fit MCP server: SDE download failed:', e));
  } else {
    console.error('eve-fit MCP server running');
  }
}

void main();
