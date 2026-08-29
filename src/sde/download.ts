import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { execFileSync } from 'node:child_process';
import { config } from '../config.js';

export async function fetchLatestBuildNumber(): Promise<number | null> {
  try {
    const res = await fetch(config.sdeLatestBuildUrl);
    if (!res.ok) return null;
    const text = await res.text();
    return Number(text.match(/"buildNumber"\s*:\s*(\d+)/)?.[1] ?? 0) || null;
  } catch {
    return null;
  }
}

/**
 * Streams the SDE zip to destPath with retries. Returns the build number.
 * The CDN 403s the shorthand "latest" URLs, so the primary path resolves the
 * build number via latest.jsonl and downloads the build-numbered zip.
 * ponytail: falls back to shelling out to curl because the CCP CDN sometimes
 * rejects undici's TLS handshake with 403 while curl succeeds.
 */
export async function downloadSde(destPath: string): Promise<number> {
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const build = (await fetchLatestBuildNumber()) ?? 0;
  if (build) {
    const url = `${config.sdeBaseUrl}/eve-online-static-data-${build}-jsonl.zip`;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const res = await fetch(url, {
          headers: { 'User-Agent': 'eve-fit-mcp/0.1.0 (Node.js; local fitting assistant)' },
        });
        if (!res.ok || !res.body) throw new Error(`SDE download failed: HTTP ${res.status}`);
        await pipeline(Readable.fromWeb(res.body as never), fs.createWriteStream(destPath));
        return build;
      } catch (e) {
        console.error(`fetch attempt ${attempt} failed (${(e as Error).message}), retrying...`);
        await new Promise((r) => setTimeout(r, 3000 * attempt));
      }
    }
  }
  console.error('falling back to curl ...');
  // Resolve the "latest" redirect first — the CDN rejects GETs of shorthand URLs.
  const effective = execFileSync(
    'curl',
    ['-sIL', '-o', '/dev/null', '-w', '%{url_effective}', `${config.sdeBaseUrl}/eve-online-static-data-latest-jsonl.zip`],
    { encoding: 'utf8' }
  ).trim();
  const fallbackBuild = Number(effective.match(/static-data-(\d+)-jsonl\.zip/)?.[1] ?? 0);
  execFileSync(
    'curl',
    ['-sfL', '--retry', '3', '--max-time', '600', '-o', destPath, effective],
    { stdio: 'inherit' }
  );
  return fallbackBuild || build || ((await fetchLatestBuildNumber()) ?? 0);
}
