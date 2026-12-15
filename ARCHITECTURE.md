# Architecture — infobox-recommender

Technical companion to [README.md](README.md): how the pipeline works, the
selection rules that decide a peer's primary infobox, the dual-runtime
design, and the web service. Read [engineering-notes.md](engineering-notes.md)
before touching `lib/api.js` (hard-won API gotchas), and see
[test/EVALUATION.md](test/EVALUATION.md) for what the engine gets wrong and
why.

---

## Pipeline (Stages A–C)

`lib/analyze.js` runs the whole thing for one title: resolve + REST summary +
`wbgetclaims` → discovery → census → decision, then (in validate mode) compare
against the existing choice.

### Stage A — peer discovery (`lib/peers.js`)

Three peer sources, each becoming a *tier group* ranked by size, tightest first
— plus one informational signal and one structural filter:

| Source | Notes |
|---|---|
| **P31 (instance-of) siblings** | Per-class cached WDQS samples; classes with >500 instances are dropped as too heterogeneous (a huge class like Q5 "human" would drown the census). |
| **Same-type pointers** | P39 position held, P179 part of the series, P361 part of, P155/P156 preceded/succeeded — queried **per value** (clean sets, cache well), capped at 60, appended after category peers. |
| **Categories** | Ranked by member count via `categoryinfo` — the smallest non-trivial category is the sharpest genre pointer. Intersection + maintenance categories excluded, hidden categories excluded via `clshow=!hidden`. **Temporal-cohort categories** (month-year slices like `June 2025 in the United States`, year-in-topic-history slices like `2025 in LGBTQ history`, year-sliced protest cohorts like `2025 protests`) are skipped when at least two non-temporal genre categories exist — a June 2025 category is full of US Supreme Court decisions because the Court's term ends in June. Narrow on purpose: decade/year genre categories (`1350s in law`) stay, as excluding them regressed historical cases. |
| **WikiProject banners** *(informational)* | Not a peer source — evidence about the project that standardizes the subject's infobox. |
| **Structural filters** *(not a source — a filter)* | `SHORTDESC_EXCLUDE` and `LIST_TITLE_EXCLUDE` drop set-index/"list of" pages — bare *by convention* — so they don't drag coverage down or create fake bare clusters. |

### Stage B — the census (`lib/census.js`)

- Peers' templates are fetched in **50-title batches** with `prop=templates`.
  `tllimit` is a per-request *total*, so naive large batches are silently
  lossy — the census uses `tltitle`/`tlcontinue` continuation rounds plus
  **suspect-only re-queue passes** to guarantee completeness.
- Template **redirects are normalized** (`{{Infobox prepared food}}` →
  `{{Infobox food}}`).
- **Template facts** (`fetchTemplateFacts`) return the redirect map and the
  direct transclusion graph — the seed for the still-future specificity
  ladder and wrapper merge.
- Each peer's **PRIMARY infobox** is selected (see below) — only primaries
  count in the distribution, so supporting boxes never win.
- **Existing-box check (before the census)**: `prop=templates` also reports
  templates used *by* a page's templates ({{External media}} is a {{Infobox}}
  wrapper), so the article's own infobox is confirmed against the page's
  wikitext — direct template calls only, plus infoboxes those direct calls
  transclude ({{Infobox oxygen}} → {{Infobox element}}). Transitive phantoms
  are dropped (`lib/census.js` `templateNamesInWikitext`).
- **Peer entity info + genre filters**: each peer's Wikidata P31 classes and
  P17 countries are fetched once (per-QID cache `peerinfo`, one WDQS wave per
  50 peers). Person-ness (P31 = Q5) must match the article's; structural
  kinds (award Q618779, Wikimedia list article Q13406463, via `wdt:P279*`
  ancestry cached per class) are dropped unless every P31 class of the peer is
  structural *and* the article is not of that kind; unknown data leaves the
  peer untouched. List/index peers are also dropped by title
  (`LIST_TITLE_EXCLUDE`).
