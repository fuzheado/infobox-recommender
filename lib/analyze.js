// lib/analyze.js — full pipeline for one title (Stages A–C), shared by the
// CLI and the eval harness. Pure function of (api, title) so it behaves
// identically in Node and the future userscript.

import { has } from './api.js';
import { discoverPeers } from './peers.js';
import {
  runCensus,
  censusStages,
  findBareClusters,
  statsOf,
  INFOBOX,
  primaryInfobox,
  templateNamesInWikitext,
  fetchTemplateFacts,
  fetchAssessments,
  fetchTemplatePreconditions,
} from './census.js';
import { decide, decideTwoAxis, buildEvidence, tieredEvaluate, isDecisiveStop, regionBlockedTemplates, templateAdvice } from './decide.js';

const LIST_RE = /^(List|Lists|Timeline|Outline|Index) of/i;
const noop = () => {};

// --- EARLY_STOP knobs -------------------------------------------------------
// EARLY_STOP=1 stops censusing as soon as the evidence is already decisive;
// EARLY_STOP_MIN is the smallest pool that may be stopped early. The default
// floor is the measured accuracy plateau (100 peers), not the smallest decisive
// sample — see §isDecisiveStop in lib/decide.js and ROADMAP §7a for the numbers.
// Opt-in: unset means the full pool is always censused, exactly as before.
const EARLY_STOP_MIN_DEFAULT = 100;
const envNumber = (name, fallback) => {
  const n = Number(globalThis.process?.env?.[name]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};
const envEnabled = (name) =>
  /^(1|true|yes|on)$/i.test(String(globalThis.process?.env?.[name] ?? ''));
// Default-on flag with an escape hatch: unset means `fallback`, so `TWO_AXIS=0`
// restores the legacy single-verdict behaviour without a code change.
const envFlag = (name, fallback) => {
  const raw = globalThis.process?.env?.[name];
  if (raw == null || raw === '') return fallback;
  return /^(1|true|yes|on)$/i.test(String(raw));
};

// EARLY_STOP: census a prefix, then stop once the verdict is already decisive.
// Stages are multiples of the census batch size, and the per-page cache means a
// staged run costs the same number of requests as a single pass when no stop
// fires (each page is fetched once either way). Whatever was skipped is reported
// as `stoppedEarly`, never hidden.
async function censusStaged({ api, peers, peerOrigin, peerTier, log, stopMin, subjectIsPerson, subjectP31, subjectCountries }) {
  let census = null;
  for (const used of censusStages(peers.length)) {
    census = await runCensus({
      api,
      peers: peers.slice(0, used),
      peerOrigin,
      peerTier,
      log,
      subjectIsPerson,
      subjectP31,
      subjectCountries,
    });
    if (used === peers.length) break; // the full pool is always the last stage
    if (used >= stopMin && isDecisiveStop(census)) {
      log({
        stage: 'census',
        label: 'Decisive evidence — census stopped early',
        peers: used,
        of: peers.length,
        coverage: census.coverage,
        dominance: census.dominanceShare,
      });
      return { census, peersUsed: used, stoppedEarly: true };
    }
  }
  return { census, peersUsed: peers.length, stoppedEarly: false };
}

// Validate mode: the article already has an infobox; compare the existing
// choice against peer practice from the census. Advisory — evidence for a
// consensus discussion (MOS:INFOBOXUSE), never a directive.
function compareChoice({ existing, census, result }) {
  const dist = census.distribution ?? {};
  const boxed = census.withInfobox ?? 0;
  const cov = census.coverage ?? 0;
  const rec = result.verdict === 'recommend' ? result.template : null;

  if (result.verdict === 'recommend' && existing === rec) {
    return {
      status: 'consistent',
      current: existing,
      recommended: rec,
      note: `Matches peer practice: {{${rec}}} is used by ${dist[rec]} of ${boxed} boxed peers` +
        (census.subCluster.byClass ? ` (${Math.round(census.subCluster.byClass.coverage * 100)}% of ${census.subCluster.byClass.n} same-class peers)` : '') + '.'
    };
  }
  if (result.verdict === 'recommend') {
    const usedBy = dist[existing] ?? 0;
    return {
      status: 'atypical',
      current: existing,
      recommended: rec,
      note:
        `Peers predominantly use {{${rec}}} (${dist[rec]} of ${boxed} boxed peers); the current {{${existing}}} is used by only ${usedBy} boxed peer${usedBy === 1 ? '' : 's'}` +
        (existing === 'Infobox' ? ' — and the generic {{Infobox}} is the least specific option' : '') +
        '. Worth a discussion, not a mandate.'
    };
  }
  if (result.verdict === 'none-warranted') {
    return {
      status: 'atypical',
      current: existing,
      recommended: null,
      note: `Peers are overwhelmingly without infoboxes (${Math.round(cov * 100)}% coverage); the current infobox makes this article an outlier in its genre.`
    };
  }
  return {
    status: 'inconclusive',
    current: existing,
    recommended: null,
    note: 'Peer evidence is mixed or too thin — no strong signal for or against the current choice.'
  };
}

// Latest revision's wikitext — used to tell the article's OWN template calls
// from templates pulled in transitively (prop=templates reports both).
async function fetchArticleWikitext(api, title) {
  const d = await api.enwiki({
    action: 'query',
    titles: title,
    prop: 'revisions',
    rvprop: 'content',
    rvslots: 'main',
    rvlimit: 1,
  });
  const p = d.query?.pages?.[0];
  return p?.revisions?.[0]?.slots?.main?.content ?? null;
}

// REST API summary for the article digest (title, description, lead extract,
// thumbnail) — fetched concurrently with resolution and streamed to the UI
// via the 'digest' stage event so it can be shown while the census runs.
const restSummaryUrl = (title) =>
  `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, '_'))}`;

export async function analyze(
  api,
  title,
  {
    skipExisting = true,
    log = noop,
    earlyStop = envEnabled('EARLY_STOP'),
    earlyStopMin = envNumber('EARLY_STOP_MIN', EARLY_STOP_MIN_DEFAULT),
    // Two-axis is the default since 2026-10-05 (see lib/decide.js §two-axis);
    // `TWO_AXIS=0` reverts to the legacy single verdict.
    twoAxis = envFlag('TWO_AXIS', true),
  } = {}
) {
  log({ stage: 'resolve', label: 'Resolving article' });
  // Resolve (follow redirects, QID, exclusion flags, own templates — stale
  // {{Infobox requested}} tags are common) + REST summary, concurrently.
  const [data, summary] = await Promise.all([
    api.enwiki({
      action: 'query',
      titles: title,
      redirects: 1,
      prop: 'info|pageprops|templates',
      ppprop: 'wikibase_item|disambiguation',
      tllimit: 500,
      tlnamespace: 10,
    }),
    api.getJson(restSummaryUrl(title)).catch(() => null), // 404/network -> no digest
  ]);
  const page = data.query.pages[0] ?? { missing: true, title };
  if (page.missing) return { title, verdict: 'excluded', reason: 'page does not exist' };

  let existing = (page.templates ?? [])
    .map((t) => t.title.replace(/^Template:/, ''))
    .filter((n) => INFOBOX(n));
  // prop=templates also returns templates used BY the page's templates, so a
  // page with no infobox of its own can look boxed ({{External media}} is a
  // {{Infobox}} wrapper) — the phantom box. Keep only candidates called in the
  // page's own wikitext, plus infoboxes those direct calls transclude
  // ({{Infobox oxygen}} → {{Infobox element}}), so specializations keep their
  // canonical primary while transitive phantoms are dropped.
  let existingPrimary = null;
  if (existing.length) {
    const wikitext = await fetchArticleWikitext(api, page.title).catch(() => null);
    const { redirectMap, transcludes } = await fetchTemplateFacts(api, existing);
    if (wikitext != null) {
      const direct = templateNamesInWikitext(wikitext);
      const keep = new Set(direct.filter((n) => INFOBOX(n)));
      const stack = [...keep];
      while (stack.length) {
        const cur = stack.pop();
        const kids = transcludes[redirectMap[cur] ?? cur] ?? transcludes[cur];
        for (const k of kids ?? []) {
          if (!keep.has(k)) {
            keep.add(k);
            stack.push(k);
          }
        }
      }
      const canon = (n) => redirectMap[n] ?? n;
      const canonKeep = new Set([...keep].flatMap((n) => [n, canon(n)]));
      existing = existing.filter((n) => canonKeep.has(n) || canonKeep.has(canon(n)));
    }
    // Normalize the article's own boxes through redirects + transclusion
    // specificity too (U.S. state beats settlement; prepared food -> food).
    const canon = Object.keys(redirectMap).length
      ? [...new Set(existing.map((n) => redirectMap[n] ?? n))]
      : existing;
    existingPrimary = primaryInfobox(canon, transcludes);
  }

  const base = {
    title: page.title,
    qid: page.pageprops?.wikibase_item ?? null,
    existingInfobox: existingPrimary,
  };

  // Wikidata statement presence (P31 instance-of, P279 subclass-of) + the
  // same-type pointer properties the user's ground-truth work suggested:
  // P39 position held (presidents), P179 part of the series (episodes),
  // P361 part of (states of a country), P155/P156 preceded/succeeded by
  // (same-type chain neighbors). Small filtered wbgetclaims fetches.
  let p31Classes = [];
  let subjectCountries = [];
  let subjectClaimPairs = new Set();
  let wdStatements = { qid: base.qid, p31: 0, p279: 0, statements: null };
  const pointerClaims = { p39: [], p179: [], p361: [], p155: [], p156: [] };
  if (base.qid) {
    // ONE request for every property we need: wbgetentities returns all claims,
    // so the per-property wbgetclaims calls (7 requests, 1s of pacing each in
    // the worst case) are unnecessary. `wbgetclaims is one property per call`
    // is true — which is exactly why this uses wbgetentities instead.
    const ent = await api
      .wikidata({ action: 'wbgetentities', ids: base.qid, props: 'claims', formatversion: 2 })
      .catch(() => null);
    const entity = ent?.entities?.[base.qid];
    const claims = entity?.claims ?? {};
    const vals = (prop) =>
      (claims[prop] ?? []).map((c) => c.mainsnak?.datavalue?.value?.id).filter(Boolean);
    p31Classes = vals('P31');
    subjectCountries = vals('P17');
    subjectClaimPairs = new Set();
    for (const [p, cs] of Object.entries(claims)) {
      for (const c of cs) {
        const id = c.mainsnak?.datavalue?.value?.id;
        if (id) subjectClaimPairs.add(`${p}=${id}`);
      }
    }
    // Statement count (null when the fetch failed or the item is missing):
    // zero statements is a real metadata signal — every Wikidata-driven peer
    // source and guard is off — so the UI calls it out.
    const itemPresent = Boolean(entity) && !entity.missing;
    const statementCount = itemPresent
      ? Object.values(claims).reduce((n, arr) => n + (Array.isArray(arr) ? arr.length : 0), 0)
      : null;
    wdStatements = {
      qid: base.qid,
      p31: p31Classes.length,
      p279: vals('P279').length,
      statements: statementCount,
    };
    pointerClaims.p39 = vals('P39').slice(0, 12);
    pointerClaims.p179 = vals('P179').slice(0, 12);
    pointerClaims.p361 = vals('P361').slice(0, 12);
    pointerClaims.p155 = vals('P155').slice(0, 12);
    pointerClaims.p156 = vals('P156').slice(0, 12);
  }

  // Is the article itself a person? (P31 = Q5 human.) Used to keep person and
  // non-person peers from mixing — null when we don't know, which disables the
  // filter rather than guessing.
  const subjectIsPerson = p31Classes.length ? p31Classes.includes('Q5') : null;

  // Article digest — available immediately, before any census work.
  const digest = {
    title: page.title,
    qid: base.qid,
    shortdesc: page.pageprops?.['wikibase-shortdesc'] ?? summary?.description ?? null,
    description: summary?.description ?? null,
    extract: summary?.extract ?? null,
    thumbnail: summary?.thumbnail?.source ?? null,
    existingInfobox: base.existingInfobox,
    wikidata: wdStatements,
  };
  log({ stage: 'digest', ...digest });

  if (page.ns !== 0) return { ...base, digest, verdict: 'excluded', reason: `namespace ${page.ns}` };
  if (has(page.pageprops, 'disambiguation')) {
    return { ...base, digest, verdict: 'excluded', reason: 'disambiguation page' };
  }
  if (LIST_RE.test(page.title)) return { ...base, digest, verdict: 'excluded', reason: 'list page' };
  if (skipExisting && existing.length) {
    return { ...base, digest, verdict: 'already-has-infobox', template: existing[0] };
  }

  const { peers, peerOrigin, peerTier, groups, banners, counts } = await discoverPeers({
    api,
    title: page.title,
    qid: base.qid,
    p31Classes,
    pointerClaims,
    log,
  });
  // Wikidata contribution ("how much is Wikidata helping"): statement
  // counts + how many P31 classes were usable for the census.
  const wikidata = {
    ...wdStatements,
    classesTotal: counts.classes?.total ?? 0,
    classesUsed: counts.classes?.used ?? 0,
    sparqlPeers: counts.sparql,
  };
  log({
    stage: 'wikidata',
    classesTotal: wikidata.classesTotal,
    classesUsed: wikidata.classesUsed,
    sparqlPeers: wikidata.sparqlPeers,
  });
  // Review classes for the peer samples' annotations run CONCURRENTLY with the
  // census (its own cached namespace, 1 request per 50 peers) so the annotation
  // costs no serial latency; a failure there only costs the annotations.
  const [censusRun, assessmentMap] = await Promise.all([
    earlyStop
      ? censusStaged({ api, peers, peerOrigin, peerTier, log, stopMin: earlyStopMin, subjectIsPerson, subjectP31: p31Classes, subjectCountries })
      : runCensus({ api, peers, peerOrigin, peerTier, log, subjectIsPerson, subjectP31: p31Classes, subjectCountries }).then((census) => ({
          census,
          peersUsed: peers.length,
          stoppedEarly: false,
        })),
    fetchAssessments(api, peers).catch(() => null),
  ]);
  const census = censusRun.census;
  // Bare sub-clusters only matter to the decision when coverage is in the
  // none-warranted band (decide's cluster rule fires at coverage <= 0.25) —
  // skip the extra calls otherwise.
  let bareCluster = [];
  if (census.coverage <= 0.25 && census.bare.length >= 5) {
    log({ stage: 'clusters', label: 'Bare-peer sub-clusters' });
    bareCluster = await findBareClusters({ api, bareTitles: census.bare });
  }
  log({ stage: 'decide', label: 'Decision' });
  // Two-axis (default): coverage decides WHETHER, dominance only advises WHICH,
  // so the tier machinery is not a verdict rescue here — it feeds templateAdvice.
  // Legacy (`TWO_AXIS=0`): flat decision with a tiered "start small and adapt"
  // rescue when the flat logic abstains. Measurements behind both:
  // lib/decide.js §two-axis.
  // Region-specific template guard: templates used only by peers from other
  // countries are excluded from the advice ranking (coverage verdict untouched).
  const skipTemplates = regionBlockedTemplates(census.evaluated, subjectCountries);
  // Template precondition guard: a template whose users share a Wikidata
  // statement (P=Q) that is rare among other peers is conditional on that
  // statement (e.g. an NRHP template's users are all NRHP-listed places). If
  // the article matches none of the conditions, drop the template from advice
  // and re-check the next candidate (max 3).
  if (subjectClaimPairs.size) {
    for (let i = 0; i < 3; i++) {
      const adv = templateAdvice(census, { skipTemplates });
      const tpl = adv?.template;
      if (!tpl || skipTemplates.has(tpl)) break;
      const pre = await fetchTemplatePreconditions(api, census.evaluated, tpl).catch(
        () => null
      );
      if (pre && pre.length && !pre.some((c) => subjectClaimPairs.has(c))) {
        skipTemplates.add(tpl);
        continue;
      }
      break;
    }
  }
  const flat = twoAxis
    ? decideTwoAxis({ title: page.title, page, census, banners, bareCluster, assessments: assessmentMap, skipTemplates })
    : decide({ title: page.title, page, census, banners, bareCluster, assessments: assessmentMap });
  const tiered = !twoAxis && flat.verdict === 'weak-signal' ? tieredEvaluate(census) : null;
  const result = tiered
    ? {
        ...tiered,
        evidence: buildEvidence(census, banners, bareCluster, {
          assessments: assessmentMap,
          preferred: tiered.template ?? null,
        }),
      }
    : flat;

  // Tier strata for the report: cumulative stats per neighborhood tier.
  const maxTier = Math.max(...census.evaluated.map((p) => p.tier ?? 0), 0);
  const tierStats = [];
  for (let k = 1; k <= maxTier; k++) {
    const s = statsOf(census.evaluated.filter((p) => (p.tier ?? Infinity) <= k));
    tierStats.push({
      tier: k,
      n: s.n,
      coverage: Math.round(s.coverage * 100),
      dominant: s.dominant?.template ?? null,
      dominantShare: s.dominant ? Math.round(s.dominanceShare * 100) : 0,
      added: groups[k - 1] ? { kind: groups[k - 1].kind, name: groups[k - 1].name, size: groups[k - 1].size } : null,
    });
  }
  result.evidence.tierStats = tierStats;
  result.evidence.tiers = groups;
  // Transparency for EARLY_STOP: how much of the pool the published evidence
  // actually covers. `total` in the evidence is the evaluable (post-filter)
  // count; these two are about the pool that was offered to the census.
  result.evidence.peerPool = peers.length;
  result.evidence.censusPeers = censusRun.peersUsed;
  result.evidence.stoppedEarly = censusRun.stoppedEarly;

  // Validate mode: the article already has an infobox — compare it with peer
  // practice (skipExisting=false means the census ran).
  if (existing.length) result.comparison = compareChoice({ existing: existingPrimary ?? existing[0], census, result });
  return { ...base, digest, wikidata, ...result, peerCounts: counts };
}
