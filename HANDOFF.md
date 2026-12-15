# HANDOFF — infobox-recommender

**Last updated:** 2026-10-05 · **For:** whoever continues this project (probably
Andrew, after a break).

**How to use this doc:** §1–2 to know where things stand and run it; §4 for how the
engine decides today; §5–6 to deploy or debug the live service; §7 (and §7b) before
changing anything the Lead Balancer script consumes or the peer samples it displays;
§8–9 for the lessons and what is open. Deeper material lives in the other docs — this
one tells you which.

---

## 1. Status at a glance

A peer-census infobox recommender for English Wikipedia: for an article with no
infobox, discover its peers (Wikidata classes + same-type pointers, categories,
WikiProject banners), census what infoboxes they carry, and recommend a template
— or honestly abstain.

| | |
|---|---|
| **Evaluation** | Scored on two axes (`test/results/latest.json`): **whether an infobox is customary — 34 correct · 2 wrong · 28 abstentions (94% of decisive)**; **which template — 51 exact + 8 same-family = 97% related, 2 unrelated**. Scored the legacy single-verdict way the same corpus reads 50 pass · 8 fail · 29 abstain · 1 unlabelled (`TWO_AXIS=0`: 57 · 5 · 25). Corpus: 88 cases (57 backlog-derived stale-tag labels + 31 manual/canonical), **frozen 2026-08-28, labels audited 2026-10-05**; health in `scripts/research/check-fixture-drift.mjs` → `test/results/fixture-drift.json` (87 labels stable, 85/88 backlog tags since cleared — a frozen sample, not the live backlog) |
| **Unit tests** | 92 (`npm test`): primary-infobox selection, template families (ladder), two-axis decision, peer-sample ordering, EARLY_STOP, direct-wikitext infobox detection, person/kind peer filters, temporal-category filtering, region-specific template guard, template precondition guard, fixture labels, usage-log privacy/retention, rate limiting, random-article picker |
| **Cold / warm speed** | ~10–25s cold for a heavy article (≈150 peers), instant warm — measured with `scripts/bench-analysis.mjs` |
| **Live** | <https://infobox-recommender.toolforge.org> · usage stats at [`/stats`](https://infobox-recommender.toolforge.org/stats) |
| **Repo** | <https://github.com/fuzheado/infobox-recommender> — **public** since 2026-08-28, MIT; homepage set to the tool, topics `wikipedia/wikidata/infobox/mediawiki/toolforge` |
| **External consumer** | **Lead Balancer** (`User:Sadads/LeadBalancer-core.js`) calls `/analyze?output=json` for infobox-less articles — see §7. It is the main traffic source; mind the contract |
| **Observed use** | 70 analyses in the pre-logging era (2026-08-27 → 10-02), 2 infobox additions by named editors, 1 census artifact found — `usage-history.md`. Counts since 2026-10-03 come from the usage log: see the live `/stats` |
| **Decision model** | Two-axis by default since 2026-10-05 (`TWO_AXIS=0` reverts): coverage decides *whether* an infobox is customary, dominance only advises *which* template, and the template-family ladder states the member plus its general option. See §4 and `ARCHITECTURE.md` |
| **Engine trajectory** | 11% → 83% → 71% → 73% → 75% → 84% → 85% → 84% → 85% → 86% → **90%** over seven campaigns, on the legacy combined metric (`test/EVALUATION.md`); the two axis numbers above are the current scorecard |

## 2. Quick start (local)

```sh
node cli.js "1346 imperial election"       # full pipeline, human summary
node cli.js "Abraham Lincoln" --validate   # check an existing infobox choice
node cli.js "X" "Y" --json                 # machine-readable
npm run serve                              # web UI on http://localhost:3000
npm test                                   # 92 unit tests
node scripts/bench-analysis.mjs "X" --full # request-level timing audit (cold)
npm run eval                               # full evaluation (warm cache: <1s)
npm run golden                             # golden regression cases (reported issues pinned)
npm run fixtures                           # rebuild test/fixtures.json from the live backlog
node scripts/usage-report.mjs --days 30    # maintainer usage report (needs a usage/ dir)
node scripts/research/check-fixture-drift.mjs  # has the labelled corpus drifted? (cheap, cached)
```

Etiquette is baked into `lib/api.js`: descriptive UA, per-host request waves
(≥1s apart, ≤4 in flight per service), retry/backoff, cache-first disk cache
(`cache/`, gitignored). A heavy cold analysis runs ~10–25s; repeats and
overlapping analyses are instant. `cache/` and `usage/` are gitignored — never commit them.

## 3. Where things live

**Pipeline** (pure logic + a thin `fetch` layer; same files run in Node, the web
service, and a future userscript):