- **Sub-cluster split**: same-class (P31) peers vs category-only peers, so
  "event vs concept" genre differences are visible.
- **Bare-peer clusters**: categories shared among bare peers reveal a
  possible "no infobox customary" sub-genre.

### Stage C — decision (`lib/decide.js`)

**Region-specific template guard**: `regionBlockedTemplates()` excludes from
the template advice any template whose users are all peers from countries
other than the article's (Wikidata P17 on both sides, ≥2 known-foreign users;
unknown-country peers don't count against a template). The coverage verdict is
untouched. A global cohort category (`Buildings and structures completed in
1850`) can leak US buildings into a Singapore obelisk's census; the guard
stops {{Infobox NRHP}} becoming the advice and falls back to the family /
plurality ({{Infobox building}}). Countries are *not* used to drop peers —
world-city and international genres legitimately mix countries.

**Template precondition guard**: `fetchTemplatePreconditions()` detects
templates tied to a Wikidata statement. A `(property, value)` pair held by
≥70% of the template's peer users and ≤20% of other boxed peers is treated as
a precondition — restricted to `P1435` (heritage designation), the generic
statement for official heritage listings (NRHP, UK listed buildings,
monuments historiques, …). {{Infobox NRHP}}'s users share
`P1435 = Q19558910` (NRHP listed place); a subject without that designation
(for example `Ruby Lee Mill Site`) can no longer be advised to use it, and the
advice falls through to the next candidate. P31/P17/external IDs are
deliberately not preconditions: they are subclass-flexible, routinely
incomplete, or content fields, and false-blocked {{Infobox settlement}},
{{Infobox street}} and {{Infobox organization}} in measurements. Cached per
template (`templatepre4`), so each template is characterised once.

Flat logic first:

- **recommend** when coverage ≥ 50% **and** a dominant template holds ≥ 50%
  of boxed peers (confidence `high` when coverage ≥ 75% and dominance ≥ 70%
  with ≥ 10 peers). A count-1 plurality never fires.
- **byClass override** — the same test applied to the P31 sub-cluster alone
  (needs n ≥ 5) catches the case where a broad peer pool dilutes a tight
  class consensus.
- **none-warranted** when the pool is meaningful (≥ 10 peers) and coverage
  ≤ 15% — or structural cases (thin pool + very low coverage).
- **weak-signal** in the ambiguous middle band (the designed honest answer).

#### Specificity ladder (`lib/families.js`) — the template axis's vocabulary

Exact template names split in ways that are not disagreements: peers using
{{Infobox officeholder}} while an editor chose {{Infobox person}} agree about the
*kind* of box, and the four legacy eval failures were all of that shape
(officeholder/person ×2, publisher/company, taxobox/fossil). The ladder groups
templates into families with a **member** (what editors in a genre actually use)
and a **base** (the general option):

- **Curation, not recall:** 17 families / ~130 templates, bounded by the
  peer-frequency table (`scripts/research/build-family-map.mjs` counts how often
  each template appears in peer pages — the top 100 cover ≈90% of instances) and by
  every `base` being verified to exist. The Wikipedia category tree is *not* a
  source: 94 of the top 120 templates sit in the catch-all `Category:Infobox
  templates`.
- **Advice policy (approved 2026-10-05): name the member, state the base** — e.g.
  *"the biographical family covers 78% of boxed peers — most used
  {{Infobox officeholder}}, general option {{Infobox person}}"*. When one template
  dominates outright the general option is still stated, so the reader can choose
  either.
- **Precedence:** exact dominance (≥ half of boxed peers) → family dominance
  (≥ half, pooled) → tightest coherent tier → whole-pool plurality. Families never
  change the verdict; they change which template is named and how the metric
  scores it.
- **The eval scores three outcomes** for the template axis: `exact`, `family`
  (same family, different member — a defensible specificity choice, not a miss),
  and `other`.

