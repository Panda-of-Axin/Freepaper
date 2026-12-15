import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = name => fs.readFileSync(path.join(root, name), 'utf8');
const opened = [];
const saved = { freepaper_library_templates: ['https://library.example.edu/openurl?doi={DOI}', 'https://catalog.example.edu/search?q={DOI}'] };
const chrome = {
  runtime: { getURL: file => 'chrome-extension://freepaper-test/' + file },
  tabs: { async create(args) { opened.push(args); return { id: opened.length }; } },
  storage: { local: {
    async get(key) { return { [key]: saved[key] }; },
    async set(change) { Object.assign(saved, change); },
  } },
};
function element(tag = '') {
  return {
    tag, value: '', textContent: '', children: [], disabled: false, handlers: {},
    append(...children) { this.children.push(...children); },
    appendChild(child) { this.children.push(child); },
    replaceChildren() { this.children = []; this.textContent = ''; },
    addEventListener(name, fn) { this.handlers[name] = fn; },
  };
}
const elements = Object.fromEntries(['templates','doi','save','notice','portals'].map(id => [id, element(id)]));
const document = { getElementById: id => elements[id], createElement: tag => element(tag) };
const context = vm.createContext({
  URL, URLSearchParams, chrome, document,
  location: { href: 'chrome-extension://freepaper-test/library-search.html?doi=10.1234%2Fabc%26x' },
  FreepaperI18n: { async init() {}, applyDocument() {}, t(key, vars={}) { return key + JSON.stringify(vars); } },
  console,
});
vm.runInContext(source('library-links.js'), context);
const lib = context.FreepaperLibrary;

assert.equal(lib.buildUrl('https://library.example.edu/openurl?doi={DOI}', '10.1234/a&b?c#d'), 'https://library.example.edu/openurl?doi=10.1234%2Fa%26b%3Fc%23d');
assert.equal(lib.buildUrl('https://library.example.edu/resolve/{DOI}', 'https://doi.org/10.1234/ABC'), 'https://library.example.edu/resolve/10.1234%2FABC');
assert.equal(lib.buildUrl('https://library.example.edu/?doi={DOI}', 'not a DOI'), null);
assert.equal(lib.buildUrl('https://library.example.edu/?doi={DOI}', '10.1234/\ud800'), null);
for (const bad of [
  'javascript:{DOI}', 'http://library.example.edu/?q={DOI}', 'https://{DOI}.example.edu/',
  'https://user:password@library.example.edu/{DOI}', 'https://library.example.edu/?{DOI}=q',
  'https://library.example.edu/#{DOI}', 'https://library.example.edu/?a={DOI}&b={DOI}',
  'https://library.example.edu/', 'https://library.example.edu/../{DOI}/..',
]) assert.equal(lib.parseTemplate(bad), null, bad);
const parsed = lib.parseTemplates('https://a.example.edu/?q={DOI}\n\nhttps://b.example.edu/{DOI}\nhttps://a.example.edu/?q={DOI}\nhttp://bad.example.edu/{DOI}');
assert.deepEqual([...parsed.templates], ['https://a.example.edu/?q={DOI}', 'https://b.example.edu/{DOI}']);
assert.deepEqual([...parsed.invalidLines], [5]);
await lib.openPage('10.1234/a&b');
assert.equal(opened.length, 1);
assert.equal(opened[0].url, 'chrome-extension://freepaper-test/library-search.html?doi=10.1234%2Fa%26b');
opened.length = 0;

// Execute page with local-only stubs: rendering and saving must not navigate.
// Only a user click launches a single, independently opened HTTPS tab.
await vm.runInContext(source('library-search.js'), context);
assert.equal(elements.doi.value, '10.1234/abc&x');
assert.equal(elements.portals.children.length, 2);
assert.equal(opened.length, 0, 'loading must not open external URLs');
elements.templates.value = 'javascript:{DOI}';
await elements.save.handlers.click();
assert.equal(saved.freepaper_library_templates.length, 2, 'invalid config must not overwrite valid links');
elements.templates.value = 'https://new.example.edu/search?q={DOI}';
await elements.save.handlers.click();
assert.equal(saved.freepaper_library_templates.length, 1);
assert.equal(opened.length, 0, 'saving must not open external URLs');
const button = elements.portals.children[0].children[1];
await button.handlers.click();
assert.equal(opened.length, 1);
assert.equal(opened[0].url, 'https://new.example.edu/search?q=10.1234%2Fabc%26x');
assert.equal(opened[0].openerTabId, undefined);
assert.equal(opened[0].active, true);
elements.doi.value = 'invalid';
elements.doi.handlers.input();
assert.equal(elements.portals.children[0].children[1].disabled, true);
assert.equal(opened.length, 1);

for (const [html, js] of [['popup.html','popup.js'], ['task-monitor.html','task-monitor.js']]) {
  assert.ok(source(html).indexOf('library-links.js') < source(html).indexOf(js), 'helper must load before UI');
  assert.match(source(js), /FreepaperLibrary\.openPage/);
}
console.log('Library search: URL validation, local save, ordered rendering, encoded DOI and click-only navigation passed.');
