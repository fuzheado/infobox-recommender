# infobox-recommender

**For a Wikipedia article with no infobox: should it have one — and if so, which template?**

Rather than guessing from the article itself, it runs a **census over the
article's peers** — articles of the same Wikidata class and closest categories
— and reports what infobox practice actually looks like there, with the
evidence attached.

**Live tool: <https://infobox-recommender.toolforge.org>** · CLI + JSON API · MIT

**In the wild:** editors reach it through **Lead Balancer**, a lead-review user
script whose infobox tab calls this service for articles that lack an infobox
([source](https://en.wikipedia.org/wiki/User:Sadads/LeadBalancer-core.js)); the
first ~70 analyses and 2 subsequent infobox additions by named editors are
recorded in [`usage-history.md`](usage-history.md).

[![Example report for "May 1400 imperial election": Recommend: Infobox election (confidence: medium) — most peers have an infobox (77% of 61) and Infobox election dominates (31/47 boxed), above the peer census, the template distribution and the neighborhood tiers](images/report.png)](https://infobox-recommender.toolforge.org/?title=May+1400+imperial+election)

*(Screenshot: a live report — click to open it.)*

## What it tells you

Two questions, with separate evidence — an infobox can be customary in a genre
even when peers disagree about which template to use:

| Question | Answer | Evidence |
|---|---|---|
| **Should it have an infobox?** | **Recommend an infobox** (most peers have one) · **No infobox customary** (peers are overwhelmingly bare) · **Weak / mixed** (15–70% carry one — not decisive) | peer *coverage* |
| **Which template?** | the template peers use most, labelled **dominant** (≥ half of the boxed peers) or as a **best candidate** when no template dominates. Since 2026-10-05 it also states the *kind* and the general option — e.g. *"most used {{Infobox officeholder}}, general option {{Infobox person}}"* — because peers choosing a variant of the same box is agreement, not disagreement | template *dominance* + the [specificity ladder](ARCHITECTURE.md#specificity-ladder-libfamiliesjs--the-template-axiss-vocabulary) |

Every report shows the peer count, how many peers carry an infobox, the
template distribution, neighborhood tiers, and the **closest** boxed and bare
peers (nearest Wikidata class or category first, then alphabetical, annotated
with their tier and WikiProject review class) — so an editor can weigh the argument themselves. Wikipedia's
[Manual of Style](https://en.wikipedia.org/wiki/Wikipedia:Manual_of_Style/Infoboxes)
explicitly counts "similar articles do or don't have infoboxes" as a
legitimate consensus argument (MOS:INFOBOXUSE); this tool produces exactly
that evidence. **It never edits articles and never decides — a human does.**

**Article already has an infobox?** *Validate mode* checks whether the
existing choice matches peer practice: **consistent**, **atypical**
(peers differ), or **inconclusive**.

## Try it

**Web** — <https://infobox-recommender.toolforge.org> — type any article
title, or start from a one-click example.

<img src="images/home.png" alt="The home page: a title search box, the two questions and their bands explained, and a list of one-click examples" width="700">

The home page also links the live
[Category:Wikipedia articles with an infobox request](https://en.wikipedia.org/wiki/Category:Wikipedia_articles_with_an_infobox_request)
— the backlog this tool was built for, with hundreds of real infoboxless
articles — and offers a **🎲 random article** button
([`/random`](https://infobox-recommender.toolforge.org/random)) that jumps
straight into an analysis of one of them.

**Validate an existing infobox:** add `&validate=1` to a report URL, or use
the button in the report.

**Command line** (Node ≥ 18):

```sh
node cli.js "May 1400 imperial election"    # full pipeline, human summary
node cli.js "Abraham Lincoln" --validate    # check an existing choice
node cli.js "A" "B" "C" --json              # machine-readable
npm run serve                               # web UI at localhost:3000
```

**JSON API:** `GET /analyze?title=ARTICLE&output=json` — CORS-enabled, no
tokens or keys, full evidence (missing title → 400). The response carries
`verdict`, `template`, `confidence` and `evidence`, plus `templateAdvice` for the
template axis. Per-client limits are
generous (150 analyses / 15 min, 40/min burst) and throttled requests come back
as 429 with `Retry-After`; see [`ARCHITECTURE.md`](ARCHITECTURE.md#web-service).

**Usage stats:** `GET /stats` — how much the tool is used and what it
recommends (aggregate, privacy-preserving; `?output=json` for
machine-readable). What is and isn't collected: [PRIVACY.md](PRIVACY.md).

A first analysis makes a few dozen live API calls, paced politely — one wave of
at most four requests per second per Wikimedia service
([details](ARCHITECTURE.md#performance--caching)) — so a heavy article is
~10–25s cold. Everything is disk-cached, so repeat and overlapping analyses are
much faster (usually instant).

## How well does it work?

Evaluated on an **88-case corpus** (frozen 2026-08-28, labels audited 2026-10-05;
one case is deliberately unlabelled) — 57 articles from the infobox-request backlog
whose editor-chosen infobox is the gold label, plus 31 curated cases (doc-backed
demos and canonical sets such as presidents, states, foods, and TV episodes).

The tool answers two questions, so it is scored on two:

| axis | result |
|---|---|
| **Should it have an infobox?** | 34 correct · **2 wrong** · 28 honest abstentions — **94% of decisive** (23 validate cases + 1 unlabelled excluded) |
| **Which template?** | 51 exact + 8 same-family = **97% related**; 2 unrelated |

Scored the older way — one verdict, judged on its template alone — the same corpus
reads 50 pass · 8 fail · 29 abstain, which is why the axes are quoted instead: that
single number penalises a correct "yes, this genre uses infoboxes" answer for naming
a *variant* of the box ({{Infobox officeholder}} where an editor chose
{{Infobox person}}).

Abstention is the designed answer in the ambiguous middle band, not a failure. The
2 wrong answers on the first axis are sparsely-boxed genres where an editor chose a
box anyway; the 2 unrelated templates are honest disagreements, and 8 more template
disagreements are family-level (a member vs the general option). Per-case results,
corpus construction, and failure analysis:
**[`test/EVALUATION.md`](test/EVALUATION.md)**.

Honest caveats: this is a research-grade POC, not an authority. Known gaps
(noisy categories, no draft-preview yet, and a template-family map that is
hand-curated rather than derived) are listed under *Known limitations* in [`ARCHITECTURE.md`](ARCHITECTURE.md#known-limitations),
with priorities in [`ROADMAP.md`](ROADMAP.md).

## Why this tool exists

"Which infobox?" is a documented, still-unserved gap. Help:Infobox offers
exactly two methods — browse ~2,000 templates, or copy one from a similar
article; the 2017 Community Wishlist "Infobox wizard" was investigated by the
WMF but shipped only template *insertion* by name; and the newest WMF tooling
(Microtask Generator, 2026) flags "add an infobox" as a task while telling you
to "find similar articles to copy template structure". This tool automates
that step — the peer census is "find a similar article" done systematically.

The evidence, user stories, and prior-art check are in
**[`status-quo.md`](status-quo.md)**.

## How it works

Peers come from three sources: Wikidata **P31 (instance-of) siblings**,
**same-type pointers** (P39 position held, P179 part of the series, P361 part
of, P155/P156 preceded/succeeded), and the article's **most specific
categories** — plus **WikiProject banners** as informational evidence. Every
peer's template list is fetched and counted, and the two questions are decided
separately: **coverage** decides whether an infobox is customary (≥70% recommend,
≤15% no, in between weak/mixed), and **dominance** decides which template is named
— including, when exact names split, the *family* of box peers agree on ("most used
{{Infobox officeholder}}, general option {{Infobox person}}"). `TWO_AXIS=0`
restores the legacy single verdict, in which one template had to hold half of the
boxed peers before anything was recommended. Two guards keep the evidence honest:
peers whose person-ness or structural kind (an award, a list article) disagrees
with the article's are dropped, and a template used only by peers from other
countries than the article's is never recommended (so an NRHP box cannot be
suggested for a Singapore monument), nor is a template whose users share a
heritage-designation statement the article lacks (so an NRHP box is not
suggested for a place that is not a listed National Register site). If the linked Wikidata item is missing or has **zero statements**, the report
shows a prominent warning: peer discovery is category-only (no P31 siblings or
same-type pointers) and the person/genre, region and precondition guards are
off.

The candidate pool is capped at **150 peers** — a cost bound, not a tuned
parameter. Measured across the 88-case corpus (2026-10-05): verdicts are
identical with the cap and with the uncapped pool, while a *smaller* pool is
worse, because the tightest peers form the most specific group and specificity
is not typicality — a 25-peer pool recommends {{Infobox badminton player}}
where editors of the wider genre chose {{Infobox person}}. What the added peers
do dilute is agreement on a *single* template, which is the real abstention
driver. The analysis and the levers that remain are in
[`ROADMAP.md`](ROADMAP.md#7a-analysis-latency--done-2026-10-04-with-the-next-levers-measured).

Technical detail — peer discovery, census batching, the primary-infobox
selection rules, dual-runtime design, and the web service — is in
**[`ARCHITECTURE.md`](ARCHITECTURE.md)**. API gotchas are in
[`engineering-notes.md`](engineering-notes.md).

## Docs

| Doc | Contents |
|---|---|
| `ARCHITECTURE.md` | How the pipeline works — discovery, census, selection rules, runtime design, web service |
| `test/EVALUATION.md` | Evaluation — corpus construction, scoring, per-case results, failure analysis |
| `status-quo.md` | The documented need — how editors add infoboxes today, friction, prior art, market assessment |
| `usage-history.md` | Early usage & adoption record — the first 70 analyses (Aug–Oct 2026), how the traffic arrived, and what happened next |
| `outreach.md` | Where to announce the tool — venue research with live activity checks, etiquette per venue, and draft text |
| `ROADMAP.md` | What's next, prioritized, with effort estimates and eval targets |
| `PRIVACY.md` | What usage data is collected, what is never collected, and retention |
| `HANDOFF.md` | Status, quick start, deployment recipe, open threads |
| `infobox-recommendation.md` | Original research — guidance, backlog, tool landscape, algorithm spec |
| `wikiprojects-and-i18n.md` | Cross-edition measurement — infobox naming and WikiProjects across 20 Wikipedia editions, and what porting would take |
| `infobox-naming.md` | Infobox template naming across 20 language editions (method, tables; raw data in `infobox-naming.json`, scripts in `scripts/research/`) |
| `signals.md` | Signal landscape & hypotheses — what finds "birds of a feather" |
| `engineering-notes.md` | API gotchas + methodology lessons — read before touching the API layer |

## Tests

```sh
npm test          # 92 unit tests: primary-infobox selection, the template-family
                  # ladder, the two-axis decision, peer-sample ordering, the census
                  # early stop, direct-wikitext infobox detection, person/kind peer
                  # filtering, temporal-category filtering, region + template-
                  # precondition guards, corpus labels, usage-log privacy/retention,
                  # rate limiting, random-article picker
npm run eval       # full evaluation over the corpus (warm cache: <1s)
npm run golden     # golden regression cases (test/golden-cases.json) — the reported
                   # issues pinned: phantom box, person/award peers, region-specific
                   # + precondition template guards, temporal-cohort categories
npm run fixtures   # rebuild test/fixtures.json from the live backlog
```

Research scripts (cross-edition infobox naming, the early-usage/adoption
analysis, the `prop=templates` phantom-box audit, the **peer-cap study**, the
**corpus drift check** and the **family-map builder** — the measurements behind
`ROADMAP.md` §1 and §7a) live in
[`scripts/research/`](scripts/research/), documented in
[`usage-history.md`](usage-history.md) and [`infobox-naming.md`](infobox-naming.md).
Latency is measured per request with `scripts/bench-analysis.mjs`
(`--full` for the census path, `--cached` for warm runs).

## Deployment

Live on Toolforge (Kubernetes, `node20`) at
<https://infobox-recommender.toolforge.org>. The k8s node type serves the app
from `~/www/js/` and runs `npm start` — so `package.json` must declare its
`start` script. The redeploy recipe, the verify-a-deploy checklist, and the
entry-point pitfall that cost us weeks are in
[`HANDOFF.md`](HANDOFF.md#5-deployment-toolforge).

## License

MIT — see [`LICENSE`](LICENSE).