Measured 2026-10-05 (`test/results/family-ladder-study.json`): the template axis
went from **51/61 exact with 11 unrelated** to **51 exact + 8 same-family = 97%
related, 2 unrelated** — verdicts unchanged (whether axis 32/2/30, 94%), which is
the point: this buys vocabulary, not new claims. The 2 remaining are honest
disagreements (artwork vs building), plus one `none-warranted` case where no
template is offered at all.

The same work surfaced a **coverage bug**: `INFOBOX()` did not recognise box-style
templates (`Speciesbox`, `Subspeciesbox`, `Infraspeciesbox`, `Hybridbox`,
`Virusbox`), so a peer page using one counted as *bare* — inflating
"no infobox customary" for virus and subspecies articles. Fixed in
`lib/census.js`, cross-checked against the Lead Balancer userscript's own
`INFOBOX_LIKE` list.

Then a **tiered rescue** for abstentions: a tight circle (≥ 80% coverage,
≥ 70% dominance) confirmed by the wider pool can still recommend.
Every verdict ships its evidence + tier strata.

#### Two-axis decision (**default since 2026-10-05**; `TWO_AXIS=0` reverts)

The legacy rule above makes dominance (which template) able to **veto** coverage
(whether a genre uses infoboxes at all). Measured on the 88-case corpus
(2026-10-05): the 50–70% coverage band produced 14 recommendations while the
≥ 70% band produced 9 abstentions — one at 97%. A genre where 76% of peers are
boxed abstained; a 56% genre whose templates happened to agree was recommended.

The two-axis model splits the two questions the tool answers:

| axis | driven by | bands |
|---|---|---|
| **whether** | coverage alone | ≥ 70% recommend · ≤ 15% none customary · between = weak/mixed |
| **which** | dominance, as **advice only** | `dominant` (≥ 50% of boxed peers share a template) or `split` (a best candidate is still named) |

- `templateAdvice` (in the result and in `evidence`) carries the second axis:
  `{status, template, share, count, boxed, candidates, basis, tier}`, where
  `basis` is `whole-pool` or `tightest-tier`. When a pool is split, the tightest
  neighbourhood that *does* agree is preferred, and if it disagrees with the
  whole-pool plurality the reason says both (measured: the preference is neutral
  for label-exactness, 8 vs 9 of 18 cases, and the differences are usually
  specificity — artist vs person, UK place vs settlement).
- The tier machinery is no longer a *verdict* rescue in this mode (the coverage
  rule subsumes it: all four cases the rescue produced sit at ≥ 83% coverage); it
  feeds the template advice instead.
- `verdict`/`template`/`confidence` keep their meaning, so the Lead Balancer
  contract is untouched (the addition is additive).

Measured (`npm run eval`, 2026-10-05; detail in `test/results/two-axis-study.json`):

| model | combined | whether axis | template axis |
|---|---|---|---|
| legacy (default) | 57 / 6 / 25 — 90% | 41 / 2 / 22 — 95% | 53/60 exact — 88% |
| `TWO_AXIS=1` | 50 / 7 / 31 — 88% | **33 / 2 / 30 — 94%** | 51/62 exact — 82% |

The combined number is not comparable across models: it grades a
*recommendation* on its **template**, so the new model is penalised by
construction for the 14 cases it moves from "recommended" to "weak/mixed + here
is the dominant template". The axes are the comparable metrics, and the two
`whether` failures are the same two low-coverage cases the legacy model fails
(Noronha 12%, Piscichnus 7% — editors who chose a box in a bare genre).

The two-axis model became the **default on 2026-10-05**: it trades decisiveness
for honesty about the second axis, and it makes the four template-*family*
confusions show up as advice quality rather than as wrong verdicts.
`TWO_AXIS=0` restores the legacy single verdict if a consumer needs it (the
Legacy row above is what it returns). Downstream impact is documented in
`HANDOFF.md` §7 — additive fields only, but a change in *which* verdicts are
emitted, so the Lead Balancer userscript sees more (and different) suggestions.

