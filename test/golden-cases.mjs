// Golden-case regression suite — the reported cases, pinned.
//
// Run: npm run golden   (or: node test/golden-cases.mjs)
//
// Uses the on-disk API cache (`cache/`); a cold cache fetches politely through
// lib/api.js. For each case it runs the full analyze pipeline and checks:
//   * verdict and advised template
//   * existingInfobox (phantom-box case)
//   * forbidden templates must not appear in the peer distribution
//   * expected skip reasons must appear (e.g. person-mismatch, kind-mismatch)
//
// This complements the 88-case eval corpus (`npm run eval`): these are the
// individual cases reported in the wild whose failure modes we fixed.

import { readFileSync } from 'node:fs';
import { createApi } from '../lib/api.js';
import { analyze } from '../lib/analyze.js';

const spec = JSON.parse(
  readFileSync(new URL('./golden-cases.json', import.meta.url), 'utf8')
);
const api = createApi({ cacheDir: 'cache', paceMs: 1000 });

let failed = 0;
for (const c of spec.cases) {
  const problems = [];
  let r;
  try {
    r = await analyze(api, c.title, { skipExisting: false });
  } catch (e) {
    console.log(`FAIL  ${c.title}\n      error: ${e.message}`);
    failed += 1;
    continue;
  }
  if (c.verdict !== undefined && r.verdict !== c.verdict) {
    problems.push(`verdict ${JSON.stringify(r.verdict)} != ${JSON.stringify(c.verdict)}`);
  }
  if (c.template !== undefined && r.template !== c.template) {
    problems.push(`template ${JSON.stringify(r.template)} != ${JSON.stringify(c.template)}`);
  }
  if ('existingInfobox' in c && (r.existingInfobox ?? null) !== c.existingInfobox) {
    problems.push(
      `existingInfobox ${JSON.stringify(r.existingInfobox ?? null)} != ${JSON.stringify(c.existingInfobox)}`
    );
  }
  const dist = r.evidence?.distribution ?? {};
  for (const tpl of c.absentFromDistribution ?? []) {
    if (dist[tpl]) problems.push(`forbidden template in distribution: ${tpl} (${dist[tpl]})`);
  }
  const skippedReasons = new Set((r.evidence?.skipped ?? []).map((s) => s.why));
  for (const why of c.skippedIncludes ?? []) {
    if (!skippedReasons.has(why)) problems.push(`expected skip reason "${why}" not present`);
  }
  if (problems.length) {
    failed += 1;
    console.log(`FAIL  ${c.title}`);
    for (const p of problems) console.log(`      ${p}`);
  } else {
    console.log(`PASS  ${c.title} — ${r.verdict}${r.template ? `: ${r.template}` : ''}`);
  }
}
console.log(`\n${spec.cases.length - failed}/${spec.cases.length} golden cases passed`);
if (failed) process.exit(1);
