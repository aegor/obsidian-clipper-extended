// Uses Node 22.13+ so the integration checks do not need a browser or a server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';

const source = async path => readFile(new URL(path, import.meta.url), 'utf8');
const moduleUrl = text => `data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(text)).toString('base64')}`;
const sseUrl = moduleUrl(await source('../src/utils/local-url-sse.ts'));
const { checkUrl, readExisted } = await import(sseUrl);
const event = () => ({ listeners: [], addListener(fn) { this.listeners.push(fn); }, emit(...args) { return Promise.all(this.listeners.map(fn => fn(...args))); } });
const states = new Map();
let port = 18074;
let getTab = async id => ({ id, url: 'https://example.com/#part' });
const mock = {
 action: { setIcon: async ({ tabId, path }) => states.set(tabId, path[16]), setTitle: async () => {} },
 storage: { local: { get: async () => ({ localUrlIndexPort: port }) }, onChanged: event() },
 tabs: { get: id => getTab(id), query: async () => [], onActivated: event(), onRemoved: event() },
 webNavigation: { onCommitted: event(), onHistoryStateUpdated: event(), onReferenceFragmentUpdated: event() },
};
globalThis.__urlStatusBrowser = mock;
const statusSource = (await source('../src/utils/local-url-status.ts'))
 .replace("import browser from 'webextension-polyfill';", 'const browser = globalThis.__urlStatusBrowser;')
 .replace("'./local-url-sse'", JSON.stringify(sseUrl));
const { initializeLocalUrlStatus, validPort, getUrlIndexPort } = await import(moduleUrl(statusSource));
initializeLocalUrlStatus();
const response = existed => new Response(`data: ${JSON.stringify({ existed })}\n\n`, { headers: { 'Content-Type': 'text/event-stream' } });
const nav = (url = 'https://example.com/', frameId = 0) => mock.webNavigation.onCommitted.emit({ tabId: 1, frameId, url });
const originalFetch = globalThis.fetch;