| Path | Role |
|---|---|
| `lib/api.js` | Action API + WDQS client — etiquette, pacing, retries, disk cache |
| `lib/peers.js` | Stage A: P31 siblings, same-type pointers (P39/P179/P361/P155/P156), member-count category selection, banners; tier groups |
| `lib/census.js` | Stage B: batched template census (continuation + re-queue), redirect normalization, transclusion facts, **primary-infobox selection**, sub-cluster split |
| `lib/decide.js` | Stage C: two-axis decision (coverage = whether, dominance = which) + legacy path, template advice, evidence builder |
| `lib/families.js` | The specificity ladder: template → family (member/base), hand-curated from the peer-frequency table |
| `lib/analyze.js` | Whole pipeline for one title; validate comparison |
| `lib/usage.js` · `lib/stats-page.js` · `lib/rate-limit.js` · `lib/random-pick.js` | Usage log, `/stats` renderer, per-client limiter, random-article picker |
| `cli.js` · `server.mjs` · `public/` | CLI harness, zero-dep web service, report UI |
| `images/` | README screenshots |

**Tests & evaluation:** `test/eval.mjs` (harness → `test/results/<date>.*`),
`test/census.test.mjs`, `test/usage.test.mjs`, `test/rate-limit.test.mjs`,
`test/random-pick.test.mjs`, `test/families.test.mjs`, `test/two-axis.test.mjs`,
`test/peer-order.test.mjs`, `test/early-stop.test.mjs`, `test/fixture-labels.test.mjs`,
`test/fixtures.json` (corpus), `scripts/manual-cases.json` + `scripts/fetch-queue.mjs`
(how the corpus is built), `test/EVALUATION.md` (writeup).

**Research & tooling:** `scripts/research/` — `extract-cache-inventory.py`,
`adoption-analysis.mjs`, `phantom-box-check.mjs`, `build-usage-history.mjs`
(usage/adoption), `peer-cap-study.mjs` (the 150-peer cap), `check-fixture-drift.mjs`
(corpus health), `build-family-map.mjs` (a proposal for the template families),
plus the cross-edition pipeline (steps 1–4) behind
`infobox-naming.md` / `wikiprojects-and-i18n.md`. Also
`scripts/bench-analysis.mjs` (request-level timing audit — the tool behind the
2026-10-04 speedups) and `scripts/migrate-census-cache.mjs` (harvests per-page
template data into `cache/templates/`).

**Docs — read the one that matches your question:**

| Question | Doc |
|---|---|
| What does this tool do, for a newcomer? | [`README.md`](README.md) |
| How does the pipeline work, and why these rules? | [`ARCHITECTURE.md`](ARCHITECTURE.md) |
| Is this tool actually needed? What do editors do today? | [`status-quo.md`](status-quo.md) |
| What did real usage look like, and did anyone act on it? | [`usage-history.md`](usage-history.md) (+ `.json`) |
| Where do I tell people this exists? | [`outreach.md`](outreach.md) |
| What should I build next? | [`ROADMAP.md`](ROADMAP.md) |
| What does the engine get wrong? | [`test/EVALUATION.md`](test/EVALUATION.md) |
| What data is logged, and for how long? | [`PRIVACY.md`](PRIVACY.md) |
| API traps that already cost us time | [`engineering-notes.md`](engineering-notes.md) |
| Original research spec / hypotheses | [`infobox-recommendation.md`](infobox-recommendation.md), [`signals.md`](signals.md) |
| Other-language editions (porting math) | [`wikiprojects-and-i18n.md`](wikiprojects-and-i18n.md), [`infobox-naming.md`](infobox-naming.md) |

## 4. The recommender in 10 minutes

1. **Resolve** the article (redirects, QID, own templates, REST summary for the
   digest). Already has an infobox → "already-has-infobox", or `validate` to
   compare its choice against peer practice.
2. **Discover peers** — three peer sources, each a *tier group* ranked tightest
   first: P31 siblings (classes >500 instances dropped as too heterogeneous);
   same-type pointers (per-VALUE `P39`/`P179`/`P361` sets plus `P155`/`P156`
   chains, capped at 60); categories ranked by member count (`categoryinfo`,
   smallest non-trivial = sharpest genre pointer, intersections/maintenance
   excluded). WikiProject banners are fetched as *informational* evidence, not
   peers, and `SHORTDESC_EXCLUDE` drops list/set-index pages from the pool.
3. **Census** peers' templates in batches with `tltitle`/`tlcontinue`
   continuation rounds plus suspect-only re-queue passes; redirects normalized;
   one **PRIMARY** infobox per peer (supporting/child/meta boxes excluded;
   generic-place penalty; subsidiary section boxes — university rankings, medal
   records, career statistics — lose to the subject box).
