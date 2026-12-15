// @vitest-environment jsdom
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import browser from 'webextension-polyfill';
import { ExistingNoteMenu } from './existing-note-menu';

const note = { path: 'Clips/Page.md', name: 'Page', revision: 'revision-1' };
const found = { existed: true, notes: [note], port: 18074, token: 'test-token', vault: 'Test' };
const url = 'https://example.com/page';
const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
const button = (operation: string) => document.querySelector<HTMLButtonElement>(`[data-operation="${operation}"]`)!;

beforeEach(() => { document.body.innerHTML = '<div id="popup-header"></div><div class="clipper"></div>'; document.body.className = ''; });
afterEach(() => vi.restoreAllMocks());

describe('Existing note menu', () => {
 it('replaces clipping controls with bold title and three actions', async () => {
  vi.spyOn(browser.runtime, 'sendMessage').mockResolvedValue(found);
  const menu = new ExistingNoteMenu(vi.fn(), vi.fn());
  expect(await menu.inspect(url, 1)).toBe(true);
  expect(document.body.classList.contains('has-existing-note')).toBe(true);
  expect(document.querySelector('#existing-note-menu strong')?.textContent).toBe('Заметка уже есть в obsidian');
  expect(Array.from(document.querySelectorAll('[data-operation]')).map(el => el.textContent)).toEqual(['открыть в obsidian', 'удалить и заменить', 'удалить']);
 });
 it('does not delete until inline confirmation; cancellation does nothing', async () => {
  const send = vi.spyOn(browser.runtime, 'sendMessage').mockResolvedValue(found);
  const menu = new ExistingNoteMenu(vi.fn(), vi.fn());
  await menu.inspect(url, 1);
  button('delete').click();
  const panel = document.querySelector<HTMLElement>('.existing-note-confirm')!;
  expect(panel.hidden).toBe(false);
  expect(panel.querySelector('p')?.textContent).toBe('вы уверены?');
  panel.querySelectorAll('button')[1].click();
  expect(panel.hidden).toBe(true);
  expect(send).toHaveBeenCalledTimes(1);
 });
 it('deletes the selected note only, then restores clipping after last match disappears', async () => {
  const send = vi.spyOn(browser.runtime, 'sendMessage')
   .mockResolvedValueOnce(found).mockResolvedValueOnce({ success: true })
   .mockResolvedValueOnce({ ...found, existed: false, notes: [] });
  const restore = vi.fn();
  const menu = new ExistingNoteMenu(vi.fn(), restore);
  await menu.inspect(url, 1); button('delete').click();
  document.querySelector<HTMLButtonElement>('.existing-note-confirm button')!.click();
  await settle();
  expect(send).toHaveBeenNthCalledWith(2, expect.objectContaining({ action: 'localNoteAction', operation: 'delete', note, url }));
  expect(restore).toHaveBeenCalledOnce();
  expect(menu.active).toBe(false);
 });
 it('prepares replacement before mutation and keeps old note on extraction error', async () => {
  const send = vi.spyOn(browser.runtime, 'sendMessage').mockResolvedValue(found);
  const prepare = vi.fn().mockRejectedValue(new Error('Extraction failed'));
  const menu = new ExistingNoteMenu(prepare, vi.fn());
  await menu.inspect(url, 1); button('replace').click(); await settle();
  expect(prepare).toHaveBeenCalledWith(1, url);
  expect(send).toHaveBeenCalledTimes(1);
  expect(menu.active).toBe(true);
  expect(document.querySelector('[role="status"]')?.textContent).toContain('Extraction failed');
 });
 it('sends prepared text and revision for replacement, with double-click protection', async () => {
  const send = vi.spyOn(browser.runtime, 'sendMessage').mockResolvedValueOnce(found)
   .mockResolvedValueOnce({ success: true }).mockResolvedValue(found);
  const prepare = vi.fn().mockResolvedValue('new page content');
  const menu = new ExistingNoteMenu(prepare, vi.fn());
  await menu.inspect(url, 1); button('replace').click(); button('replace').click(); await settle();
  expect(prepare).toHaveBeenCalledOnce();
  expect(send).toHaveBeenNthCalledWith(2, expect.objectContaining({ operation: 'replace', note, content: 'new page content', token: 'test-token' }));
 });
 it('opens the exact note in Obsidian and foregrounds its URI', async () => {
  const send = vi.spyOn(browser.runtime, 'sendMessage').mockResolvedValueOnce(found)
   .mockResolvedValueOnce({ success: true, openUrl: 'obsidian://open?vault=Test&file=Clips%2FPage.md' }).mockResolvedValue({});
  const menu = new ExistingNoteMenu(vi.fn(), vi.fn());
  await menu.inspect(url, 1); button('open').click(); await settle();
  expect(send).toHaveBeenNthCalledWith(2, expect.objectContaining({ operation: 'open', note }));
  expect(send).toHaveBeenNthCalledWith(3, { action: 'openObsidianUrl', url: 'obsidian://open?vault=Test&file=Clips%2FPage.md' });
 });
 it('requires explicit selection when multiple notes match', async () => {
  const send = vi.spyOn(browser.runtime, 'sendMessage').mockResolvedValue({ ...found, notes: [note, { ...note, path: 'Other.md' }] });
  const menu = new ExistingNoteMenu(vi.fn(), vi.fn());
  await menu.inspect(url, 1); button('replace').click(); await settle();
  expect(send).toHaveBeenCalledTimes(1);
  expect(document.querySelector('[role="status"]')?.textContent).toBe('Выберите заметку.');
 });
 it('keeps the existing-note screen with disabled actions for an old plugin', async () => {
  vi.spyOn(browser.runtime, 'sendMessage').mockResolvedValue({ existed: true, notes: [], port: 18074, error: 'Обновите плагин' });
  const menu = new ExistingNoteMenu(vi.fn(), vi.fn());
  expect(await menu.inspect(url, 1)).toBe(true);
  expect(button('delete').disabled).toBe(true);
  expect(document.querySelector('[role="status"]')?.textContent).toBe('Обновите плагин');
 });
 it('ignores an old lookup after navigating to another page', async () => {
  let complete!: (value: any) => void;
  vi.spyOn(browser.runtime, 'sendMessage').mockImplementationOnce(() => new Promise(resolve => { complete = resolve; })).mockResolvedValue({ existed: false });
  const menu = new ExistingNoteMenu(vi.fn(), vi.fn());
  const old = menu.inspect(url, 1);
  await menu.inspect('https://new.example/', 2);
  complete(found); await old;
  expect(menu.active).toBe(false);
 });
 it('does not mutate if navigation occurs while replacement is being prepared', async () => {
  const send = vi.spyOn(browser.runtime, 'sendMessage').mockResolvedValueOnce(found).mockResolvedValue({ existed: false });
  let complete!: (text: string) => void;
  const menu = new ExistingNoteMenu(() => new Promise(resolve => { complete = resolve; }), vi.fn());
  await menu.inspect(url, 1); button('replace').click();
  await menu.inspect('https://new.example/', 2);
  complete('new content'); await settle();
  expect(send.mock.calls.some(([message]: any) => message.action === 'localNoteAction')).toBe(false);
 });
});
