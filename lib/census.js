// lib/census.js — Stage B: peer infobox census.
//
// Batched prop=templates calls. tllimit=500 is a per-REQUEST total (not
// per-page) and large batches silently truncate template lists mid-alphabet
// (right where "Infobox…" sorts) when the budget lands exactly on a page
// boundary — so completeness is guaranteed by: 50-title batches + tltitle /
// tlcontinue continuation rounds + suspect-only re-queue passes (10-title
// batches) + a final individual pass (single-title queries cannot be
// starved). Same call returns pageprops/info so we can prune non-article
// peers (redirects, disambiguation, missing, ns!=0, list/set-index
// shortdescs) and detect sidebars (which may already serve the infobox
// role).
//
// Sub-cluster split: peers sharing the article's P31 class ('sparql' origin)
// vs category-only peers — surfaces the "event vs concept" case from the doc
// (26/27 boxed elections vs 0/7 bare institution articles).

// Infobox-family templates. The explicit list matters: the *box-style* names
// (Taxobox, Speciesbox, Virusbox…) do not start with "Infobox", and a page using
// one was counted as BARE before 2026-10-05 — which inflated "no infobox
// customary" verdicts for virus/subspecies articles. The list below is
// cross-checked against the Lead Balancer userscript's own INFOBOX_LIKE regex,
// which is an independent (editor-maintained) statement of the same set.
export const INFOBOX = (name) =>
  !name.includes('/') && // subcomponents: styles.css, /denomination, /entry…
  (name.startsWith('Infobox') ||
    [
      'Taxobox',
      'Geobox',
      'Chembox',
      'Drugbox',
      'Infobox3cols',
      'Speciesbox',
      'Subspeciesbox',
      'Infraspeciesbox',
      'Hybridbox',
      'Virusbox',
      'Automatic taxobox',
    ].includes(name));

// --- Direct (own-wikitext) template calls -------------------------------
// `prop=templates` reports templates used BY the page's templates too, not just
// templates the page calls itself: {{External media}} is implemented as a
// {{Infobox}} wrapper, so American Archive of Public Broadcasting came back
// "boxed" (Infobox) with no infobox on the page (the phantom box, ROADMAP
// §7b). The page's own wikitext is the direct evidence for an existing box.
//
// Template names are case-insensitive in the first letter and underscores are
// spaces; normalize both sides before comparing.
export const normalizeTemplateName = (name) => {
  const s = String(name ?? '').trim().replace(/_/g, ' ').replace(/\s+/g, ' ');
  return s ? s[0].toUpperCase() + s.slice(1) : '';
};

// Strip regions whose braces are NOT transclusions: HTML comments,
// <nowiki>, <pre>, <code> and <syntaxhighlight> blocks.
const NON_TRANSCLUDED_RE =
  /<!--[\s\S]*?-->|<(nowiki|pre|syntaxhighlight|code|tt)\b[^>]*>[\s\S]*?<\/\1>/gi;