4. **Decide — two questions, separately** (the default since 2026-10-05):

   - **whether**: coverage ≥70% → recommend an infobox; ≤15% (≥10 peers), a thin
     and bare pool, or a coherent bare sub-cluster → no infobox customary; between
     → weak/mixed. The verdict vocabulary is unchanged
     (`recommend`/`weak-signal`/`none-warranted`), so consumers are unaffected.
   - **which**: the template advice — a template holding ≥half of the boxed peers,
     else the most-used member of the dominant *family* plus that family's general
     option (`lib/families.js`), else the tightest coherent tier, else the
     whole-pool plurality. Advice only: it never changes the verdict.
   - **escape hatch**: `TWO_AXIS=0` restores the legacy single rule (coverage ≥50%
     **and** dominance ≥50% of boxed peers, plus a tiered rescue), which let
     dominance veto coverage.

   Every verdict ships its evidence, tier strata, and the ordered, annotated peer
   samples (§7b).

## 5. Deployment (Toolforge)

- Runtime **`node20`** (newest node type on this instance); the platform runs
  **`npm start`** in `~/www/js/`, which is why `package.json` declares
  `"start": "node server.mjs"` (see the pitfall below).
- **`~/www/js/`** is the app directory (`/data/project/infobox-recommender/www/js`);
  a mirror of the repo also sits one level up. The process cwd is `www/js`, so
  its **`cache/`** (API responses) and **`usage/`** (usage log) live there.
  The platform's own `logs/` dir is for jobs/cron, not web access.
- Port comes from `PORT` (8000 in the pod). Static assets are read from disk per
  request, so `public/` changes take effect without a restart; **`server.mjs` and
  `lib/` changes need the restart**.
- Env knobs (all optional):
  * limits + log: `RATE_MAX`, `RATE_WINDOW_MS`, `BURST_MAX`, `BURST_WINDOW_MS`,
    `MAX_QUEUE`, `USAGE_DIR`.
  * `TWO_AXIS` — **default on since 2026-10-05**; `TWO_AXIS=0` reverts to the legacy
    single verdict. Measured trade:
    `ARCHITECTURE.md#two-axis-decision-default-since-2026-10-05-two_axis0-reverts`.
  * `EARLY_STOP=1` (off by default) stops censusing once the evidence is decisive;
    `EARLY_STOP_MIN` is the floor — **keep it at 100** if you enable it. Measured
    trade: `ARCHITECTURE.md#early_stop--census-less-when-more-cannot-help-opt-in`.

**Redeploy** (package → scp → extract into both copies → chown → restart):

```sh
# Local: uniquely named, private temp files — never fixed /tmp names (the bastion
# is multi-user; rule: ~/.pi/agent/AGENTS.md §"Shell arguments")
d=${TMPDIR:-/tmp}
pkg=$(mktemp "$d/ibr-XXXXXX")
tar czf "$pkg" --exclude=cache --exclude=usage --exclude=.git -C . .
deploy=$(mktemp "$d/ibr-deploy-XXXXXX")
cat > "$deploy" <<'EOF'
#!/bin/bash
set -eu
pkg="$1"
cd /data/project/infobox-recommender && tar xzf "$pkg"
cd www/js && tar xzf "$pkg"
chown -R tools.infobox-recommender: .
rm -f "$pkg"          # the payload temp is ours to clean up
webservice --backend=kubernetes node20 restart
EOF

# Remote: script over stdin (no remote script file); the payload temp is created
# BY the tool user, so it is unique and readable only by them — a 0600 file owned
# by alih would NOT be readable under sudo -niu
H=alih@dev.toolforge.org
r_pkg=$(ssh $H "sudo -niu tools.infobox-recommender mktemp /tmp/ibr-XXXXXX")
ssh $H "sudo -niu tools.infobox-recommender bash -c 'cat > $r_pkg'" < "$pkg"
ssh $H "sudo -niu tools.infobox-recommender bash -s $r_pkg" < "$deploy"
rm -f "$pkg" "$deploy"
```

**Caveat:** this is a `tar` **overwrite** — it updates and adds files but never
*deletes* ones removed from the repo, so a deleted module would linger in
`~/www/js` (the same class of bug as the stale `server.js` in §8). Nothing has been
removed yet; when that changes, delete the affected paths first, or switch to
`rsync --delete` for `lib/`, `public/` and `server.mjs`.

**Verify a deploy** (all three, every time):

