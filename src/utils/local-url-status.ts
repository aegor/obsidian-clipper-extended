import browser from 'webextension-polyfill';
import { checkUrl } from './local-url-sse';

export const DEFAULT_URL_INDEX_PORT = 18074;
export const URL_INDEX_PORT_KEY = 'localUrlIndexPort';

export function validPort(port: unknown): port is number {
	return typeof port === 'number' && Number.isInteger(port) && port >= 1 && port <= 65535;
}

export async function getUrlIndexPort(): Promise<number> {
	const data = await browser.storage.local.get(URL_INDEX_PORT_KEY);
	return validPort(data[URL_INDEX_PORT_KEY]) ? data[URL_INDEX_PORT_KEY] : DEFAULT_URL_INDEX_PORT;
}

export let refreshLocalUrlStatus: () => Promise<void> = async () => {};

export function initializeLocalUrlStatus(): void {
	const pending = new Map<number, AbortController>();
	const setState = async (tabId: number, color: 'blue' | 'green' | 'red', title: string) => {
		const path: Record<number, string> = {};
		for (const size of [16, 48, 128]) {
			path[size] = color === 'blue' ? `icons/icon${size}.png` : `icons/${color}-${size}.png`;
		}
		await Promise.all([
			browser.action.setIcon({ tabId, path }),
			browser.action.setTitle({ tabId, title: `obsidian-clipper-extended: ${title}` }),
		]);
	};
	const navigate = async ({ tabId, frameId, url }: { tabId: number; frameId: number; url?: string }) => {
		if (frameId !== 0 || tabId < 0) return;
		pending.get(tabId)?.abort();
		const controller = new AbortController();
		pending.set(tabId, controller);
		const current = () => pending.get(tabId) === controller;
		try {
			await setState(tabId, 'blue', 'проверка страницы…');
			if (!current()) return;
			if (url === undefined) {
				url = (await browser.tabs.get(tabId)).url;
				if (!current()) return;
			}
			if (!url || !/^https?:\/\//i.test(url)) {
				await setState(tabId, 'blue', 'проверяются только HTTP/HTTPS-страницы');
				return;
			}
			const port = await getUrlIndexPort();
			if (!current()) return;
			const existed = await checkUrl(url, port, { signal: controller.signal });
			if (current()) await setState(tabId, existed ? 'red' : 'green', existed ? 'страница уже существует' : 'страница не найдена');
		} catch (error) {
			if (current()) await setState(tabId, 'blue', `не удалось проверить — ${error instanceof Error ? error.message : String(error)}`).catch(() => {});
		} finally {
			if (current()) pending.delete(tabId);
		}
	};
	const refresh = async () => {
		try {
			const tabs = await browser.tabs.query({});
			await Promise.all(tabs.filter(tab => tab.id !== undefined).map(tab => navigate({ tabId: tab.id!, frameId: 0 })));
		} catch { /* Browser may be shutting down. */ }
	};
	refreshLocalUrlStatus = refresh;
	browser.webNavigation.onCommitted.addListener(navigate);
	browser.webNavigation.onHistoryStateUpdated.addListener(navigate);
	browser.webNavigation.onReferenceFragmentUpdated.addListener(navigate);
	browser.tabs.onActivated.addListener(({ tabId }) => { void navigate({ tabId, frameId: 0 }); });
	browser.tabs.onRemoved.addListener(tabId => {
		pending.get(tabId)?.abort();
		pending.delete(tabId);
	});
	browser.storage.onChanged.addListener((changes, area) => {
		if (area === 'local' && changes[URL_INDEX_PORT_KEY]) void refresh();
	});
	void refresh();
}
