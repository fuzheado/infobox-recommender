// Unit tests for the infobox-family census primitives — most importantly
// PRIMARY-box selection, where subsidiary section boxes ({{Infobox
// university rankings}} under {{Infobox university}}, {{Infobox medal
// record}} under {{Infobox sportsperson}}) must never win the primary slot.
//
// Regression: 2026-08-28 — "Icelandic College of Art and Crafts" surfaced a
// peer (Reykjavík University) whose {{Infobox university rankings}} box
// beat {{Infobox university}} on the old longest-name heuristic.
//
// Run: node --test test/   (or: npm test)

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { primaryInfobox, isSupportingInfobox, fetchPeerInfo, fetchClassKinds, fetchTemplatePreconditions, KIND_DENY } from '../lib/census.js';

test('subsidiary box never wins when the subject box is present', () => {
  // The reported regression: {{Infobox university}} + {{Infobox university
  // rankings}} on Reykjavík University.
  assert.equal(
    primaryInfobox(['Infobox', 'Infobox university', 'Infobox university rankings']),
    'Infobox university'
  );
  // US/UK ranking variants (Stanford, Oxford) share no name prefix with the
  // subject box — caught by the subsidiary-suffix rule.
  assert.equal(
    primaryInfobox(['Infobox', 'Infobox university', 'Infobox US university ranking']),
    'Infobox university'
  );
  assert.equal(
    primaryInfobox(['Infobox', 'Infobox university', 'Infobox UK university rankings']),
    'Infobox university'
  );
  // Medal record box under a sportsperson biography (tie on length — the
  // suffix rule must break it in the biography's favor).
  assert.equal(
    primaryInfobox(['Infobox sportsperson', 'Infobox medal record']),
    'Infobox sportsperson'
  );
  // Career-statistics box under a tennis biography.
  assert.equal(
    primaryInfobox(['Infobox tennis biography', 'Infobox tennis career statistics']),
    'Infobox tennis biography'
  );
});

test('standalone subsidiary-named boxes are untouched (relative penalty only)', () => {
  assert.equal(primaryInfobox(['Infobox university rankings']), 'Infobox university rankings');
  assert.equal(primaryInfobox(['Infobox award']), 'Infobox award');
  assert.equal(primaryInfobox(['Infobox medal record']), 'Infobox medal record');
});

test('supporting/legacy/meta boxes never win', () => {
  assert.equal(
    primaryInfobox(['Infobox person', 'Infobox medal templates', 'Infobox astronaut']),
    'Infobox astronaut'
  );
  assert.equal(
    primaryInfobox(['Infobox U.S. state', 'Infobox settlement', 'Infobox region symbols']),
    'Infobox U.S. state'
  );
  assert.equal(isSupportingInfobox('Infobox'), true);
  assert.equal(isSupportingInfobox('Infobox3cols'), true);
  assert.equal(isSupportingInfobox('Infobox isotopes (meta)'), true);
  assert.equal(isSupportingInfobox('Infobox americium isotopes'), true);
  assert.equal(isSupportingInfobox('Infobox university'), false);
});

test('generic place boxes lose to more specific candidates', () => {
  assert.equal(
    primaryInfobox(['Infobox settlement', 'Infobox U.S. state']),
    'Infobox U.S. state'
  );
  assert.equal(
    primaryInfobox(['Infobox subdivision', 'Infobox settlement']),
    'Infobox subdivision' // both generic-place: equal penalty, longer name wins
  );
});

test('specificity (longest name) still wins between real subject boxes', () => {
  assert.equal(primaryInfobox(['Infobox person', 'Infobox officeholder']), 'Infobox officeholder');
  assert.equal(primaryInfobox(['Infobox person', 'Infobox astronaut']), 'Infobox astronaut');
  assert.equal(primaryInfobox(['Infobox election', 'Infobox former country']), 'Infobox former country');
});

test('empty input returns null; legacy-only pages fall back to longest', () => {
  assert.equal(primaryInfobox([]), null);
  assert.equal(primaryInfobox(['Infobox', 'Infobox3cols']), 'Infobox3cols');
});

