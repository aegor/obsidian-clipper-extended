import browser from 'webextension-polyfill';
import { getUrlIndexPort, validPort, refreshLocalUrlStatus } from './local-url-status';
import { checkUrl } from './local-url-sse';

export interface ExistingNote { path: string; name: string; revision: string }
export interface NoteLookup {
	existed: boolean;
	notes: ExistingNote[];
	vault?: string;
	token?: string;
	port: number;
	error?: string;
}

async function request(port: number, route: string, body: unknown, token?: string): Promise<any> {
	if (!validPort(port)) throw new Error('Некорректный порт сервера');
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), 15000);
	try {
		const response = await fetch(`http://127.0.0.1:${port}/obsidian/${route}`, {
			method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
			body: JSON.stringify(body), signal: controller.signal, credentials: 'omit', cache: 'no-store', redirect: 'error',
		});
		if (response.status === 404 || response.status === 501) throw new Error('Обновите плагин Local URL Index в Obsidian до версии 1.1.0.');
		const result = await response.json();
		if (!response.ok || result.error) throw new Error(result.error || `HTTP ${response.status}`);
		return result;
	} catch (error) {
		if (controller.signal.aborted) throw new Error('Сервер не ответил вовремя. Проверьте заметку в Obsidian перед повторным действием.');
		throw error;
	} finally { clearTimeout(timer); }
}

export async function lookupNotes(url: string): Promise<NoteLookup> {
	const port = await getUrlIndexPort();
	try {
		const result = await request(port, 'notes', { url });
		if (typeof result.existed !== 'boolean' || !Array.isArray(result.notes) || typeof result.token !== 'string') throw new Error('Некорректный ответ плагина Obsidian');
		return { ...result, port };
	} catch (error) {
		// Old plugin versions still support the original SSE check. Never show Add for a known duplicate.
		const existed = await checkUrl(url, port);
		return { existed, notes: [], port, error: error instanceof Error ? error.message : String(error) };
	}
}

export function initializeLocalNoteBridge(): void {
	browser.runtime.onMessage.addListener((message: any, sender) => {
		if (!['localNoteLookup', 'localNoteAction'].includes(message?.action)) return undefined;
		// Only extension UI pages can request actions, never webpage content scripts.
		if (!sender.url?.startsWith(browser.runtime.getURL(''))) return Promise.resolve({ error: 'Недопустимый источник запроса' });
		return (async () => {
			try {
				if (message.action === 'localNoteLookup') return await lookupNotes(message.url);
				if (!['open', 'delete', 'replace'].includes(message.operation)) throw new Error('Неизвестное действие');
				if (typeof message.token !== 'string' || !message.token) throw new Error('Откройте меню заметки заново');
				const result = await request(message.port, message.operation, {
					url: message.url, path: message.note?.path, revision: message.note?.revision, content: message.content,
				}, message.token);
				if (message.operation !== 'open') void refreshLocalUrlStatus();
				return result;
			} catch (error) { return { error: error instanceof Error ? error.message : String(error) }; }
		})();
	});
}