```sh
# 1) the entry point is the current file, not a stale one
ssh alih@dev.toolforge.org "sudo -niu tools.infobox-recommender bash -lc \
  'webservice --backend=kubernetes node20 logs -l 5'"     # expect: > node server.mjs

# 2) endpoints answer
curl -s -o /dev/null -w '%{http_code}\n' https://infobox-recommender.toolforge.org/
curl -s "https://infobox-recommender.toolforge.org/analyze?title=Abraham+Lincoln&output=json" | head -c 200
curl -s -o /dev/null -w '%{http_code}\n' https://infobox-recommender.toolforge.org/stats

# 3) the deployed files ARE the commit you think they are (hashes, not vibes).
#    macOS prints md5, the pod prints md5sum — the hex strings must match, and a
#    static asset must also match what the service serves.
F="server.mjs lib/families.js lib/decide.js lib/census.js lib/analyze.js public/app.js"
for f in $F; do printf '%s  %s\n' "$(md5 -q $f)" "$f"; done
ssh alih@dev.toolforge.org "sudo -niu tools.infobox-recommender bash -lc \
  'cd /data/project/infobox-recommender/www/js && md5sum $F'"
curl -s https://infobox-recommender.toolforge.org/app.js | md5 -q   # == local public/app.js
```

## 6. Debugging the deployment

| Symptom | First move |
|---|---|
| A **new route 404s** but other changes are live | The entry point, not your route. `webservice … logs -l 5` — if it shows `> node server.js`, see the pitfall below |
| Everything 502/503 | `webservice … status`; `kubectl --kubeconfig /data/project/infobox-recommender/.kube/config get pods` |
| A client gets 429 | Expected under load — the body names the limits and `Retry-After` says how long |
| 503 "busy" | Queue guard (≥`MAX_QUEUE` waiting). The upstream pacer (~1 req/s shared) is the real throughput ceiling |
| Analyses look slow | Cold vs cached: check `ls www/js/cache \| wc -l`; repeats are instant |
| "Why did usage change?" | `node scripts/usage-report.mjs --days 30 --titles` on the server (per-article detail stays server-side by design) |

Inspecting inside the pod (one command per exec — nested quoting breaks easily):

```sh
K=/data/project/infobox-recommender/.kube/config
ssh alih@dev.toolforge.org "sudo -niu tools.infobox-recommender bash -lc 'kubectl --kubeconfig $K get pods'"
ssh alih@dev.toolforge.org "sudo -niu tools.infobox-recommender bash -lc 'kubectl --kubeconfig $K exec <pod> -- pwd'"
```

## 7. Consumers of the JSON API (what breaks if you change things)

**Lead Balancer** — `User:Sadads/LeadBalancer-core.js` (engine of
`User:Sadads/Lead_Balancer`, installed by editors via `common.js`) shows an
infobox tab *only for articles that have no infobox*, calling
`GET /analyze?title=…&output=json` with a 20 s timeout, a 7-day client cache, and
retries that honour `Retry-After`.