test('fetchPeerInfo: cached per QID, one WDQS query per batch, classes + countries', async () => {
  const writes = {};
  const queries = [];
  const api = {
    readKeyed: (ns, key) =>
      ns === 'peerinfo' && key === 'Q2'
        ? { classes: ['Q43229'], countries: ['Q30'] }
        : null,
    writeKeyed: (ns, key, val) => {
      writes[`${ns}:${key}`] = val;
    },
    sparql: async (q) => {
      queries.push(q);
      return [
        { item: 'http://www.wikidata.org/entity/Q5', class: 'http://www.wikidata.org/entity/Q5' },
        { item: 'http://www.wikidata.org/entity/Q999', class: 'http://www.wikidata.org/entity/Q618779' },
        { item: 'http://www.wikidata.org/entity/Q999', country: 'http://www.wikidata.org/entity/Q334' },
      ];
    },
  };
  const info = await fetchPeerInfo(api, ['Q999', 'Q5', 'Q2', 'Q5']);
  assert.deepEqual(info, {
    Q2: { classes: ['Q43229'], countries: ['Q30'] },
    Q5: { classes: ['Q5'], countries: [] },
    Q999: { classes: ['Q618779'], countries: ['Q334'] },
  });
  assert.equal(queries.length, 1);
  assert.match(queries[0], /VALUES \?item \{ wd:Q5 wd:Q999 \}/); // sorted, deduped; Q2 cached
  assert.match(queries[0], /wdt:P31 \?class/);
  assert.match(queries[0], /wdt:P17 \?country/);
  assert.deepEqual(writes['peerinfo:Q999'], { classes: ['Q618779'], countries: ['Q334'] });
});

test('fetchClassKinds: cached per class, denied ancestors only (award + list)', async () => {
  const writes = {};
  const api = {
    readKeyed: (ns, key) => (ns === 'classkind' && key === 'Q30022' ? { kinds: [] } : null),
    writeKeyed: (ns, key, val) => {
      writes[`${ns}:${key}`] = val;
    },
    sparql: async () => [
      { class: 'http://www.wikidata.org/entity/Q378427', deny: 'http://www.wikidata.org/entity/Q618779' },
    ],
  };
  const kinds = await fetchClassKinds(api, ['Q378427', 'Q30022']);
  assert.deepEqual(kinds, { Q30022: [], Q378427: ['Q618779'] });
  assert.deepEqual(writes['classkind:Q378427'], { kinds: ['Q618779'] });
  assert.deepEqual(Object.values(KIND_DENY).sort(), ['Q13406463', 'Q618779']);
});

test('fetchTemplatePreconditions: shared designation value, rare among other peers', async () => {
  const writes = {};
  let call = 0;
  const api = {
    readKeyed: () => null,
    writeKeyed: (ns, key, val) => {
      writes[`${ns}:${key}`] = val;
    },
    sparql: async (q) => {
      call += 1;
      if (q.includes('FILTER(isIRI(?value))')) {
        return [
          { prop: 'http://www.wikidata.org/prop/direct/P1435', value: 'http://www.wikidata.org/entity/Q19558910', n: '4' },
          { prop: 'http://www.wikidata.org/prop/direct/P31', value: 'http://www.wikidata.org/entity/Q41176', n: '4' },
        ];
      }
      return [{ prop: 'http://www.wikidata.org/prop/direct/P31', value: 'http://www.wikidata.org/entity/Q41176', n: '9' }];
    },
  };
  const evaluated = [
    ...Array.from({ length: 4 }, (_, i) => ({ title: `u${i}`, qid: `Q10${i}`, primary: 'Infobox NRHP' })),
    ...Array.from({ length: 10 }, (_, i) => ({ title: `o${i}`, qid: `Q20${i}`, primary: 'Infobox building' })),
  ];
  const cond = await fetchTemplatePreconditions(api, evaluated, 'Infobox NRHP');
  assert.deepEqual(cond, ['P1435=Q19558910']);
  assert.deepEqual(writes['templatepre4:Infobox NRHP'], { conditions: ['P1435=Q19558910'] });
  assert.equal(call, 2);
});