---

## Primary-infobox selection rules

Choosing the *one* box a peer "has" is where the subtle bugs live
(see `test/EVALUATION.md` §5.7 and the 2026-08-28 subsidiary-box fix).
`primaryInfobox(boxes)` in `lib/census.js`, in order:

1. **Supporting/legacy/meta boxes are excluded outright** — `{{Infobox}}`
   (generic meta), `{{Infobox3cols}}`, medal-record wrappers
   (`Infobox medal templates`), embedded child boxes
   (`Infobox region symbols`, `Infobox UNESCO World Heritage Site`,
   `Infobox designation list`), plus suffix rules: names ending in
   `(meta)` or ` isotopes` (per-element isotope tables).
2. **Generic place boxes are penalized** — `Infobox settlement`,
   `Infobox subdivision` lose to any more specific candidate (a US state
   article stacks both state and settlement boxes).
3. **Subsidiary section boxes are penalized *relative to other candidates*** —
   two rules: a candidate that **extends another candidate's name**
   (`Infobox university` ⊂ `Infobox university rankings`), and a candidate
   whose **final word is a section noun**
   (`rankings?|records?|statistics|honou?rs|championships?|results?|performances?`)
   — which catches the non-prefix variants (`Infobox US university ranking`,
   `Infobox UK university rankings`, `Infobox medal record` under
   `Infobox sportsperson`, `Infobox tennis career statistics`).
   The penalty applies **only when another infobox is present on the page**,
   so a standalone `Infobox award` or rankings box is untouched.
4. **Most specific (longest name) wins** among what remains — that heuristic
   is right for real subject boxes (`Infobox astronaut` ⊂ `Infobox person`,
   `Infobox officeholder` ⊂ `Infobox person`), which is why steps 1–3 exist
   to keep *non-subject* boxes out of the race.

Guarded by unit tests: `npm test` (`test/census.test.mjs`).

---

## Dual-runtime design

The `lib/` modules are pure logic plus a thin `fetch` layer, so the same
files back three runtimes:

| Runtime | Notes |
|---|---|
| Node CLI (`cli.js`) | Full pacing + disk cache |
| Web service (`server.mjs`) | Same pipeline, SSE progress |
| **Future userscript** | `createApi({ cacheDir: null, paceMs: 0 })` — enwiki calls are same-origin, Wikidata needs `origin=*` CORS (anonymous read-only, supported) |

## Module map

| Path | Role |
|---|---|
| `lib/api.js` | Action API + WDQS client: descriptive UA, ≥1s request pacing, retry/backoff honoring `Retry-After`, cache-first SHA1-URL-keyed disk cache (`cache/`). Uses global `fetch` (Node ≥18 / browser). |
| `lib/peers.js` | Stage A (above) |
| `lib/census.js` | Stage B (above) + primary selection |
| `lib/decide.js` | Stage C (above) + evidence builder |
| `lib/analyze.js` | Whole pipeline for one title; validate comparison |
| `lib/usage.js` | Privacy-preserving usage log (allowlist fields, host-only referrers, 90-day raw retention, counts-only aggregates) |
| `lib/stats-page.js` | Server-rendered `/stats` page (all values escaped) |
| `lib/rate-limit.js` | Per-client sliding-window limiter (sustained + burst), proxy-aware client IP, bucket pruning |
| `cli.js` | CLI harness (exploration, batch runs) |
| `server.mjs` | Zero-dependency web service |
| `public/` | Report renderer (`app.js`), styles, page shell |

## Web service

- `/?title=X` — HTML report (shareable URL)
- `/analyze/stream?title=X` — SSE: stage events (resolve → peers →
  census i/n → clusters → decide), plus `digest` and `wikidata` events
