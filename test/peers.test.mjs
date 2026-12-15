// Unit tests for peer-discovery category filtering: temporal-cohort categories
// (month-year, year-in-topic-history, year-sliced protest cohorts) are dropped
// when genre categories exist, while
// genuine genre/era categories stay.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TEMPORAL_CATEGORY_RE } from '../lib/peers.js';

test('month-year and year-in-history slices are temporal cohorts', () => {
  for (const c of [
    'June 2025 in the United States',
    'December 2024 in Germany',
    '2025 in LGBTQ history',
    '2025 protests',
    '2020 riots',
    '2025 in women\u2019s history',
  ]) {
    assert.equal(TEMPORAL_CATEGORY_RE.test(c), true, c);
  }
});

test('genre and era-genre categories are not temporal cohorts', () => {
  for (const c of [
    'LGBTQ events in Washington, D.C.',
    'Concerts in the United States',
    'Protests against Donald Trump',
    '1350s in law',
    '1350s in the Holy Roman Empire',
    '1356 in Europe',
    'Golden Bulls',
  ]) {
    assert.equal(TEMPORAL_CATEGORY_RE.test(c), false, c);
  }
});