const TEMPLATE_CALL_RE =
  /\{\{\s*(?:(?:template|subst|safesubst)\s*:\s*)?([^|}\n<]+)/gi;

// All template names written in a page's own wikitext (deduped, normalized).
export function templateNamesInWikitext(wikitext) {
  const src = String(wikitext ?? '').replace(NON_TRANSCLUDED_RE, ' ');
  const out = [];
  const seen = new Set();
  let m;
  TEMPLATE_CALL_RE.lastIndex = 0;
  while ((m = TEMPLATE_CALL_RE.exec(src))) {
    const name = normalizeTemplateName(m[1]);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push(name);
  }
  return out;
}

// Infobox-family templates the page itself transcludes (ignores phantom
// boxes pulled in only by its other templates).
export const directInfoboxesInWikitext = (wikitext) =>
  templateNamesInWikitext(wikitext).filter((n) => INFOBOX(n));

const SIDEBAR = (name) => name.startsWith('Sidebar');

// Structural non-articles that pageprops can't flag but short descriptions
// can: set-index articles and "list of" pages are bare BY CONVENTION and
// drag coverage down + create fake bare clusters (Hypothesis H2, signals.md).
// The shortdesc is already in the census response (pageprops) — free filter.
const SHORTDESC_EXCLUDE =
  /^(list of|lists of|set index|wikimedia|index of|disambiguation|timeline of|outline of)/i;

// The same structural exclusion by TITLE, for peers whose shortdesc is absent
// or generic (Q13406463 'Wikimedia list article'): 12 of one archive's 135
// remaining peers after the person filter were 'List of ...' pages, which are
// bare by convention and drag coverage down. Same prefix rule as the subject
// exclusion in analyze.js (LIST_RE).
const LIST_TITLE_EXCLUDE = /^(List|Lists|Timeline|Outline|Index) of/i;

// Supporting/legacy templates that ride along with a real infobox but are
// never the primary one: the generic meta-template, the legacy 3-column
// wrapper, and medal-record collapsibles (Gaelic games articles stack all
// of these on top of their biography box).
// Supporting/legacy templates that ride along with a real infobox but are
// never the primary one: the generic meta-template, the legacy 3-column
// wrapper, medal-record collapsibles (Gaelic games articles stack all of
// these on top of their biography box), embedded child boxes (US state
// pages embed {{Infobox region symbols}} inside {{Infobox U.S. state}};
// Mount Everest embeds the UNESCO World Heritage child box), and
// "(meta)" meta-templates ({{Infobox isotopes (meta)}}).
export const SUPPORTING_INFOBOXES = new Set([
  'Infobox',
  'Infobox3cols',
  'Infobox medal templates',
  'Infobox region symbols',
  'Infobox UNESCO World Heritage Site',
  'Infobox designation list', // embedded child box (heritage designations)
]);

export const isSupportingInfobox = (name) =>
  SUPPORTING_INFOBOXES.has(name) ||
  name.endsWith('(meta)') ||
  name.endsWith(' isotopes'); // per-element isotope-table boxes ({{Infobox americium isotopes}})

// Generic place boxes that lose to any more specific candidate: a US state
// article stacks {{Infobox U.S. state}} + {{Infobox settlement}} — the
// settlement box (18 chars, and "U.S." is short) would win on length alone.
const GENERIC_PLACE = new Set(['Infobox settlement', 'Infobox subdivision']);

// Section-specific boxes that ride under a subject box — {{Infobox
// university rankings}} / {{Infobox US university ranking}} under
// {{Infobox university}}, {{Infobox medal record}} under {{Infobox
// sportsperson}}, {{Infobox tennis career statistics}} under {{Infobox
// tennis biography}}. They must never win the primary slot. The penalty is
// relative (applied only when another infobox is on the page), so a page
// whose only infobox is "Infobox award" is untouched.
const SUBSIDIARY_SUFFIX_RE =
  / (rankings?|records?|statistics|honou?rs|championships?|results?|performances?)$/i;

// Pick the PRIMARY infobox for a page: exclude supporting boxes, penalize
// generic place boxes and subsidiary section boxes, then take the most
// specific (longest name). Falls back to the longest name for legacy-only
// pages. (`transcludes` is accepted for the future specificity ladder but
// not yet used — transclusion-based ranking proved label-divergent for
// person-family stacks.)
export function primaryInfobox(boxes, transcludes = {}) {
  const candidates = boxes.filter((n) => !isSupportingInfobox(n));
  const pool = candidates.length ? candidates : boxes;
  if (!pool.length) return null;
  const penalty = (a) =>
    (GENERIC_PLACE.has(a) ? 1000 : 0) +
    (pool.some((b) => b !== a && (a.startsWith(b + ' ') || SUBSIDIARY_SUFFIX_RE.test(a)))
      ? 1000
      : 0);
  const score = (a) => a.length - penalty(a);
  return [...pool].sort((a, b) => score(b) - score(a) || a.localeCompare(b))[0];
}

import { chunk, has } from './api.js';
import { MAINTENANCE_CATEGORY_RE } from './peers.js';

// Stage B+: sub-cluster the BARE peers — categories they share with each
// other reveal a possible "no infobox customary" sub-genre (the doc's
// event-vs-concept case: 7 bare institution articles sharing the same
// category while 26 boxed elections share another).
export async function findBareClusters({ api, bareTitles, minMembers = 3, maxTitles = 60 }) {
  const titles = bareTitles.slice(0, maxTitles);
  if (titles.length < minMembers) return [];
  const shared = new Map(); // category name -> Set(bare titles)
  for (const batch of chunk(titles, 50)) {
    const data = await api.enwiki({
      action: 'query',
      titles: batch.join('|'),
      prop: 'categories',
      cllimit: 100,
      clshow: '!hidden', // prop=categories returns no hidden flag — exclude via clshow
    });
    for (const page of data.query?.pages ?? []) {
      for (const c of page.categories ?? []) {
        const name = c.title.replace(/^Category:/, '');
        if (MAINTENANCE_CATEGORY_RE.test(name)) continue;
        if (!shared.has(name)) shared.set(name, new Set());
        shared.get(name).add(page.title);
      }
    }
  }
  return [...shared.entries()]
    .filter(([, s]) => s.size >= minMembers)
    .map(([category, s]) => ({ category, n: s.size, members: [...s] }))
    .sort((a, b) => b.n - a.n)
    .slice(0, 5);
}

// Resolve template redirects + direct transclusions (one batched call):
// {{Infobox prepared food}} redirects to {{Infobox food}}; and if template A
// transcludes template B ({{Infobox U.S. state}} is built on {{Infobox
// settlement}}), A is the specialization. Returns {redirectMap,
// transcludes} keyed by canonical (post-redirect) template name.
export async function fetchTemplateFacts(api, names) {
  const redirectMap = {};
  const transcludes = {}; // canonical name -> Set(infobox-family names it directly transcludes)
  const uniq = [...new Set(names)].filter(Boolean);
  for (const batch of chunk(uniq, 50)) {
    const d = await api.enwiki({
      action: 'query',
      titles: batch.map((n) => `Template:${n}`).join('|'),
      redirects: 1,
      prop: 'templates',
      tllimit: 500,
      tlnamespace: 10,
      formatversion: 2,
    });
    for (const r of d.query?.redirects ?? []) {
      redirectMap[r.from.replace(/^Template:/, '')] = r.to.replace(/^Template:/, '');
    }
    for (const p of d.query?.pages ?? []) {
      const canon = p.title.replace(/^Template:/, '');
      transcludes[canon] = new Set(
        (p.templates ?? [])
          .map((t) => t.title.replace(/^Template:/, ''))
          .filter((n) => INFOBOX(n))
      );
    }
  }
  return { redirectMap, transcludes };
}

// Back-compat wrapper.
export const resolveTemplateRedirects = (api, names) =>
  fetchTemplateFacts(api, names).then((r) => r.redirectMap);

const noop = () => {};

// Fetch complete template lists for a set of pages.
//
// tllimit=500 is a per-REQUEST total (not per-page), and the API silently
// drops trailing pages when the budget lands exactly on a page boundary (no
// continue token) — so this is a multi-pass loop:
//   - big batches (50 titles) + tltitle continuation rounds: each round
//     serves another ~500 templates, so ~15 rounds cover 150 peers instead
//     of 30 separate small-batch calls;
//   - a batch whose cumulative template count reached the 500 cap may have
//     starved its trailing pages — empty results there are SUSPECT and are
//     re-queued; a batch that ended below the cap is complete, so its empty
//     pages are genuinely bare;
//   - re-queue passes use 10-title batches (10 typical pages ≈ 300 templates
//     < 500, so truncation is effectively impossible and genuinely bare
//     pages verify as bare); anything still suspect after that is resolved
//     with individual queries, which cannot be starved at all.
async function fetchPageData(api, titles, log) {
  const pageData = new Map(); // title -> {templates: [], page}
  // Per-PAGE hits first: the URL cache keys on the batch composition, so a
  // changed batch size would otherwise re-fetch everything. Peer sets also
  // overlap heavily between articles, so this is the cheapest cache layer.
  let toFetch = [];
  for (const t of titles) {
    const hit = api.readKeyed?.('templates', t);
    if (hit) pageData.set(t, hit);
    else toFetch.push(t);
  }
  let pass = 0;
  while (toFetch.length && pass < 3) {
    const next = [];
    // 25 titles/batch, not 50: continuation rounds (500 template rows each) are
    // SERIAL within a batch, so a 50-title batch over template-heavy peers
    // becomes a ~10-round chain pacing at 1s per round — the census chain, not
    // the wave rate, is then the bottleneck. Measured cold (2026-10-04):
    // Abraham Lincoln (147 peers, ~100 templates each) 26.8s at 50 -> 13.7s at
    // 25, same request count; Canut revolts 20.4s -> 6.6s overall. 12 is worse
    // (more requests; the run becomes wave-bound). Accuracy verified at both
    // sizes: `npm run eval` = 57/6/25 (90%) with the per-page cache warmed.
    // Re-queue passes stay at 10.
    const batchSize = pass === 0 ? 25 : 10;
    // Batches are independent, so fetch them concurrently: the api pacer
    // queues them into per-host waves (≤ maxPerWave in flight) instead of the
    // old sequential loop, which cost one pacing slot per batch. Continuation
    // rounds *within* a batch stay sequential (they are logically one query).
    await Promise.all(
      chunk(toFetch, batchSize).map(async (batch) => {
        const params = {
          action: 'query',
          titles: batch.join('|'),
          prop: 'templates|pageprops|info',
          tllimit: 500,
          tlnamespace: 10,
        };
        let cumulative = 0;
        for (let round = 0; ; round++) {
          const data = await api.enwiki(params);
          for (const page of data.query?.pages ?? []) {
            if (!pageData.has(page.title)) pageData.set(page.title, { templates: [], page });
            const tpls = page.templates ?? [];
            pageData.get(page.title).templates.push(...tpls.map((t) => t.title));
            cumulative += tpls.length;
          }
          const cont = data.continue;
          // NB: with multiple props (templates|pageprops|info) the API uses the
          // GENERIC continuation: `continue: '||pageprops|info'` + the module
          // param `tlcontinue` (pageid|ns|title). A single-prop query instead
          // returns `tltitle`. Check both, echo both back.
          const resume = cont?.tltitle ?? cont?.tlcontinue;
          if (!resume) break;
          if (round >= 20) {
            console.warn('  [census] continuation exceeded 20 rounds; remainder dropped');
            break;
          }
          Object.assign(params, cont); // echo back continue (+ tltitle/tlcontinue)
        }
        // budget exhausted => trailing empties may be starved; re-queue them
        if (cumulative >= 500) {
          for (const t of batch) {
            const got = pageData.get(t);
            if (got && got.templates.length === 0) next.push(t);
          }
        }
        // persist per-page results so a future batch-shape change (or another
        // article using the same peer) needs no network at all
        for (const t of batch) {
          const got = pageData.get(t);
          if (got && got.page) api.writeKeyed?.('templates', t, got);
        }
      })
    );
    toFetch = next;
    pass++;
    log({ stage: 'census', done: titles.length - toFetch.length, total: titles.length });
  }
  // final safety: individual queries cannot be starved — resolves any page
  // still suspect (only possible after truncation in a 10-title batch, i.e.
  // a page with >50 templates in a batch of near-maximum size)
  await Promise.all(
    toFetch.map(async (t) => {
      const d = await api.enwiki({
        action: 'query',
        titles: t,
        prop: 'templates|pageprops|info',
        tllimit: 500,
        tlnamespace: 10,
      });
      const p = d.query.pages[0];
      const entry = { templates: (p.templates ?? []).map((x) => x.title), page: p };
      pageData.set(t, entry);
      api.writeKeyed?.('templates', t, entry);
    })
  );
  return pageData;
}

// Stats for any subset of evaluated peers (used for the flat census AND the
// tiered neighborhood evaluation).
import { familyOf, familyById } from './families.js';

// --- review class (WikiProject assessments) ---------------------------------
//
// `pageassessments` is the PageAssessments extension's aggregation of talk-page
// WikiProject banners: {Project: {class, importance}}. It is used only to
// ANNOTATE the peer samples in the report ("GA", "FA") — never to order them by
// quality, because a reviewed article is the opposite of a typical one: ranking by
// it would overstate genre practice while the counts (from the whole pool) stayed
// correct. See HANDOFF §7.
const CLASS_RANK = [
  'fa', 'fl', 'a', 'ga', 'b', 'c', 'start', 'stub', 'list', 'current', 'future',
  'book', 'category', 'disambig', 'redirect', 'template', 'project', 'na', 'fm',
  'portal', 'draft', 'user', 'file',
];

/** Highest-ranked class across a page's WikiProject assessments, or null. */
export function bestClass(assessments) {
  if (!assessments || typeof assessments !== 'object') return null;
  let best = null;
  for (const [project, v] of Object.entries(assessments)) {
    const c = String(v?.class ?? '').trim();
    if (!c) continue;
    const rank = CLASS_RANK.indexOf(c.toLowerCase());
    if (rank === -1) continue;
    // Keep the class as written ('GA', 'Start', 'List') — only the comparison is
    // case-insensitive; uppercasing the label turned 'Start' into 'START'.
    if (!best || rank < best.rank) best = { class: c, rank, project };
  }
  return best ? { class: best.class, project: best.project } : null;
}

// Fetched separately from (and concurrently with) the census on purpose: the
// per-page template cache already holds ~13k peers WITHOUT assessments, so folding
// this into the census call would leave the annotation missing for every
// already-cached peer. One batched call per 50 peers, cached per title in its own
// namespace, so re-runs and overlapping analyses cost nothing.
export async function fetchAssessments(api, titles) {
  const out = new Map();
  const missing = [];
  for (const t of titles) {
    const hit = api.readKeyed?.('assess', t);
    if (hit) out.set(t, hit.reviewed ?? null);
    else missing.push(t);
  }
  for (const batch of chunk(missing, 50)) {
    const d = await api.enwiki({
      action: 'query',
      titles: batch.join('|'),
      prop: 'pageassessments',
      formatversion: 2,
    });
    const seen = new Set();
    for (const p of d.query?.pages ?? []) {
      const reviewed = bestClass(p.pageassessments);
      seen.add(p.title);
      api.writeKeyed?.('assess', p.title, { reviewed });
      out.set(p.title, reviewed);
    }
    // cache the misses too, so an absent page is not re-fetched forever — and
    // answer for it now, so callers see null rather than undefined
    for (const t of batch) {
      if (!seen.has(t)) {
        api.writeKeyed?.('assess', t, { reviewed: null });
        out.set(t, null);
      }
    }
  }
  return out;
}

// --- Peer entity info: person / kind / country ----------------------------
// Category peers are grouped by TOPIC categories, so a non-person article's
// peer pool can contain people (Library of Congress -> staff biographies) and
// peers of a structural kind (awards, Wikimedia list articles). A geo-topic
// category can also mix countries ("Buildings and structures completed in
// 1850"). We fetch each peer's Wikidata P31 classes and P17 countries once —
// cached per QID in namespace `peerinfo`, one WDQS wave per 50 peers — and use
// three conservative filters:
//   * person-ness must match the article's (P31 = Q5 human)
//   * structural kinds (award, list article) are dropped unless the article is
//     of that kind; a peer counts as structural only when EVERY P31 class is
// Countries are carried on the evaluated peers (not used to drop peers — world
// cities and international genres legitimately mix countries) so the decision
// layer can suppress a template that is used ONLY by foreign-country peers.
export const HUMAN_QID = 'Q5';
export const KIND_DENY = {
  award: 'Q618779',
  list: 'Q13406463', // Wikimedia list article
};
const KIND_DENY_QIDS = Object.values(KIND_DENY);

// qid -> { classes: [P31 QIDs], countries: [P17 QIDs] }
export async function fetchPeerInfo(api, qids) {
  const out = {};
  const unknown = [];
  for (const qid of [...new Set(qids.filter(Boolean))].sort()) {
    const hit = api.readKeyed?.('peerinfo', qid);
    if (hit && Array.isArray(hit.classes) && Array.isArray(hit.countries)) {
      out[qid] = { classes: hit.classes, countries: hit.countries };
    } else unknown.push(qid);
  }
  if (unknown.length && api.sparql) {
    const batches = chunk(unknown, 50);
    // All batches in one wave (the pacer admits up to 4 concurrent requests
    // per host), so a 150-peer census costs one wave, not three.
    const results = await Promise.all(
      batches.map((batch) =>
        api.sparql(
          'SELECT DISTINCT ?item ?class ?country WHERE { VALUES ?item { ' +
            batch.map((q) => `wd:${q}`).join(' ') +
            ' } { ?item wdt:P31 ?class . } UNION { ?item wdt:P17 ?country . } }'
        )
      )
    );
    for (let i = 0; i < batches.length; i++) {
      const cls = {};
      const ctry = {};
      for (const row of results[i] ?? []) {
        const item = String(row.item ?? '').split('/').pop();
        if (!item) continue;
        if (row.class) (cls[item] ??= []).push(String(row.class).split('/').pop());
        if (row.country) (ctry[item] ??= []).push(String(row.country).split('/').pop());
      }
      for (const q of batches[i]) {
        const classes = [...new Set(cls[q] ?? [])];
        const countries = [...new Set(ctry[q] ?? [])];
        out[q] = { classes, countries };
        api.writeKeyed?.('peerinfo', q, { classes, countries });
      }
    }
  }
  return out;
}

// class QID -> [denied-kind QIDs it descends from] (cached in `classkind`)
export async function fetchClassKinds(api, classQids) {
  const out = {};
  const unknown = [];
  for (const qid of [...new Set(classQids.filter(Boolean))].sort()) {
    const hit = api.readKeyed?.('classkind', qid);
    if (hit && Array.isArray(hit.kinds)) out[qid] = hit.kinds;
    else unknown.push(qid);
  }
  if (unknown.length && api.sparql) {
    const batches = chunk(unknown, 50);
    const results = await Promise.all(
      batches.map((batch) =>
        api.sparql(
          'SELECT DISTINCT ?class ?deny WHERE { VALUES ?class { ' +
            batch.map((q) => `wd:${q}`).join(' ') +
            ' } VALUES ?deny { ' +
            KIND_DENY_QIDS.map((q) => `wd:${q}`).join(' ') +
            ' } ?class wdt:P279* ?deny . }'
        )
      )
    );
    for (let i = 0; i < batches.length; i++) {
      const byClass = {};
      for (const row of results[i] ?? []) {
        const cls = String(row.class ?? '').split('/').pop();
        const deny = String(row.deny ?? '').split('/').pop();
        if (cls && deny) (byClass[cls] ??= []).push(deny);
      }
      for (const q of batches[i]) {
        const kinds = byClass[q] ?? [];
        out[q] = kinds;
        api.writeKeyed?.('classkind', q, { kinds });
      }
    }
  }
  return out;
}

// --- Template precondition guard -----------------------------------------
// Some templates are only correct for subjects that carry a specific Wikidata
// statement: {{Infobox NRHP}} is for places designated a US National Register
// of Historic Places listing, and its peer users share P1435 = Q19558910
// (heritage designation = NRHP listed place) at 13/14, while the rest of the
// peer pool does not. Detect that generally: a (property, value) pair held by
// >=70% of the template's peer users and by <=20% of other boxed peers is a
// precondition of that template. Only item-valued statements count (isIRI) —
// external IDs are unique per item and cannot be shared preconditions.
// Cached per template (`templatepre2`), so a template is characterised once
// and later analyses only check the article's own claims (already fetched).
export const CONDITION_USER_SHARE = 0.7;
export const CONDITION_OTHER_SHARE = 0.2;

export async function fetchTemplatePreconditions(api, evaluated, template) {
  const hit = api.readKeyed?.('templatepre4', template);
  if (hit && Array.isArray(hit.conditions)) return hit.conditions;
  const users = evaluated.filter((p) => p.primary === template && p.qid);
  const others = evaluated.filter((p) => p.primary && p.primary !== template && p.qid);
  if (users.length < 3 || others.length < 3 || !api.sparql) return null;
  const uq = users.map((p) => `wd:${p.qid}`).join(' ');
  const rows = await api.sparql(
    'SELECT ?prop ?value (COUNT(DISTINCT ?item) AS ?n) WHERE { VALUES ?item { ' +
      uq +
      ' } ?item ?prop ?value . FILTER(STRSTARTS(STR(?prop), STR(wdt:))) FILTER(isIRI(?value)) } GROUP BY ?prop ?value'
  );
  const minUsers = Math.ceil(users.length * CONDITION_USER_SHARE);
  // Only STATUS / DESIGNATION statements are preconditions. Broad content or
  // classification fields are not: P31 is subclass-flexible and often missing
  // (an archive is an organisation), country is the region guard's job,
  // {{Infobox street}} users share a highway-system value (P16), and external
  // IDs (NRHP ref number, Roma road ID, church monument IDs) are routinely
  // missing from valid articles — all of those produced false blocks. P1435
  // (heritage designation) is the generic Wikidata statement for an official
  // heritage listing: NRHP, UK listed buildings, monuments historiques, etc.
  const SKIP_CONDITION_PROPS = new Set(['P1435']);
  const candidates = (rows ?? [])
    .filter((r) => Number(r.n ?? 0) >= minUsers)
    .filter((r) => SKIP_CONDITION_PROPS.has(String(r.prop ?? '').split('/').pop()))
    .map((r) => ({
      prop: String(r.prop ?? '').split('/').pop(),
      value: String(r.value ?? '').split('/').pop(),
      n: Number(r.n ?? 0),
    }))
    .filter((c) => c.prop && c.value);
  let conditions = [];
  if (candidates.length) {
    const oq = others.map((p) => `wd:${p.qid}`).join(' ');
    const orows = await api.sparql(
      'SELECT ?prop ?value (COUNT(DISTINCT ?item) AS ?n) WHERE { VALUES ?item { ' +
        oq +
        ' } VALUES ?prop { ' +
        [...new Set(candidates.map((c) => `wdt:${c.prop}`))].join(' ') +
        ' } VALUES ?value { ' +
        [...new Set(candidates.map((c) => `wd:${c.value}`))].join(' ') +
        ' } ?item ?prop ?value . } GROUP BY ?prop ?value'
    );
    const ocounts = {};
    for (const r of orows ?? []) {
      const key = `${String(r.prop ?? '').split('/').pop()}=${String(r.value ?? '').split('/').pop()}`;
      ocounts[key] = Number(r.n ?? 0);
    }
    conditions = candidates
      .filter(
        (c) => (ocounts[`${c.prop}=${c.value}`] ?? 0) / others.length <= CONDITION_OTHER_SHARE
      )
      .map((c) => `${c.prop}=${c.value}`);
  }
  api.writeKeyed?.('templatepre4', template, { conditions });
  return conditions;
}

export function statsOf(evaluated) {
  const total = evaluated.length;
  const withInfobox = evaluated.filter((p) => p.infoboxes.length > 0);
  const withSpecific = withInfobox.filter((p) => p.primary).length;
  const distribution = {};
  for (const p of withInfobox) {
    if (p.primary) distribution[p.primary] = (distribution[p.primary] ?? 0) + 1;
  }
  const dominantEntry = Object.entries(distribution).sort((a, b) => b[1] - a[1])[0] ?? null;
  // Family view of the same numbers (lib/families.js): exact names may split while
  // the same KIND of box dominates — officeholder + person + musical artist =
  // the biographical family. Denominator matches dominanceShare (pages with a
  // primary) so the two shares are comparable.
  const familyDistribution = {};
  for (const [tpl, n] of Object.entries(distribution)) {
    const id = familyOf(tpl);
    if (id) familyDistribution[id] = (familyDistribution[id] ?? 0) + n;
  }
  const familyEntry = Object.entries(familyDistribution).sort((a, b) => b[1] - a[1])[0] ?? null;
  const family = familyEntry ? familyById(familyEntry[0]) : null;
  return {
    n: total,
    withInfobox: withInfobox.length,
    coverage: total ? withInfobox.length / total : 0,
    distribution,
    dominant: dominantEntry ? { template: dominantEntry[0], count: dominantEntry[1] } : null,
    dominanceShare: dominantEntry ? dominantEntry[1] / (withSpecific || 1) : 0,
    familyDistribution,
    dominantFamily: family
      ? { id: family.id, label: family.label, base: family.base, count: familyEntry[1] }
      : null,
    familyDominanceShare: familyEntry ? familyEntry[1] / (withSpecific || 1) : 0,
  };
}

// Census prefix sizes to try when EARLY_STOP is on, ascending, ending exactly
// at the full pool.
//
// Multiples of the 25-title first-pass batch on purpose: the per-page cache
// (`cache/templates/`) makes a second, longer pass cost only the pages it has
// not seen yet, so a staged census issues the same number of requests as a
// single pass when no stop fires — and fewer when one does. Boundaries are also
// the ones the 2026-10-05 cap study swept, so their results stay comparable.
export function censusStages(poolSize, stage = 25) {
  const out = [];
  for (let n = stage; n < poolSize; n += stage) out.push(n);
  out.push(poolSize); // always terminates at the full pool, even for poolSize 0
  return out;
}

export async function runCensus({
  api,
  peers,
  peerOrigin = {},
  peerTier = {},
  log = noop,
  subjectIsPerson = null, // true/false from the article's P31; null = unknown, don't filter
  subjectP31 = [], // the article's P31 class QIDs (drives the kind filter)
  subjectCountries = [], // the article's P17 country QIDs (drives the region-specific template guard)
}) {
  const evaluated = []; // {title, origin, infoboxes, sidebars}
  const skipped = [];

  log({ stage: 'census', label: 'Peer infobox census', done: 0, total: peers.length });
  const pageData = await fetchPageData(api, peers, log);

  // Fetch peer entity info (classes + countries) once, plus class-kind closure
  // for the article's own P31 classes. All person/kind/country filtering below
  // reads from this; an unknown QID leaves the peer untouched.
  const peerQids = [...pageData.values()]
    .map(({ page }) => page?.pageprops?.wikibase_item)
    .filter(Boolean);
  let peerInfo = null;
  let kindInfo = null;
  const needsInfo =
    peerQids.length &&
    (subjectIsPerson != null || subjectCountries.length || subjectP31.length);
  if (needsInfo) {
    const [info, subjectClassKinds] = await Promise.all([
      fetchPeerInfo(api, peerQids).catch((e) => {
        console.warn(`  [census] peer info lookup failed: ${e.message}`);
        return null;
      }),
      subjectP31.length
        ? fetchClassKinds(api, subjectP31).catch((e) => {
            console.warn(`  [census] subject kind lookup failed: ${e.message}`);
            return null;
          })
        : Promise.resolve(null),
    ]);
    peerInfo = info;
    if (info && subjectClassKinds) {
      try {
        const subjectKinds = new Set(
          Object.values(subjectClassKinds)
            .flat()
            .filter((k) => KIND_DENY_QIDS.includes(k))
        );
        const allClasses = [
          ...new Set(Object.values(info).flatMap((v) => v.classes ?? [])),
        ];
        const classKinds = allClasses.length ? await fetchClassKinds(api, allClasses) : {};
        kindInfo = { subjectKinds, classKinds };
      } catch (e) {
        console.warn(`  [census] kind lookup failed: ${e.message}`);
      }
    }
  }

  for (const [title, { templates: raw, page }] of pageData) {
    if (page.missing) { skipped.push({ title, why: 'missing' }); continue; }
    if (page.ns !== 0) { skipped.push({ title, why: 'ns' }); continue; }
    if (has(page, 'redirect')) {
      skipped.push({ title, why: 'redirect' });
      continue;
    }
    if (has(page.pageprops, 'disambiguation')) {
      skipped.push({ title, why: 'disambiguation' });
      continue;
    }
    const sd = page.pageprops?.['wikibase-shortdesc'] ?? '';
    if (SHORTDESC_EXCLUDE.test(sd)) {
      skipped.push({ title, why: 'shortdesc' });
      continue;
    }
    if (LIST_TITLE_EXCLUDE.test(title)) {
      skipped.push({ title, why: 'list' });
      continue;
    }
    const peer = (() => {
      const qid = page.pageprops?.wikibase_item;
      return qid && peerInfo ? peerInfo[qid] : null;
    })();
    if (peer && subjectIsPerson != null) {
      const human = (peer.classes ?? []).includes(HUMAN_QID);
      if (human !== subjectIsPerson) {
        skipped.push({ title, why: 'person-mismatch' });
        continue;
      }
    }
    if (peer && kindInfo) {
      const classes = peer.classes ?? [];
      // Only a peer whose EVERY P31 class is structural (award / list article)
      // is dropped: an award that is also an event, or a library classified as
      // both library and library building, is not a structural mismatch.
      const kindSets = classes.map((c) => kindInfo.classKinds[c] ?? []);
      if (classes.length && kindSets.every((ks) => ks.length > 0)) {
        const peerKinds = new Set(kindSets.flat().filter((k) => KIND_DENY_QIDS.includes(k)));
        if ([...peerKinds].some((k) => !kindInfo.subjectKinds.has(k))) {
          skipped.push({ title, why: 'kind-mismatch' });
          continue;
        }
      }
    }
    const all = raw.map((t) => t.replace(/^Template:/, ''));
    const infoboxes = all.filter((n) => INFOBOX(n));
    evaluated.push({
      title,
      qid: page.pageprops?.wikibase_item ?? null,
      countries: peer?.countries ?? [],
      origin: peerOrigin[title] ?? [],
      tier: peerTier[title] ?? Infinity,
      infoboxes,
      primary: primaryInfobox(infoboxes),
      sidebars: all.filter((n) => SIDEBAR(n)),
    });
  }

  // Normalize template redirects and compute transclusion-based specificity
  // (one batched call) so primaries and the distribution use canonical names
  // ({{Infobox prepared food}} -> {{Infobox food}}) and the specialization
  // wins over the generic (U.S. state over settlement).
  const { redirectMap, transcludes } = await fetchTemplateFacts(
    api,
    [...new Set(evaluated.flatMap((p) => p.infoboxes))]
  );
  if (Object.keys(redirectMap).length) {
    for (const p of evaluated) {
      p.infoboxes = [...new Set(p.infoboxes.map((n) => redirectMap[n] ?? n))];
    }
  }
  for (const p of evaluated) p.primary = primaryInfobox(p.infoboxes, transcludes);
  const stats = statsOf(evaluated);
  const total = stats.n;
  const withInfobox = stats.withInfobox;
  const coverage = stats.coverage;
  const distribution = stats.distribution;
  const dominantEntry = stats.dominant;
  const dominanceShare = stats.dominanceShare;
  const bare = evaluated.filter((p) => p.infoboxes.length === 0);

  // Sub-cluster split: same-P31 peers vs category-only peers (n>=3 to count).
  // Returns coverage + the dominant template WITHIN the group — the doc's
  // event-vs-concept case (26/27 boxed elections vs 0/7 bare institutions)
  // means within-genre dominance is the strongest recommendation signal.
  const split = (isSparql) => {
    const g = evaluated.filter((p) => p.origin.includes('sparql') === isSparql);
    if (g.length < 3) return null;
    const boxed = g.filter((p) => p.infoboxes.length > 0);
    const dist = {};
    for (const p of boxed) {
      if (p.primary) dist[p.primary] = (dist[p.primary] ?? 0) + 1;
    }
    const top = Object.entries(dist).sort((a, b) => b[1] - a[1])[0] ?? null;
    return {
      n: g.length,
      boxed: boxed.length,
      coverage: boxed.length / g.length,
      dominant: top ? { template: top[0], count: top[1] } : null,
      dominantShare: top ? top[1] / boxed.length : 0,
    };
  };

  return {
    total,
    withInfobox,
    coverage,
    distribution,
    dominant: dominantEntry, // statsOf already returns {template, count}
    dominanceShare,
    bare: bare.map((p) => p.title),
    sidebarOnly: bare.filter((p) => p.sidebars.length > 0).map((p) => p.title),
    subCluster: { byClass: split(true), byCategoryOnly: split(false) },
    skipped,
    evaluated,
  };
}
