// Unit tests for direct-infobox detection from a page's own wikitext.
//
// Regression: 2026-10-12 — "American Archive of Public Broadcasting" was
// reported as already-has-infobox (Infobox) while it has no infobox on the
// page. prop=templates also returns templates used BY the page's templates,
// and {{External media}} is implemented as a {{Infobox}} wrapper — so the
// article looked boxed. The wikitext scan is the direct evidence.
//
// Run: node --test test/direct-infobox.test.mjs   (or: npm test)

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeTemplateName,
  templateNamesInWikitext,
  directInfoboxesInWikitext,
} from '../lib/census.js';

test('finds infobox templates called directly in the wikitext', () => {
  const wt = `{{short description|Example}}
{{Infobox person
| name = Ada Lovelace
| born = 1815
}}
She was a mathematician.
[[Category:1815 births]]`;
  assert.deepEqual(directInfoboxesInWikitext(wt), ['Infobox person']);
});

test('normalizes case, underscores, and the Template:/subst: prefixes', () => {
  assert.deepEqual(directInfoboxesInWikitext('{{infobox person}}'), ['Infobox person']);
  assert.deepEqual(directInfoboxesInWikitext('{{Infobox_Person}}'), ['Infobox Person']);
  assert.deepEqual(directInfoboxesInWikitext('{{Template:Infobox person}}'), ['Infobox person']);
  assert.deepEqual(directInfoboxesInWikitext('{{subst:Infobox person}}'), ['Infobox person']);
  assert.equal(normalizeTemplateName('  infobox_person  '), 'Infobox person');
});

test('recognises the box-style names, not only the Infobox prefix', () => {
  assert.deepEqual(directInfoboxesInWikitext('{{Taxobox|...}}'), ['Taxobox']);
  assert.deepEqual(directInfoboxesInWikitext('{{Speciesbox|genus=X}}'), ['Speciesbox']);
});

test('the phantom-box case: wrapping templates yield no direct infobox', () => {
  // American Archive of Public Broadcasting's own wikitext (abridged): it
  // transcludes {{External media}} (which wraps {{Infobox}}) and a navbox,
  // and has no infobox on the page.
  const wt = `{{short description|Archive of radio and television public broadcasting}}
{{external media | width = 210px | float = right | headerimage='''General introduction and history''' | video1 = [https://example.org] }}
{{external media | width = 210px | float = right | audio1 = [http://example.org ''The American Town''] }}
The American Archive of Public Broadcasting is ...
{{reflist}}
{{Public broadcasting in the United States}}
{{Authority control}}`;
  assert.deepEqual(templateNamesInWikitext(wt), [
    'Short description',
    'External media',
    'Reflist',
    'Public broadcasting in the United States',
    'Authority control',
  ]);
  assert.deepEqual(directInfoboxesInWikitext(wt), []);
});

test('ignores infoboxes that are only mentioned in comments or literal blocks', () => {
  const wt = `<!-- {{Infobox person}} -->
<nowiki>{{Infobox person}}</nowiki>
<pre>{{Infobox person}}</pre>
<code>{{Infobox person}}</code>
{{Infobox settlement|name=X}}`;
  assert.deepEqual(directInfoboxesInWikitext(wt), ['Infobox settlement']);
});

test('dedupes repeated calls and skips non-template braces', () => {
  const wt = '{{Infobox person|a=1}}\n{{Infobox person|b=2}}{{!}}{{#if:1|2|3}}';
  assert.deepEqual(directInfoboxesInWikitext(wt), ['Infobox person']);
});
