import fs from 'node:fs';
import { openDb, getMeta, setMeta } from '../db.js';
import { downloadSde, fetchLatestBuildNumber } from './download.js';
import { importSde } from './import.js';
import { config } from '../config.js';

export async function ensureSde(): Promise<void> {
  const db = openDb();
  const current = getMeta(db, 'sde_build');
  const alphaSkillsImported = (db.prepare('SELECT count(*) AS count FROM alpha_skill_limits').get() as { count: number }).count > 0;

  let build: number;
  if (fs.existsSync(config.sdeZip) && fs.statSync(config.sdeZip).size > 1_000_000) {
    // reuse an already-downloaded zip
    build = Number(getMeta(db, 'sde_zip_build') ?? 0);
    if (!build) {
      console.error(`Using existing ${config.sdeZip} (build unknown -> will import).`);
      build = (await fetchLatestBuildNumber()) ?? 0;
      setMeta(db, 'sde_zip_build', String(build));
    } else {
      console.error(`Using existing ${config.sdeZip} (build ${build}).`);
    }
  } else {
    console.error('Downloading EVE SDE ...');
    build = await downloadSde(config.sdeZip);
    setMeta(db, 'sde_zip_build', String(build));
  }

  if (current && current === String(build) && alphaSkillsImported) {
    console.error(`SDE build ${build} already imported. Delete ${config.dbFile} to force re-import.`);
    fs.rmSync(config.sdeZip, { force: true });
    return;
  }
  if (current === String(build)) console.error('Alpha clone grades are missing; re-importing this SDE build.');

  console.error('Downloading legacy SDE clone grades ...');
  await downloadSde(config.legacySdeZip, 'eve-online-static-data-latest.zip');
  console.error(`Importing SDE build ${build} (this takes a few minutes) ...`);
  const t0 = Date.now();
  const { counts } = await importSde(config.sdeZip, db, build, config.legacySdeZip);
  fs.rmSync(config.sdeZip, { force: true });
  fs.rmSync(config.legacySdeZip, { force: true });

  console.error(`Done in ${((Date.now() - t0) / 1000).toFixed(1)}s:`);
  for (const [k, v] of Object.entries(counts)) console.error(`  ${k}: ${v}`);
}