- `/analyze?title=X&output=json` — full analysis JSON, CORS-enabled
- `/random` — 302 to `/` with a random article from the infobox-request
  backlog (the `{{Infobox requested}}` tag sits on talk pages, so the picker
  strips `Talk:` and rejects non-article talk pages; the member list is cached
  with a daily cache-buster, and the last 25 picks are not repeated)
- `/stats[?output=json]` — aggregate usage stats (HTML / JSON)
- `validate=1` — validate mode (also on the JSON API)

While the census runs, an **article digest** renders immediately (title,
short description, lead extract, thumbnail, infobox status, Wikidata line)
so there is something to read during the wait.

**Guards** (`lib/rate-limit.js`):

- **2 concurrent analyses max** — excess requests queue; throughput is bounded
  by the shared upstream pacer (≥1s between Wikimedia request starts) anyway.
- **Per-client limits, deliberately generous**: **150 analyses / 15 min**
  sustained plus **40 / min** burst (env-tunable: `RATE_MAX`, `RATE_WINDOW_MS`,
  `BURST_MAX`, `BURST_WINDOW_MS`). A Lead Balancer reviewer walking a topic
  cluster is normal use, not abuse — the old 30-per-5-minutes cap could 429 a
  real session. Over the line → **429** with `Retry-After`.
- **Cross-IP flood guard**: when the queue is already ≥ `MAX_QUEUE` (40) deep,
  answer **503** with `Retry-After` instead of growing unbounded.
- **Client identity** from the proxy's `X-Forwarded-For` *last hop* (the value
  our own ingress appends — spoof-resistant) or `X-Real-IP`, falling back to
  the socket address. **Verified live 2026-10-03:** Toolforge's ingress sends
  `X-Forwarded-For` (no `X-Real-IP`), so per-client buckets are real. Before
  this change the app bucketed on `socket.remoteAddress` — the *proxy* — which
  made the old 30-per-5-minutes cap effectively **global**: one busy client
  could throttle everybody, and everyone shared one allowance.
- `/stats` reports whether those proxy headers were seen (`clientIdentification`;
  booleans only) so this stays verifiable.
- Limiter buckets for idle clients are swept every 5 minutes.
- Plus title sanitization and path-traversal protection.

Covered by `test/rate-limit.test.mjs`: a realistic 50-analysis session is
asserted to pass, while a tight loop, a sustained flood, per-client isolation,
and bucket pruning are all tested.

## Usage logging & `/stats`

`lib/usage.js` records one line per analysis (and one per page load) into
monthly JSONL files under `usage/` (gitignored, sibling of `cache/`), and
serves aggregates at `/stats`.

The privacy design is deliberate and tested (`test/usage.test.mjs`):

| Decision | Why |
|---|---|
| **No IPs, no User-Agents, no cookies, no session ids** — ever read or stored | Toolforge's own web logs hold IPs (access-restricted); we don't duplicate them |
| Records built from an **explicit field allowlist** | an unexpected header cannot leak into the log |
| Referrers reduced to **host only** | paths/queries can carry watchlists, search terms, tokens |
| Raw per-analysis records **pruned at 90 days** (startup + daily) | user-identifiable in the weak sense that they name an article |
| Aggregates are **counts only, month granularity**, kept indefinitely | not identifiable, so the totals survive pruning |
| Public `/stats` shows **counts, never titles**; no day-level breakdown | day-level activity can reveal an individual's working pattern |
| Per-title detail stays server-side for the maintainer | supports adoption analysis without publishing it |

Maintainer-side report (per-day counts, per-article detail, and adoption
tracking — whether "recommend" verdicts were later acted on):

```sh
node scripts/usage-report.mjs --days 30 [--titles] [--adoption]
```

## Performance & caching

