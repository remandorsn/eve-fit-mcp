import { openDb } from '../db.js';
import { config } from '../config.js';

export interface JitaPrice {
  typeId: number;
  /** lowest sell order at Jita 4-4 (what you pay to buy now) */
  sellMax: number | null;
  /** highest buy order at Jita 4-4 (what you get selling instantly) */
  buyMax: number | null;
  stale?: boolean;
}

interface Order {
  location_id: number;
  is_buy_order: boolean;
  price: number;
}

export class MarketApi {
  constructor(private db = openDb()) {}

  async prices(typeIds: number[]): Promise<JitaPrice[]> {
    const out: JitaPrice[] = [];
    const missing: number[] = [];
    const stmtSel = this.db.prepare(
      'SELECT sell_max,buy_max,fetched_at FROM price_cache WHERE type_id=?'
    );
    for (const id of typeIds) {
      const row = stmtSel.get(id) as
        | { sell_max: number | null; buy_max: number | null; fetched_at: number }
        | undefined;
      if (
        row &&
        Date.now() - row.fetched_at < config.priceCacheTtlMs
      ) {
        out.push({ typeId: id, sellMax: row.sell_max, buyMax: row.buy_max });
      } else {
        missing.push(id);
      }
    }

    const results = await Promise.all(missing.map((id) => this.fetchOne(id)));
    const stmtIns = this.db.prepare(
      'INSERT OR REPLACE INTO price_cache VALUES (?,?,?,?)'
    );
    results.forEach((p) => {
      if (!p.stale) {
        stmtIns.run(p.typeId, p.sellMax, p.buyMax, Date.now());
      }
      out.push(p);
    });

    return typeIds.map((id) => out.find((p) => p.typeId === id)!);
  }

  private async fetchOne(typeId: number): Promise<JitaPrice> {
    try {
      let sell: number | null = null;
      let buy: number | null = null;
      let page = 1;
      for (;;) {
        const url =
          `${config.esiBase}/markets/${config.forgeRegionId}/orders/` +
          `?order_type=all&type_id=${typeId}&page=${page}`;
        const res = await fetch(url, { headers: { Accept: 'application/json' } });
        if (!res.ok) throw new Error(`ESI HTTP ${res.status}`);
        const orders = (await res.json()) as Order[];
        for (const o of orders) {
          if (o.location_id !== config.jitaStationId) continue;
          if (o.is_buy_order) buy = buy === null ? o.price : Math.max(buy, o.price);
          else sell = sell === null ? o.price : Math.min(sell, o.price);
        }
        const pages = Number(res.headers.get('x-pages') ?? '1');
        if (page >= pages || orders.length === 0) break;
        page++;
        if (page > 30) break; // ponytail: safety cap, Jita rarely exceeds a few pages per item
      }
      return { typeId, sellMax: sell, buyMax: buy };
    } catch {
      // fall back to stale cache entry if we have one
      const row = this.db
        .prepare('SELECT sell_max,buy_max FROM price_cache WHERE type_id=?')
        .get(typeId) as { sell_max: number | null; buy_max: number | null } | undefined;
      return {
        typeId,
        sellMax: row?.sell_max ?? null,
        buyMax: row?.buy_max ?? null,
        stale: true,
      };
    }
  }
}