Its parser (`normalizeAdvice`) reads **named keys only** — there is no nested or
synonym walk (an earlier version of this doc claimed "walks up to four levels
looking for synonym key names": verified false against the code 2026-10-05). What
it does means the practical contract is narrow and checkable:

| it reads | consequence for changes |
|---|---|
| `VERDICTS = [recommend, weak-signal, none-warranted, already-has-infobox, excluded]` via `VERDICTS.includes(json.verdict)` | an unknown verdict string collapses to `""` (no advice shown) — **never invent a verdict value** |
| `RECOMMEND = {recommend: true, 'none-warranted': false}` | every other verdict, including `weak-signal`, maps to `null` = "no call either way", so moving a case *to* weak-signal degrades to neutral rather than wrong |
| `json.template`, used **only when `verdict === 'recommend'`** | a recommendation with a weak/plurality template is surfaced as a suggested template — **this is happening now**: the two-axis default can recommend an infobox when no single template dominates, so their tab offers a *best candidate* where it previously showed nothing. The note for their talk page is drafted and the patch below lets them label it |
| `json.confidence`, accepted only if `low`/`medium`/`high` | keep the vocabulary |
| `json.reason`, shown verbatim as the tab's summary, **clipped at 400 chars** | keep it self-contained: no pointers to this tool's own UI, and comfortably under the clip |
| evidence keys `total`, `withInfobox`, `distribution`, `boxedPeers`, `bare`, `bareCluster` | additive fields are ignored, so `dominanceShare`/`templateAdvice` are safe to add |

So: **additive JSON changes are safe; a change in which verdicts are emitted is
not a schema break but is a behaviour change in their UI** — announce it. If a
breaking change is ever needed, note it in the repo *and* on the script's talk
page first.

**Optional enhancement for their tab (dominant vs best candidate).** Since the
two-axis default can return `recommend` with a template that is only a *best
candidate*, the script currently presents every such suggestion as
"Suggested: {{X}}". Nothing breaks; the suggestion is just less qualified than
the tool's own report. The patch is two small edits in their source
(`api/infobox.js`), both optional — the field is additive, so ignoring it stays
safe:

```js
// 1) in normalizeAdvice(): carry the nuance
if (verdict === "recommend" && tplName(json.template)) {
  const adv = json.templateAdvice && typeof json.templateAdvice === "object" ? json.templateAdvice : null;
  const split = !!adv && adv.status === "split";
  const share = split && Number.isFinite(+adv.share) ? Math.round(adv.share * 100) : null;
  out.templates = [{ name: tplName(json.template), bestCandidate: split, share }];
}

// 2) at the render site, replace the `Suggested: …` fragment of `first`
const best = a.templates[0];
const suggestion = best
  ? best.bestCandidate
    ? ` Best candidate: ${tpl(best.name)}${best.share ? ` (${best.share}% of boxed peers)` : ""}` +
      ` — no single template dominates among peers.`
    : ` Suggested: ${a.templates.map((t) => tpl(t.name)).join(", ")}`
  : "";
```

With `TWO_AXIS=0` the engine returns no `templateAdvice`, `bestCandidate` is
`false`, and the tab renders exactly as it does today.

Rate limiting was widened for this client (2026-10-03): **150 analyses / 15 min
plus a 40/min burst, per client**, keyed on the proxy's `X-Forwarded-For` last
hop (`/stats` reports whether proxy headers are present). Before that the limit
was 30/5 min *shared by everyone* — it bucketed on the proxy address.

## 7b. Peer-sample ordering and annotations (2026-10-05)

The peer samples under a verdict *are* the evidence a reader checks, so their order
is deliberate, and it changed:

- **Boxed peers**: closest first (tier) → exact recommended template → same family
  → alphabetical. **Bare peers**: closest first → alphabetical.
- Before this, the order was simply census order: per-page cache hits first, then
  freshly-fetched peers in **batch-completion** order. So the samples could reorder
  between runs, and could omit every peer using the recommended template, with no
  change in the evidence. The explicit sort also removes that run-to-run variance.
- Each entry now carries its **tier** (rendered with the group's name, e.g.
  "tier 1 · 1945 sculptures") and its **review class** where WikiProjects have
  assessed the peer ("GA", "FA"), via `fetchAssessments()` — one batched call per 50
  peers in its own cache namespace, run **concurrently** with the census so it adds
  no serial latency. The block is labelled "8 of N closest" so it reads as a sample.
- **Annotate, don't rank, for popularity/quality.** Traffic (`pageviews`) and review
  class were both considered as ordering factors and rejected as such: they measure
  *deliberateness*, not *typicality*, and are anti-typical — ranking the sample by
  them would fill it with the genre's celebrities (measured on one peer set:
  Aphrodite of Knidos 13,100 views/60d, Sparty 1,533, Lunar Bird 200) which are the
  peers *most* likely to be better developed and boxed, overstating genre practice
  while the counts, which come from the whole pool, stayed correct. They are shown
  as labels so the reader can weigh each example, and would only ever be a
  *tiebreak* within an equivalence class, which cannot change which peers appear.
- **Rejected outright:** article age (weak proxy for scrutiny, and creation dates
  need `rvdir=newer` per title because `rvlimit` cannot be batched — one request per
  peer), and "did this peer ever have an infobox" (circular — it uses the outcome to
  choose the evidence for the outcome — and it needs full page history; the real
  phenomenon, genres in transition, is already handled in the decision layer).
- **Still open:** preferring *spread* across tiers when the tiers disagree (so a
  sample teaches the gradient rather than eight peers from tier 1), and 30-day
  `pageviews` as an optional extra annotation behind a bench (it was ~all of the
  +51% payload measured when folded into a census call).

The contract is unchanged for consumers: `bare` stays an array of strings (Lead
Balancer renders it directly); `barePeers` and the extra keys on `boxedPeers`
(`tier`, `reviewed`) are additive.

## 8. Hard-won lessons (do not re-learn these)

**API layer** — full list in `engineering-notes.md`. Short version: `tllimit` is
a per-request TOTAL (silent boundary truncation — hit again in a research script
2026-10-03); continuation is `tltitle` (single-prop) vs `tlcontinue`
(multi-prop); `prop=templates` returns literal names (normalize redirects) **and
reports templates used by transcluded templates** — the "phantom box" that
inflates census coverage (~1.4% of articles measured; ROADMAP 7b);
`prop=categories` has no hidden flag (`clshow=!hidden`); `wbgetclaims` is one
property per call; per-value SPARQL caches better than mixed `VALUES`; 4xx ≠
retryable.

**Operations:**

