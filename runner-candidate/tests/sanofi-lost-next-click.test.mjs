import test from 'node:test';
import assert from 'node:assert/strict';
import {createSanofiDomRuntime} from '../src/crawler/local-browser/sanofi-browser-runtime.mjs';

test('赛诺菲翻页点击丢失时补点一次，页面已翻动时不重复点击', async () => {
  let current = 1, clicks = 0;
  const root = {
    getAttribute: name => name === 'data-current-page' ? String(current) : '16',
    querySelector: () => ({classList: {contains: () => current === 2}, click: () => { clicks++; if (clicks === 2) current = 2; }}),
    querySelectorAll: () => Array.from({length: current === 1 ? 15 : 1}),
    get outerHTML() { return `page-${current}`; }
  };
  const tab = {url: async () => 'https://jobs.sanofi.cn/', close: async () => {}, playwright: {
    addLocatorHandler: async () => {},
    evaluate: async (callback, argument) => {
      globalThis.document = {querySelector: () => root};
      try { return callback(argument); } finally { delete globalThis.document; }
    },
    locator: selector => ({
      click: async () => root.querySelector().click(),
      waitFor: async () => {
        if (!selector.includes(`data-current-page="${current}"`)) throw Object.assign(new Error('timeout'), {name: 'TimeoutError'});
      },
      evaluate: async callback => callback(root)
    })
  }};
  const runtime = createSanofiDomRuntime({createBrowserTab: async () => tab});
  await runtime.start();
  await runtime.readPage();
  await runtime.advance();
  assert.equal(current, 1);
  const last = await runtime.readPage();
  assert.equal(last.page.searchResultsHtml, 'page-2');
  assert.equal(last.nextDisabled, true);
  assert.equal(clicks, 2);
});
