import { browser, expect } from '@wdio/globals';
import { pluginId, reloadPlugin } from './load';

describe(`${pluginId} smoke test`, function () {
	it('is enabled and reloads with no console errors', async function () {
		const state = await reloadPlugin(pluginId);
		expect(state).toEqual({ enabled: true, reloaded: true, errors: [] });
	});

	it('opens the Prompt Bench modal, fills variables live without losing focus, and updates tokens and linter', async function () {
		await browser.executeObsidian(async ({ app }) => {
			const file = app.vault.getAbstractFileByPath('Code Review Prompt.md');
			if (file && 'extension' in file) {
				await app.workspace.getLeaf(false).openFile(file as import('obsidian').TFile);
			}
		});

		await browser.executeObsidianCommand(`${pluginId}:open-prompt-bench`);
		await browser.waitUntil(
			async () => browser.execute(() => document.querySelector('.apb-workbench-root') !== null),
			{ timeout: 10000, timeoutMsg: 'Prompt Bench modal did not open' },
		);

		const initial = await browser.execute(() => {
			const root = document.querySelector('.apb-workbench-root');
			const inputs = root?.querySelectorAll('input.apb-var-input') ?? [];
			const preview = root?.querySelector('.apb-preview-pre')?.textContent ?? '';
			const tokenBadge = root?.querySelector('.apb-token-badge')?.textContent ?? '';
			return {
				inputCount: inputs.length,
				hasRepo: preview.includes('auth-service'),
				hasTokens: tokenBadge.includes('Tokens:'),
			};
		});

		expect(initial.inputCount).toBe(3);
		expect(initial.hasRepo).toBe(true);
		expect(initial.hasTokens).toBe(true);

		// Verify live variable editing preserves focus and updates preview + secret leak linter
		const liveEdit = await browser.execute(() => {
			const input = document.querySelector('input.apb-var-input[data-apb-var="repo"]') as HTMLInputElement | null;
			if (!input) return { focused: false, updated: false, secretFlagged: false };
			input.focus();
			input.value = 'payments-gateway';
			input.dispatchEvent(new Event('input', { bubbles: true }));
			const focused = document.activeElement === input;
			const updated = (document.querySelector('.apb-preview-pre')?.textContent ?? '').includes('payments-gateway');

			input.value = 'AKIAIOSFODNN7EXAMPLE';
			input.dispatchEvent(new Event('input', { bubbles: true }));
			const secretFlagged = (document.querySelector('.apb-lint-container')?.textContent ?? '').includes('secret-leak');

			input.value = 'payments-gateway';
			input.dispatchEvent(new Event('input', { bubbles: true }));
			return { focused, updated, secretFlagged };
		});

		expect(liveEdit).toEqual({ focused: true, updated: true, secretFlagged: true });

		await browser.executeObsidian(({ app }) => {
			const p = (app as unknown as { plugins: { plugins: Record<string, { closeActiveModal?: () => void }> } }).plugins
				.plugins['agent-prompt-bench'];
			p?.closeActiveModal?.();
		});
	});

	it('opens the real Settings tab with no console errors and opens the interactive What pro adds modal', async function () {
		const result = await browser.executeObsidian(async ({ app }, id) => {
			const errs: string[] = [];
			const original = console.error;
			console.error = (...args: unknown[]) => {
				errs.push(args.map(String).join(' '));
				original(...args);
			};
			const setting = (app as unknown as { setting: { open(): void; openTabById(tabId: string): void; close(): void } }).setting;
			(app.vault as unknown as { setConfig(k: string, v: unknown): void }).setConfig('settingsPopoutWindow', false);
			try {
				setting.open();
				setting.openTabById(id);
				await new Promise((r) => setTimeout(r, 500));
				const names = [...document.querySelectorAll('.modal-container .setting-item-name')].map((e) => e.textContent ?? '');
				return {
					errs,
					hasDefaultTarget: names.includes('Default copy target'),
					hasSectionCeiling: names.includes('Section token ceiling'),
					hasSnapshotsFolder: names.includes('Snapshots folder'),
					hasWhatPro: names.includes('What pro adds'),
				};
			} finally {
				setting.close();
				console.error = original;
			}
		}, pluginId);

		expect(result).toEqual({
			errs: [],
			hasDefaultTarget: true,
			hasSectionCeiling: true,
			hasSnapshotsFolder: true,
			hasWhatPro: true,
		});

		await browser.executeObsidianCommand(`${pluginId}:open-what-pro`);
		await browser.waitUntil(
			async () => browser.execute(() => document.querySelector('.apb-what-pro-modal') !== null),
			{ timeout: 10000, timeoutMsg: 'What pro adds modal did not open' },
		);

		await browser.executeObsidian(({ app }) => {
			const p = (app as unknown as { plugins: { plugins: Record<string, { closeActiveModal?: () => void }> } }).plugins
				.plugins['agent-prompt-bench'];
			p?.closeActiveModal?.();
		});
	});
});