1. **`npm start` needs an explicit `start` script.** With none, npm runs its
   default `node server.js` *if that file exists* — and a stale `server.js` in
   `~/www/js/` shadowed `server.mjs` for weeks (Aug–Oct 2026). Symptom: new
   server routes 404 while `lib/`/`public/` fixes appear live, because the stale
   file imported the same `lib/` and served the same `public/`. Fixed by
   declaring `"start": "node server.mjs"`; the old file is parked as
   `~/www/js/server.js.stale-backup`. **Never rely on npm's implicit start.**
2. **Multi-layer `ssh` → `sudo` → `bash -c` collapses newlines.** A heredoc inside
   `bash -c '…'` arrives mangled (`set -ecd /data/…`). For anything longer than a single
   command, **pipe the script on stdin** (`ssh host "sudo -niu tools.<tool> bash -s <args…>"
   < script.sh`), and give every temp file a `mktemp` name — letting the *remote* create any
   file it must read (rule: `~/.pi/agent/AGENTS.md` §"Shell arguments").
3. **Verify with two independent signals before believing a claim.** The phantom
   box was only caught because the API's answer was cross-checked against
   wikitext; the entry-point bug was only caught because a new route 404'd while
   everything else looked healthy.
4. **Cache-first is also a debugging tool.** Grep `cache/` before theorising about
   a phantom regression (a stale cache once faked one).

## 9. Open threads

`ROADMAP.md` is the source of truth (two tracks: **engine** accuracy, **reach**
distribution). Currently next in line:

1. **Specificity ladder** — template-taxonomy walk (publisher ⊂ company,
   officeholder ⊂ person) to convert the remaining near-miss disagreements.
2. **Semantic sub-clustering** — LiftWing `outlink-topic-model` over the peer set; the
   main lever for the 25 abstains (`signals.md` H3).
3. **Stage D draft preview** — Wikidata fill-rate draft infobox (a *draft*, which
   enwiki norms allow, unlike the auto-rendered boxes rejected in 2018).
4. **Userscript / gadget** — the tool is already reached through an editor
   script; owning that experience is the highest-leverage reach item.
4. **Post the Lead Balancer note** (§7) — the two-axis default changes which
   verdicts their tab receives: the draft is written, the tab patch is ready, and
   nothing is posted yet.
5. Smaller measured items: **tier spread** in the peer samples when the tiers
   disagree, and 30-day `pageviews` as an optional annotation (§7b); the deploy's
   missing *delete* step (§5); deriving the template-family map instead of
   hand-curating it (ROADMAP §1 remainder); phantom-box coverage (7b); child-box
   auto-detection; per-element wrapper merge; backlog batch scanner; Diff writeup +
   a note at WikiProject Infoboxes.

## 10. Change log (ops + engine)

**Engine** (details and per-case deltas in `test/EVALUATION.md`):
census correctness → decision hardening → signal upgrades (categoryinfo,
shortdesc) → maintenance-category filter → primary-infobox selection → tiered
neighborhoods → Wikidata same-type pointers + canonical corpus → **subsidiary
section-box detection + unit tests** (2026-08-28). 11% → 90%.

**Ops / docs:**