try {
 await test('POST/SSE and per-tab red/green/blue states', async () => {
  globalThis.fetch = async (url, options) => {
   assert.equal(url, 'http://127.0.0.1:18074/obsidian');
   assert.equal(options.method, 'POST');
   assert.deepEqual(JSON.parse(options.body), { url: 'https://example.com/' });
   return response(true);
  };
  await nav(); assert.equal(states.get(1), 'icons/red-16.png');
  globalThis.fetch = async () => response(false);
  await nav(); assert.equal(states.get(1), 'icons/green-16.png');
  globalThis.fetch = async () => { throw Error('offline'); };
  await nav(); assert.equal(states.get(1), 'icons/icon16.png');
  globalThis.fetch = async () => new Response('bad', { status: 500 });
  await nav(); assert.equal(states.get(1), 'icons/icon16.png');
 });
 await test('internal URLs and subframes do not issue requests', async () => {
  globalThis.fetch = async () => { assert.fail('unexpected request'); };
  await nav('chrome://extensions'); await nav('https://frame.example/', 2);
  assert.equal(states.get(1), 'icons/icon16.png');
 });
 await test('navigation cancels old requests and ignores late responses', async () => {
  let resolveOld; let oldSignal;
  const started = new Promise(resolve => {
   globalThis.fetch = async (_url, options) => {
    oldSignal = options.signal; resolve();
    return new Promise(done => { resolveOld = done; });
   };
  });
  const old = nav(); await started;
  globalThis.fetch = async () => response(false);
  await nav('https://new.example/');
  assert.equal(oldSignal.aborted, true);
  resolveOld(response(true)); await old;
  assert.equal(states.get(1), 'icons/green-16.png');
 });
 await test('switching tabs, SPA and fragment events check the current URL', async () => {
  let checked;
  globalThis.fetch = async (_url, options) => { checked = JSON.parse(options.body).url; return response(true); };
  await mock.tabs.onActivated.emit({ tabId: 2 });
  for (let i = 0; i < 20 && !states.get(2)?.includes('red'); i++) await new Promise(resolve => setImmediate(resolve));
  assert.equal(checked, 'https://example.com/#part');
  assert.equal(states.get(2), 'icons/red-16.png');
  for (const name of ['onHistoryStateUpdated', 'onReferenceFragmentUpdated']) {
   await mock.webNavigation[name].emit({ tabId: 2, frameId: 0, url: 'https://example.com/new#anchor' });
   assert.equal(checked, 'https://example.com/new#anchor');
  }
 });
 await test('late tabs.get cannot override a newer navigation', async () => {
  let resolveTab;
  getTab = () => new Promise(resolve => { resolveTab = resolve; });
  await mock.tabs.onActivated.emit({ tabId: 1 });
  await new Promise(resolve => setImmediate(resolve));
  globalThis.fetch = async () => response(false);
  await nav(); resolveTab({ url: 'https://old.example/' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(states.get(1), 'icons/green-16.png');
 });
 await test('port validation and configured endpoint', async () => {
  for (const invalid of [0, 65536, 1.5, '18074', NaN]) assert.equal(validPort(invalid), false);
  assert.equal(validPort(65535), true);
  port = 19000;
  globalThis.fetch = async url => { assert.equal(url, 'http://127.0.0.1:19000/obsidian'); return response(false); };
  await nav(); port = -1; assert.equal(await getUrlIndexPort(), 18074); port = 18074;
 });
 await test('saving the port refreshes open tabs', async () => {
  mock.tabs.query = async () => [{ id: 3 }];
  getTab = async id => ({ id, url: 'https://refresh.example/' });
  port = 19001;
  let endpoint;
  globalThis.fetch = async url => { endpoint = url; return response(false); };
  await mock.storage.onChanged.emit({ localUrlIndexPort: { newValue: port } }, 'local');
  for (let i = 0; i < 20 && !states.get(3)?.includes('green'); i++) await new Promise(resolve => setImmediate(resolve));
  assert.equal(endpoint, 'http://127.0.0.1:19001/obsidian');
  assert.equal(states.get(3), 'icons/green-16.png');
  port = 18074;
 });
 await test('closing a tab cancels its pending request', async () => {
  let resolveResponse; let signal;
  const started = new Promise(resolve => {
   globalThis.fetch = async (_url, options) => {
    signal = options.signal; resolve();
    return new Promise(done => { resolveResponse = done; });
   };
  });
  const request = nav(); await started;
  await mock.tabs.onRemoved.emit(1);
  assert.equal(signal.aborted, true);
  const previous = states.get(1);
  resolveResponse(response(true)); await request;
  assert.equal(states.get(1), previous);
 });
 await test('SSE handles split CRLF events and rejects invalid responses', async () => {
  const chunks = [': keepalive\r', '\ndata: {"existed":', 'false}\r\n\r', '\n'];
  const stream = new ReadableStream({ start(controller) { for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk)); controller.close(); } });
  assert.equal(await readExisted(stream), false);
  globalThis.fetch = async () => new Response('data: {"existed":"false"}\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
  await assert.rejects(checkUrl('https://example.com', 18074), /без existed/);
  globalThis.fetch = async () => new Response('{}');
  await assert.rejects(checkUrl('https://example.com', 18074), /Content-Type/);
 });
 await test('timeout and external cancellation abort requests', async () => {
  globalThis.fetch = async (_url, { signal }) => new Promise((_resolve, reject) => {
   if (signal.aborted) reject(signal.reason);
   else signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
  await assert.rejects(checkUrl('https://example.com', 18074, { timeoutMs: 10 }), /Тайм-аут/);
  const controller = new AbortController();
  const request = checkUrl('https://example.com', 18074, { signal: controller.signal });
  controller.abort(); await assert.rejects(request, { name: 'AbortError' });
 });
} finally {
 globalThis.fetch = originalFetch;
 delete globalThis.__urlStatusBrowser;
}
