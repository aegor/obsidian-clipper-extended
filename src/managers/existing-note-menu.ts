import browser from 'webextension-polyfill';
import type { ExistingNote, NoteLookup } from '../utils/local-note-client';

export class ExistingNoteMenu {
	private panel: HTMLElement;
	private status: HTMLElement;
	private select: HTMLSelectElement;
	private selectionLabel: HTMLLabelElement;
	private confirmPanel: HTMLElement;
	private buttons: HTMLButtonElement[] = [];
	private context?: { url: string; tabId: number; lookup: NoteLookup };
	private generation = 0;
	private busy = false;

	constructor(private prepareReplacement: (tabId: number, url: string) => Promise<string>, private showClipper: () => Promise<void>) {
		this.panel = document.createElement('section');
		this.panel.id = 'existing-note-menu';
		this.panel.hidden = true;
		const title = document.createElement('strong');
		title.textContent = 'Заметка уже есть в obsidian';
		this.selectionLabel = document.createElement('label');
		this.selectionLabel.textContent = 'Выберите заметку';
		this.select = document.createElement('select');
		this.select.setAttribute('aria-label', 'Выберите заметку');
		this.selectionLabel.append(this.select);
		this.panel.append(title, this.selectionLabel);
		for (const [label, operation] of [['открыть в obsidian', 'open'], ['удалить и заменить', 'replace'], ['удалить', 'delete']] as const) {
			const button = document.createElement('button');
			button.type = 'button';
			button.textContent = label;
			button.dataset.operation = operation;
			button.addEventListener('click', () => {
				if (operation === 'delete') this.confirmPanel.hidden = false;
				else void this.run(operation);
			});
			this.buttons.push(button);
			this.panel.append(button);
		}
		// Native confirm dialogs may be suppressed in extension popups, so confirmation is inline.
		this.confirmPanel = document.createElement('div');
		this.confirmPanel.className = 'existing-note-confirm';
		this.confirmPanel.hidden = true;
		const question = document.createElement('p');
		question.textContent = 'вы уверены?';
		const yes = document.createElement('button');
		yes.type = 'button'; yes.textContent = 'Да, удалить';
		yes.addEventListener('click', () => { void this.run('delete'); });
		const cancel = document.createElement('button');
		cancel.type = 'button'; cancel.textContent = 'Отмена';
		cancel.addEventListener('click', () => { this.confirmPanel.hidden = true; });
		this.buttons.push(yes, cancel);
		this.confirmPanel.append(question, yes, cancel);
		this.status = document.createElement('p');
		this.status.setAttribute('role', 'status');
		this.status.setAttribute('aria-live', 'polite');
		this.panel.append(this.confirmPanel, this.status);
		document.body.append(this.panel);
		this.select.addEventListener('change', () => { this.confirmPanel.hidden = true; this.status.textContent = ''; });
	}

	get active(): boolean { return !!this.context; }

	reset(): void {
		this.generation++;
		this.context = undefined;
		this.panel.hidden = true;
		this.confirmPanel.hidden = true;
		document.body.classList.remove('has-existing-note', 'checking-existing-note');
	}

	async inspect(url: string, tabId: number): Promise<boolean> {
		if (this.busy && this.context?.url === url && this.context.tabId === tabId) return true;
		this.reset();
		const generation = this.generation;
		document.body.classList.add('checking-existing-note');
		try {
			const result = await browser.runtime.sendMessage({ action: 'localNoteLookup', url }) as NoteLookup;
			if (generation !== this.generation) return true;
			if (!result?.existed) return false;
			this.context = { url, tabId, lookup: result };
			this.panel.hidden = false;
			document.body.classList.add('has-existing-note');
			this.select.replaceChildren();
			for (const note of result.notes) {
				const option = document.createElement('option');
				option.value = note.path; option.textContent = note.path;
				this.select.append(option);
			}
			// Multiple matches require an explicit choice; never delete an arbitrary note.
			if (result.notes.length > 1) {
				const placeholder = document.createElement('option');
				placeholder.value = ''; placeholder.textContent = 'Выберите заметку…';
				this.select.prepend(placeholder); this.select.value = '';
			}
			this.selectionLabel.hidden = result.notes.length <= 1;
			this.status.textContent = result.error || '';
			this.setBusy(false);
			return true;
		} catch { return false; }
		finally { if (generation === this.generation) document.body.classList.remove('checking-existing-note'); }
	}

	private setBusy(value: boolean): void {
		this.busy = value;
		const unavailable = !this.context?.lookup.token || !this.context.lookup.notes.length;
		for (const button of this.buttons) button.disabled = value || unavailable;
		this.select.disabled = value;
	}

	private async run(operation: 'open' | 'delete' | 'replace'): Promise<void> {
		if (this.busy || !this.context) return;
		const context = this.context;
		const note: ExistingNote | undefined = context.lookup.notes.find(note => note.path === this.select.value);
		if (!note) { this.status.textContent = 'Выберите заметку.'; return; }
		const generation = this.generation;
		this.confirmPanel.hidden = true;
		this.setBusy(true);
		this.status.textContent = operation === 'replace' ? 'Подготовка нового содержимого…' : 'Выполняется…';
		try {
			const content = operation === 'replace' ? await this.prepareReplacement(context.tabId, context.url) : undefined;
			if (generation !== this.generation) return;
			const result = await browser.runtime.sendMessage({ action: 'localNoteAction', operation, url: context.url,
				port: context.lookup.port, token: context.lookup.token, note, content }) as { success?: boolean; error?: string; warning?: string; openUrl?: string };
			if (generation !== this.generation) return;
			if (!result?.success) throw new Error(result?.error || 'Операция не выполнена');
			if (operation === 'open') {
				if (result.openUrl) await browser.runtime.sendMessage({ action: 'openObsidianUrl', url: result.openUrl });
				this.status.textContent = 'Заметка открыта в Obsidian.';
			} else {
				this.setBusy(false);
				const remains = await this.inspect(context.url, context.tabId);
				if (!remains) await this.showClipper();
				else this.status.textContent = result.warning || (operation === 'replace' ? 'Заметка заменена.' : 'Заметка перемещена в корзину.');
			}
		} catch (error) {
			if (generation === this.generation) this.status.textContent = error instanceof Error ? error.message : String(error);
		} finally { this.setBusy(false); }
	}
}