| Date | Change |
|---|---|
| 2026-08-27 | First Toolforge deploy (k8s, node20, `~/www/js/`) |
| 2026-08-28 | Repo made public (MIT); corpus 87 → 88; unit tests added; README rewritten for newcomers + screenshots; About-modal and header-reset UI fixes |
| 2026-10-01 | Reviewed RfC-style need assessment (`status-quo.md`); public flip recorded |
| 2026-10-01 → 03 | Privacy-preserving usage logging + `/stats` + `PRIVACY.md`; early-usage/adoption report (`usage-history.md`); rate limits widened and made genuinely per-client; footer links `usage stats` / `privacy` |
| 2026-10-03 | README + HANDOFF refresh; entry-point pitfall documented |
| 2026-10-04 | Added `/random` (one-click analysis of a random infobox-request article) with a home-page 🎲 button; `lib/random-pick.js` + tests |
| 2026-10-04 | Performance audit + fixes: pacing made explicit and **per host** (was one global gate that let parallel calls burst), parallel census batches, 25-title census chain, one Wikidata request instead of seven, one WDQS query per pointer property instead of one per value, per-page cache that survives batch-shape changes. Cold runs: Canut revolts 20.4s → 6.6s, Abraham Lincoln 26.8s → 13.7s; eval unchanged at 57/6/25 |
| 2026-10-04 | Deploy recipe hardened: `mktemp` names instead of fixed `/tmp/ibr.tgz`, deploy script piped over stdin (no remote script file), payload temp created **by the tool user** so it is private yet readable under `sudo -niu` — verified by running it |
| 2026-10-05 | Peer-cap study (`scripts/research/peer-cap-study.mjs`, `test/results/peer-cap-study.json`): cap 150 kept; the decision is dominance-sensitive, not coverage-diluted. Implemented the census early stop it pointed at: `EARLY_STOP=1` (+ `EARLY_STOP_MIN`, default 100) — verdict-identical on the corpus, −6% peers censused; floor 25 costs 4 accuracy points (`test/results/early-stop-study.json`) |
| 2026-10-05 | 3a — corpus health: `scripts/research/check-fixture-drift.mjs` + `test/results/fixture-drift.json`. Labels are stable (87/88) but the corpus is a **frozen sample** (85/88 backlog tags since cleared), and two labels named the generic `{{Infobox}}` meta-template, which no run can satisfy — one corrected (`Fountain of Wealth` → `Infobox artwork`, its canonical primary after redirect normalisation) and one unlabelled on purpose (`Sayfo`). `test/fixture-labels.test.mjs` guards labels; every eval now records `meta.drift` + `meta.cacheFingerprint` |
| 2026-10-05 | 3b — **specificity ladder** (`lib/families.js`: 17 families / 120 templates, hand-curated but bounded by the peer-frequency table): advice names the most-used *member* and states the family's general option; the eval scores exact / same-family / other, so a defensible variant stops counting as a miss — template axis **51 exact + 8 same-family = 97% related, 2 unrelated** (11 unrelated before), verdicts unchanged. Also fixed a coverage bug the work exposed: box-style templates (`Speciesbox`, `Subspeciesbox`, `Infraspeciesbox`, `Hybridbox`, `Virusbox`) were not recognised as infoboxes, so those peers counted as *bare* |
| 2026-10-05 | **Peer samples ordered + annotated** (§7b): boxed peers by tier → recommended template → family → A–Z, bare peers by tier → A–Z (before: census order — cache hits then batch-completion order, so the samples could reorder between runs); each peer shows its tier (with the group's name) and WikiProject review class, and the block is labelled "8 of N closest". Popularity/quality are annotations, never sort keys; article age and ever-had-a-box were rejected outright |
| 2026-10-05 | Two-axis decision implemented, measured, then **made the default** (`TWO_AXIS=0` reverts): coverage decides *whether* an infobox is customary, dominance only advises *which* template (`templateAdvice`). Fixes a report that said "coverage 76% is in the ambiguous band" when the blocked gate was dominance. Measured (`test/results/two-axis-study.json`): whether-axis 94% of decisive with the same 2 failures, template advice 82% exact; 14 cases move from recommend → weak/mixed (dominant template kept as advice), 8 high-coverage abstentions become recommendations with a *best candidate*. Report card + About text rewritten for the two axes; `reason` strings made API-safe for the Lead Balancer script (no UI instructions, <380 chars) |
| 2026-12-15 | **Empty-Wikidata warning**: `analyze` now records the item's statement count (`wikidata.statements`, `null` if fetch failed/missing) and the digest shows a prominent `⚠ Empty Wikidata item` / `⚠ No Wikidata item connected` warning when it is zero or absent, explaining that peer discovery is category-only and the person/kind, region-specific and template-precondition guards are off (verified against `Big Sky Conference football individual awards`, Q142609587: zero statements → 14 category-only peers). CLI prints the count and warning; JSON API carries `wikidata.statements`. |
| 2026-12-15 | **Golden regression suite**: `test/golden-cases.json` + `test/golden-cases.mjs` (`npm run golden`) pins the reported cases — American Archive (phantom existing box; person + award peers), Dalhousie Obelisk (region-specific Infobox NRHP not advised), Ruby Lee Mill Site (NRHP precondition: not listed → not advised), Love Is Love (concert) (SCOTUS/legislation absent from distribution; recurring event advised), Golden Bull of 1356 (era-genre categories not filtered) — 5/5 passing. Complements the 88-case eval corpus. |
| 2026-12-15 | **Temporal-cohort category deprioritisation**: `Love Is Love (concert)`'s peer pool was dominated by `June 2025 in the United States` (19 US Supreme Court decisions, because the Court's term ends in June) and `2025 in LGBTQ history` (legislation) — 22 SCOTUS + 16 legislation templates, while the correct advice (`Infobox recurring event`) survived only because the tightest-tier advice used the 11 peers in `LGBTQ events in Washington, D.C.`. `TEMPORAL_CATEGORY_RE` drops month-year slices, year-in-topic-history slices and year-sliced protest cohorts (`2025 protests`) when at least two non-temporal genre categories exist, so `Concerts in the United States` fills the slots instead (120 peers, distribution event 17 / recurring event 16 / concert 14 / civil conflict 9; advice still `Infobox recurring event`). Narrow on purpose — broad year/decade exclusion regressed `Golden Bull of 1356` (its `1350s in law` / `1356 in Europe` categories were the right genre). Eval corpus has zero matching categories. Unit tests 92 |
| 2026-12-15 | **Template precondition guard**: `fetchTemplatePreconditions()` detects a template tied to a Wikidata statement — a `(property, value)` pair held by ≥70% of its peer users and ≤20% of other boxed peers, restricted to `P1435` heritage designation (NRHP, listed buildings, monuments historiques …). {{Infobox NRHP}}'s users share `P1435 = Q19558910`; `Ruby Lee Mill Site` (not a listed place) no longer gets `Infobox NRHP` as best candidate (falls to `Infobox mountain`; verdict still weak-signal). Rejected earlier variants as false-positive-prone: P31, P17, P16 highway system, external IDs (Roma road ID, church monument IDs) — all blocked correct templates like settlement/street/organization in corpus tests. Eval unchanged: 34 / 2 / 28 whether, 51 exact + 8 family template, legacy 50 / 8 / 29. Unit tests 90 |
| 2026-12-15 | **Safe entity-kind filter + region-specific template guard**: `fetchPeerInfo()` fetches peer P31 classes and P17 countries (cached per QID, one WDQS wave); award/list-article peers are dropped when every P31 class is structural and the article is not of that kind (buildings/events deliberately not denied — Wikidata makes cafés/libraries buildings and sports seasons events). New `regionBlockedTemplates()` drops from template advice any template used only by foreign-country peers: Dalhousie Obelisk (Singapore, Q334) no longer recommends {{Infobox NRHP}} despite the global `Buildings and structures completed in 1850` cohort, and falls back to {{Infobox building}}; countries are not used to drop peers (world cities mix countries). American Archive: 120 → 117 peers (3 awards dropped). Eval unchanged: 34 correct / 2 wrong / 28 abstain on whether, 51 exact + 8 family on template; legacy 50 / 8 / 29. Unit tests 89 |
| 2026-12-15 | **Phantom existing-infobox fix**: `prop=templates` reports templates used *by* the page's templates ({{External media}} wraps {{Infobox}}), so an infobox-less article (`American Archive of Public Broadcasting`) returned already-has-infobox while the digest said "No infobox detected". `lib/analyze.js` now confirms candidates against the page's own wikitext (comments/nowiki/pre/code stripped) and keeps what direct infobox calls transclude ({{Infobox oxygen}} → Infobox element); the digest no longer special-cases `Infobox` in `public/app.js`. Committed as `9bae6bf` |
| 2026-12-15 | **Genre-aware peer filter**: peers are labelled human/non-human from Wikidata P31 (Q5) — cached per QID, one WDQS wave per census — and dropped when person-ness disagrees with the article's P31; list/index peers (`List of …`, plus title-prefix peers the shortdesc rule missed) are dropped too. `American Archive of Public Broadcasting`: 146 → 120 peers, top `Infobox person` (12) gone, best candidate Infobox organization, verdict still weak-signal. Eval: whether-axis 32 → **34 correct** (94% of decisive), template axis unchanged (51 exact + 8 family), legacy 50 pass · 8 fail · 29 abstain (the two new flags are family-level template matches). Unit tests 87. New file `test/direct-infobox.test.mjs`; peer samples show `person-mismatch` / `list` in the excluded note |

## 11. Working conventions

- **Cache-first:** warm eval runs are <1s. Bust `cache/` when API semantics
  change; grep cache JSONs before blaming code.
- **Verify against the live API** when numbers move — the corpus is a live wiki.
- **Keep `test/results/latest.*` committed**; that is the reproducibility record.
- **Two code copies exist** (repo root + Toolforge `www/js`) — redeploy after
  `lib/`/`server.mjs` changes, not just docs.
- **Never commit `cache/` or `usage/`** (both gitignored; `usage/` holds the
  privacy-preserving log).
- **Assert edits** rather than assuming an anchor matched (see the global
  guidelines) — a silent no-op replacement is the worst failure mode here.
- **Temp files use `mktemp`**, never a fixed `/tmp/name` — the bastion is multi-user, and
  a predictable `/tmp/foo.sh` is world-readable and collides with other runs. The rule
  (and the addressable traps) live in `~/.pi/agent/AGENTS.md` §"Shell arguments".
- **"Is it live?" is a measurement, not a memory.** Query the remote
  (`gh api repos/…/commits/main`, `git ls-remote`) and compare hashes of the deployed
  files against the commit (§5 verify step 3). A deploy has looked successful while
  production served a stale asset before §8.1.
