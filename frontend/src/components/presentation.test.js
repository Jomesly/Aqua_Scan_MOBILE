import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

let vite;
let Button;
let Field;
let CriteriaList;

before(async () => {
  // The Node runner has no JSX loader or DOM. Use the frontend's Vite JSX transform
  // and render the actual React components to markup.
  vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: 'custom' });
  ({ Button, Field } = await vite.ssrLoadModule('/src/components/ui.jsx'));
  ({ CriteriaList } = await vite.ssrLoadModule('/src/components/Assessment.jsx'));
});

after(async () => { await vite?.close(); });

for (const [state, description] of [['help', 'Enter the weight in grams.'], ['error', 'Weight must be positive.']]) {
  test(`Field associates its ${state} text with the labeled input`, () => {
    const markup = renderToStaticMarkup(createElement(Field, {
      label: 'Weight', htmlFor: 'weight', help: 'Enter the weight in grams.', [state]: description,
    }, createElement('input', { id: 'weight', 'aria-describedby': 'units' })));

    assert.match(markup, new RegExp(`<input\\b[^>]*aria-describedby="units weight-${state}"`));
    assert.match(markup, new RegExp(`id="weight-${state}"[^>]*>.*${description.replace('.', '\\.')}`));
  });
}

test('Button stays disabled when busy even if disabled is false', () => {
  const render = (busy) => renderToStaticMarkup(createElement(Button, { busy, disabled: false }, 'Save'));

  assert.match(render(true), /<button\b[^>]*disabled=""[^>]*aria-busy="true"/);
  assert.doesNotMatch(render(false), /<button\b[^>]*\bdisabled=/);
});

test('CriteriaList announces a null criterion as not available', () => {
  const markup = renderToStaticMarkup(createElement(CriteriaList, {
    criteria: [{ key: 'gain', label: 'Weight gain', value: '—', target: 'Positive', passed: null }],
  }));

  assert.match(markup, /Weight gain<span class="sr-only">: not available<\/span>/);
});
