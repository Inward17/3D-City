// Fails when a page's code has grown past what it may weigh. Run after a build.
import { readdirSync, readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

/** Kilobytes, compressed, a little above what each was on 2 January 2027. */
const LIMITS = { index: 80, CityViewer: 430, formatSite: 200, 'maplibre-gl': 300 };
const OTHERS = 60;

const folder = new URL('../dist/assets/', import.meta.url);
let over = 0;
for (const file of readdirSync(folder).filter(f => f.endsWith('.js') && !/worker/i.test(f))) {
  const name = Object.keys(LIMITS).find(n => file.startsWith(`${n}-`));
  const limit = LIMITS[name] ?? OTHERS;
  const size = gzipSync(readFileSync(new URL(file, folder))).length / 1000;
  if (size <= limit) continue;
  over++;
  console.error(`${file} is ${size.toFixed(0)} kB compressed; the limit is ${limit} kB.`);
}
if (over > 0) {
  console.error('Load less at once, or raise the limit in scripts/bundleSize.mjs if it is worth it.');
  process.exit(1);
}
console.log('Every bundle is within its limit.');
