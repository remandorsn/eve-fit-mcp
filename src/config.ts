import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const config = {
  root: ROOT,
  dataDir: path.join(ROOT, 'data'),
  dbFile: path.join(ROOT, 'data', 'eve-sde.db'),
  sdeZip: path.join(ROOT, 'data', 'sde.zip'),
  legacySdeZip: path.join(ROOT, 'data', 'sde-legacy.zip'),

  // SDE
  sdeBaseUrl: 'https://developers.eveonline.com/static-data/tranquility',
  sdeLatestBuildUrl:
    'https://developers.eveonline.com/static-data/tranquility/latest.jsonl',

  // Market
  esiBase: 'https://esi.evetech.net/latest',
  forgeRegionId: 10000002,
  jitaStationId: 60003760, // Jita IV - Moon 4 - Caldari Navy Assembly Plant
  priceCacheTtlMs: 30 * 60 * 1000,

  // Character assumption for calculations
  allSkillsLevel: 5,
} as const;
