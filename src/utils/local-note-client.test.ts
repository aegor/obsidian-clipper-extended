import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import browser from 'webextension-polyfill';
import { initializeLocalNoteBridge, lookupNotes } from './local-note-client';
import { checkUrl } from './local-url-sse';
import { refreshLocalUrlStatus } from './local-url-status';

vi.mock('./local-url-status', () => ({ getUrlIndexPort: async () => 18074, validPort: (p: number) => Number.isInteger(p) && p > 0 && p <= 65535, refreshLocalUrlStatus: vi.fn().mockResolvedValue(undefined) }));
vi.mock('./local-url-sse', () => ({ checkUrl: vi.fn() }));
const fetchMock = vi.fn();
beforeEach(() => { vi.stubGlobal('fetch', fetchMock); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.clearAllMocks(); });

function bridge() {
 let listener: any;
 vi.spyOn(browser.runtime.onMessage, 'addListener').mockImplementation((callback: any) => { listener = callback; });
 initializeLocalNoteBridge();
 return listener;
}

describe('Local note bridge', () => {
 it('loads notes on the configured endpoint and preserves the endpoint for subsequent actions', async () => {
  fetchMock.mockResolvedValue(new Response(JSON.stringify({ existed: true, notes: [{ path: 'a.md', revision: 'r' }], token: 't' })));
  expect(await lookupNotes('https://a.test')).toEqual(expect.objectContaining({ existed: true, port: 18074, token: 't' }));
  expect(fetchMock.mock.calls[0][0]).toBe('http://127.0.0.1:18074/obsidian/notes');
 });
 it('uses old SSE protocol to keep known duplicates blocked until plugin update', async () => {
  fetchMock.mockResolvedValue(new Response('', { status: 404 }));
  vi.mocked(checkUrl).mockResolvedValue(true);
  const result = await lookupNotes('https://a.test');
  expect(result.existed).toBe(true); expect(result.notes).toEqual([]); expect(result.error).toContain('1.1.0');
 });
 it('rejects webpage content script requests before reaching the server', async () => {
  const listener = bridge();
  const result = await listener({ action: 'localNoteAction', operation: 'delete' }, { url: 'https://evil.test' });
  expect(result.error).toBeTruthy(); expect(fetchMock).not.toHaveBeenCalled();
 });
 it('passes token and revision to the captured server and refreshes icons after mutation', async () => {
  fetchMock.mockResolvedValue(new Response(JSON.stringify({ success: true })));
  const listener = bridge();
  const result = await listener({ action: 'localNoteAction', operation: 'delete', port: 18075, url: 'https://a.test', token: 'secret', note: { path: 'a.md', revision: 'rev' } }, { url: browser.runtime.getURL('popup.html') });
  expect(result.success).toBe(true);
  const [endpoint, options] = fetchMock.mock.calls[0];
  expect(endpoint).toBe('http://127.0.0.1:18075/obsidian/delete');
  expect(options.headers.Authorization).toBe('Bearer secret');
  expect(JSON.parse(options.body)).toEqual({ url: 'https://a.test', path: 'a.md', revision: 'rev' });
  expect(refreshLocalUrlStatus).toHaveBeenCalledOnce();
 });
 it('does not refresh icons or report success on failed mutation', async () => {
  fetchMock.mockResolvedValue(new Response(JSON.stringify({ error: 'Заметка изменилась' }), { status: 400 }));
  const result = await bridge()({ action: 'localNoteAction', operation: 'replace', port: 18074, token: 't' }, { url: browser.runtime.getURL('popup.html') });
  expect(result.error).toBe('Заметка изменилась'); expect(refreshLocalUrlStatus).not.toHaveBeenCalled();
 });
});
