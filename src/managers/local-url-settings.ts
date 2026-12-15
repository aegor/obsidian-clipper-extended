import browser from 'webextension-polyfill';
import { getUrlIndexPort, URL_INDEX_PORT_KEY, validPort } from '../utils/local-url-status';

export async function initializeLocalUrlSettings(): Promise<void> {
	const input = document.getElementById('local-url-index-port') as HTMLInputElement | null;
	const button = document.getElementById('save-local-url-index-port') as HTMLButtonElement | null;
	const status = document.getElementById('local-url-index-status');
	if (!input || !button || !status) return;
	try {
		input.value = String(await getUrlIndexPort());
	} catch {
		status.textContent = 'Не удалось загрузить порт.';
	}
	button.addEventListener('click', async () => {
		const port = Number(input.value);
		if (!validPort(port)) {
			status.textContent = 'Введите целое число от 1 до 65535.';
			return;
		}
		button.disabled = true;
		try {
			await browser.storage.local.set({ [URL_INDEX_PORT_KEY]: port });
			status.textContent = 'Порт сохранён. Страницы проверяются заново.';
		} catch {
			status.textContent = 'Не удалось сохранить порт.';
		} finally {
			button.disabled = false;
		}
	});
}