Cold analyses are **bounded by request count, not by CPU**: every request to a
Wikimedia service is spaced by a gate, so wall time ≈ (waves of requests) +
exposed latency. Measuring is therefore about counting requests — use
`node scripts/bench-analysis.mjs "<title>" [--full] [--cached]`, which wraps
`fetch` and prints a per-request timeline.

**The pacing policy (explicit since 2026-10-04):** one *wave* per host per
second, ≤ `maxPerWave` (4) requests per wave, ≤ 4 in flight per host. Gates are
**per host**, so enwiki, Wikidata and WDQS cannot block each other. Before this
the gate was a single global timestamp that let a batch of parallel calls all
fire at once (measured: 7 simultaneous Wikidata calls), and one slow WDQS query
(4.2s) stalled the next enwiki wave.

**Measured cold runs** (2026-10-04, `cache/` bypassed):

| Case | Before | After | Requests |
|---|---|---|---|
| Canut revolts (112 peers) | 20.4s | **6.6s** | 30 → 26 |
| Abraham Lincoln (147 peers, full census) | 26.8s | **13.7s** | 53 → 50 |
| Zuiderzee Works (17 peers) | ~4.0s | 5.5s | 16 |

What produced the gains:

1. **Parallel census batches** — `fetchPageData` looped batches sequentially
   (one pacing slot each) and drained each batch's 500-row continuation rounds
   in series. Batches now run concurrently, and a smaller first-pass batch
   (25 titles) shortens those chains: on template-heavy peers the chain, not the
   wave rate, was the bottleneck.
2. **One Wikidata request instead of seven** — `wbgetentities&props=claims`
   returns every property, so the seven per-property `wbgetclaims` calls (which
   the API requires to be one property at a time) collapsed into one.
3. **One WDQS query per pointer property instead of one per value** — a
   politician with six P39 values used to fan out to six queries (up to 19
   across P39/P179/P361). Each value keeps its **own** `LIMIT 60` inside a UNION
   of subqueries: a single shared `LIMIT` starves later values (measured: George
   Washington lost 19 officeholder peers and flipped to weak-signal).
4. **Per-page cache** (`cache/templates/<sha1(title)>.json`) beside the
   URL cache. Batched responses are cached under a key containing the batch
   composition, so changing a batch size used to invalidate *everything* — one
   such change turned a warm eval into a ~2,600-request crawl and tripped the
   API's 429. Per-page entries make batch shapes free to change and let peer
   sets be reused across articles. `scripts/migrate-census-cache.mjs` harvests
   per-page data out of an existing URL cache.

Repeat analyses remain instant (URL cache); the per-page cache extends that to
*overlapping* analyses — an article whose peers were already censused skips
those fetches entirely.

### `EARLY_STOP` — census less when more cannot help (opt-in)

Off by default. `EARLY_STOP=1` censuses a *prefix* of the peer pool and stops as
soon as the verdict is already decisive, on the reasoning that the tail of a big
pool carries almost no verdict information (measured 2026-10-05: **0 of 88**
verdicts change between a 150-peer pool and the uncapped pool).

- **The rule** is `isDecisiveStop()` in `lib/decide.js` — a strong recommend
  (coverage ≥ 0.8 **and** dominance ≥ 0.7) or a strong negative (coverage
  ≤ 0.15), always with `n ≥ 20`. The ambiguous middle never stops: that is
  where extra peers carry information.
- **The stages** are `censusStages()` in `lib/census.js` — 25, 50, 75, … up to
  the pool. Multiples of the 25-title first-pass batch on purpose: with the
  per-page cache each page is fetched once either way, so a staged run costs the
  *same* number of requests as a single pass when no stop fires, and fewer when
  one does. A stop adds no requests; it avoids them.
- **`EARLY_STOP_MIN`** (default **100**) is the smallest pool that may be stopped
  early, and it is the important knob. A small pool is not a small version of the
  full pool — it is the *most specific* slice of it, and specificity is not
  typicality. The 2026-10-05 cap study measured the cost of ignoring that: a
  25-peer pool recommends {{Infobox badminton player}} / {{Infobox UK place}}
  where the genre's editors chose person / settlement. So the floor defaults to
  the measured accuracy plateau rather than to the smallest decisive sample.
- **Transparency:** the result carries `evidence.peerPool`,
  `evidence.censusPeers` and `evidence.stoppedEarly`, and `test/eval.mjs`
  records all three, so a run with early stopping is comparable to one without
  instead of being silently cheaper.

Measured on the 88-case corpus (`npm run eval`, 2026-10-05) — the full detail is
in `test/results/early-stop-study.json`:

| Setting | pass / fail / abstain | Accuracy | Peers censused | Stops |
|---|---|---|---|---|
| unset (baseline) | 57 / 6 / 25 | 90% | 8,352 | 0 |
| `EARLY_STOP=1` (floor 100) | 57 / 6 / 25 | **90%** | 7,855 (−6%) | 12 |
| `EARLY_STOP=1 EARLY_STOP_MIN=25` | 56 / 9 / 23 | 86% | 5,240 (−37%) | 35 |

So the default floor is free (identical verdicts, case for case) and the
aggressive setting is not: it saves 37% of the census by locking in small-pool
verdicts, and the cases it breaks are exactly the over-specific ones the cap
study predicted. Because the saving is concentrated in the longest analyses, it
is worth more in latency than that 6% suggests.

## Known limitations

- **Noisy categories** need stronger sub-clustering; the P31-class split plus
  bare-peer shared-category clusters are the first cut. The person and
  award/list filters remove the clearest genre mismatches; buildings and events
  are deliberately NOT denied (Wikidata puts cafés/bakeries/libraries under
  `building` and sports seasons under `event`, so a naive denylist produces
  false positives) — a positive entity-type compatibility model is future work.
- **Empty or absent Wikidata item** (`wikidata.statements === 0`, or no
  `wikibase_item` page property): peer discovery falls back to categories only
  (no P31 siblings, no same-type pointers) and the person/genre,
  region-specific and template-precondition guards are disabled, because they
  all depend on the subject's P31/P17/claims. The digest shows a prominent
  `⚠ Empty Wikidata item` warning and the CLI prints it too
  (`wikidata.statements` is part of the JSON API). Categories, WikiProject
  banners and the REST digest remain usable salvage signals; a fallback
  person/country inference from those markers is future work.
- **Global cohort categories** (`Buildings and structures completed in 1850`)
  still enter the pool; the region-specific template guard neutralises the
  worst symptom (a foreign-only template being recommended) but the mixed
  peers still dilute coverage.
- **Huge P31 classes** (Q5 human, "noble title") are skipped — those articles
  fall back to the category signal alone.
- **Template specificity ladder** not implemented: the engine picks the mode
  template rather than walking the taxonomy (publisher ⊂ company,
  officeholder ⊂ person). Bare `{{Infobox}}` never wins, but near-miss
  disagreements remain (`test/EVALUATION.md` §4.2).
- **Stage D** (Wikidata fill-rate draft preview) not implemented.
- **Sidebars** are detected and reported but don't yet veto a recommendation.

## Project history

Seven campaigns took the pipeline from 11% → 90% decisive accuracy: census
correctness (`tllimit`/continuation/self-heal), decision hardening, signal
upgrades (`categoryinfo` selection, shortdesc filter), the maintenance-category
filter, primary-infobox selection, tiered neighborhoods, Wikidata same-type
pointers + the canonical corpus, and (2026-08-28) subsidiary section-box
detection + the unit suite.

Per-case deltas, every bug, and the failure analysis live in
[`test/EVALUATION.md`](test/EVALUATION.md) and
[`test/results/`](test/results/) (the reproducibility record). The research
lineage is [`infobox-recommendation.md`](infobox-recommendation.md) (spec) and
[`signals.md`](signals.md) (signal hypotheses).
