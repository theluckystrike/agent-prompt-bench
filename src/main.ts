import { Notice, Plugin, TFile, normalizePath, type Modal } from 'obsidian';
import type { SponsorsManager } from './license/index';
import { createGitHubSponsors } from './license/github-obsidian';
import {
	buildSnapshotMarkdown,
	formatForTarget,
	lintPrompt,
	nextSnapshotVersion,
	normalizeFolderPath,
	parsePromptNote,
	renderPrompt,
	sanitizePromptId,
} from './prompt-core';
import { bindPro, isPro, onProChange, resetPro, showProNotice, SPONSORS } from './pro';
import {
	AgentPromptBenchSettingTab,
	DEFAULT_SETTINGS,
	normalizeSettings,
	type AgentPromptBenchSettings,
} from './settings';
import { WhatProModal } from './what-pro';
import { PromptBenchModal, type SnapshotRecord, type WorkbenchTab } from './workbench-modal';

const PRO_SETTING_KEYS: ReadonlySet<string> = new Set([
	'snapshotsFolder',
	'matrixExportFolder',
	'defaultRequiredHeadings',
	'defaultForbiddenPatterns',
	'defaultRequiredJsonKeys',
	'defaultAssertionMaxTokens',
	'forbidSecretsInAssertions',
]);

export default class AgentPromptBenchPlugin extends Plugin {
	settings: AgentPromptBenchSettings = { ...DEFAULT_SETTINGS };
	pro: SponsorsManager | null = null;
	private settingTab: AgentPromptBenchSettingTab | null = null;
	private activeModal: Modal | null = null;

	async onload(): Promise<void> {
		await this.loadSettings();

		this.pro = createGitHubSponsors(this.app, this.manifest.id, SPONSORS, this);
		bindPro(this.pro, () => this.openWhatPro());
		this.register(
			onProChange(() => {
				this.settingTab?.update();
			}),
		);
		this.pro.init();
		this.app.workspace.onLayoutReady(() => {
			void this.pro?.refresh();
		});

		this.addRibbonIcon('terminal', 'Open agent prompt bench', () => {
			this.openWorkbench('workbench');
		});

		this.addCommand({
			id: 'open-prompt-bench',
			name: 'Open prompt workbench for current note',
			callback: () => {
				this.openWorkbench('workbench');
			},
		});

		this.addCommand({
			id: 'copy-rendered-prompt',
			name: 'Copy rendered prompt from current note',
			callback: () => {
				void this.copyActivePromptQuick();
			},
		});

		this.addCommand({
			id: 'save-prompt-snapshot',
			name: 'Save prompt version snapshot',
			callback: () => {
				void this.saveSnapshotFromActiveNote();
			},
		});

		this.addCommand({
			id: 'open-prompt-diff',
			name: 'Compare prompt version snapshots',
			callback: () => {
				this.openWorkbench('snapshots');
			},
		});

		this.addCommand({
			id: 'open-prompt-assertions',
			name: 'Run local prompt assertions',
			callback: () => {
				this.openWorkbench('assertions');
			},
		});

		this.addCommand({
			id: 'export-prompt-matrix',
			name: 'Export prompt variant matrix',
			callback: () => {
				this.openWorkbench('matrix');
			},
		});

		this.addCommand({
			id: 'open-what-pro',
			name: 'See what pro adds',
			callback: () => {
				this.openWhatPro();
			},
		});

		this.settingTab = new AgentPromptBenchSettingTab(this.app, this);
		this.addSettingTab(this.settingTab);
	}

	onunload(): void {
		this.closeActiveModal();
		resetPro();
	}

	async loadSettings(): Promise<void> {
		const raw = (await this.loadData()) as Partial<AgentPromptBenchSettings> | null;
		this.settings = normalizeSettings(raw);
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
	}

	async updateSetting(key: string, value: unknown): Promise<boolean> {
		if (PRO_SETTING_KEYS.has(key) && !isPro()) {
			showProNotice('Pro workbench settings');
			return false;
		}
		const merged = {
			...this.settings,
			[key]: value,
		} as Partial<AgentPromptBenchSettings>;
		this.settings = normalizeSettings(merged);
		await this.saveSettings();
		return true;
	}

	closeActiveModal(): void {
		if (this.activeModal) {
			this.activeModal.close();
			this.activeModal = null;
		}
	}

	openWhatPro(): void {
		this.closeActiveModal();
		const modal = new WhatProModal(this.app);
		this.activeModal = modal;
		modal.open();
	}

	openWorkbench(initialTab: WorkbenchTab = 'workbench'): void {
		const file = this.app.workspace.getActiveFile();
		if (!file || file.extension !== 'md') {
			new Notice('Open a Markdown prompt note first.');
			return;
		}
		void this.openWorkbenchForFile(file, initialTab);
	}

	async openWorkbenchForFile(file: TFile, initialTab: WorkbenchTab = 'workbench'): Promise<void> {
		const markdown = await this.app.vault.read(file);
		this.closeActiveModal();
		const modal = new PromptBenchModal(this.app, this, file, markdown, initialTab);
		this.activeModal = modal;
		modal.open();
	}

	async copyActivePromptQuick(): Promise<void> {
		const file = this.app.workspace.getActiveFile();
		if (!file || file.extension !== 'md') {
			new Notice('Open a Markdown prompt note first.');
			return;
		}
		const markdown = await this.app.vault.read(file);
		const parsed = parsePromptNote(markdown, file.basename);
		const resolvedDefaults: Record<string, string> = {};
		for (const v of parsed.variables) {
			if (v.defaultValue) {
				resolvedDefaults[v.name] = v.defaultValue;
			}
		}
		const renderRes = renderPrompt(parsed.body, resolvedDefaults, { useDefaults: false });
		const findings = lintPrompt(renderRes.rendered, {
			maxSectionTokens: this.settings.maxSectionTokens,
			maxTotalTokens: this.settings.maxTotalTokens,
			unresolvedOccurrences: renderRes.unresolvedOccurrences,
		});
		const secretCount = findings.filter((f) => f.code === 'secret-leak').length;
		if (secretCount > 0 && this.settings.blockCopyOnSecretLeak) {
			new Notice(`Copy blocked: ${secretCount} potential secret leak(s) detected.`);
			return;
		}
		const target = parsed.defaultTarget ?? this.settings.defaultTarget;
		const formatted = formatForTarget(renderRes.rendered, target, parsed.promptId);
		try {
			await navigator.clipboard.writeText(formatted);
			const suffix =
				renderRes.unresolved.length > 0
					? ` (${renderRes.unresolved.length} unresolved variable${renderRes.unresolved.length === 1 ? '' : 's'})`
					: '';
			new Notice(`Copied rendered prompt "${parsed.promptId}"${suffix}.`);
		} catch {
			new Notice('Could not access clipboard.');
		}
	}

	async saveSnapshotFromActiveNote(): Promise<void> {
		if (!isPro()) {
			showProNotice('Prompt version snapshots');
			return;
		}
		const file = this.app.workspace.getActiveFile();
		if (!file || file.extension !== 'md') {
			new Notice('Open a Markdown prompt note first.');
			return;
		}
		const markdown = await this.app.vault.read(file);
		await this.saveSnapshotForFile(file, markdown, '');
	}

	private async ensureFolder(folderPath: string): Promise<void> {
		const normalized = normalizePath(normalizeFolderPath(folderPath));
		if (!normalized) return;
		const parts = normalized.split('/');
		let current = '';
		for (const part of parts) {
			current = current ? `${current}/${part}` : part;
			if (!this.app.vault.getAbstractFileByPath(current)) {
				await this.app.vault.createFolder(current);
			}
		}
	}

	async listSnapshots(promptId: string): Promise<SnapshotRecord[]> {
		const safeId = sanitizePromptId(promptId);
		const folderPrefix = normalizePath(`${normalizeFolderPath(this.settings.snapshotsFolder)}/${safeId}`);
		const files = this.app.vault
			.getMarkdownFiles()
			.filter((f) => f.parent?.path === folderPrefix && /^v\d+$/i.test(f.basename));

		files.sort((a, b) => {
			const numA = Number(a.basename.slice(1));
			const numB = Number(b.basename.slice(1));
			return numA - numB;
		});

		const records: SnapshotRecord[] = [];
		for (const f of files) {
			const content = await this.app.vault.read(f);
			records.push({ version: f.basename.toLowerCase(), path: f.path, content });
		}
		return records;
	}

	async saveSnapshotForFile(
		file: TFile,
		markdown: string,
		note: string,
	): Promise<{ readonly version: string; readonly path: string } | null> {
		if (!isPro()) {
			showProNotice('Prompt version snapshots');
			return null;
		}
		const parsed = parsePromptNote(markdown, file.basename);
		const existing = await this.listSnapshots(parsed.promptId);
		const folderPath = normalizePath(
			`${normalizeFolderPath(this.settings.snapshotsFolder)}/${sanitizePromptId(parsed.promptId)}`,
		);
		await this.ensureFolder(folderPath);
		let version = nextSnapshotVersion(existing.map((s) => s.version));
		let targetPath = normalizePath(`${folderPath}/${version}.md`);
		while (this.app.vault.getAbstractFileByPath(targetPath)) {
			version = nextSnapshotVersion([version]);
			targetPath = normalizePath(`${folderPath}/${version}.md`);
		}
		const content = buildSnapshotMarkdown(
			parsed.promptId,
			version,
			markdown,
			new Date().toISOString(),
			note,
		);
		try {
			await this.app.vault.create(targetPath, content);
			new Notice(`Saved prompt snapshot ${version} to ${targetPath}.`);
			return { version, path: targetPath };
		} catch {
			new Notice('Could not save prompt snapshot to the vault.');
			return null;
		}
	}

	async writeMatrixExportFile(promptId: string, ext: 'json' | 'md', payload: string): Promise<string> {
		const folder = normalizePath(normalizeFolderPath(this.settings.matrixExportFolder));
		await this.ensureFolder(folder);
		const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
		const base = `${folder}/${sanitizePromptId(promptId)}-matrix-${stamp}`;
		let filePath = normalizePath(`${base}.${ext}`);
		let suffix = 2;
		while (this.app.vault.getAbstractFileByPath(filePath)) {
			filePath = normalizePath(`${base}-${suffix}.${ext}`);
			suffix += 1;
		}
		await this.app.vault.create(filePath, payload);
		return filePath;
	}
}

export const NOTEMODS_TIER2_META = { cutoff: '2026-12-04T00:00:00Z', oneTimeTier: 690565, monthlyTier: 690564, oneTimeUsd: 29, monthlyUsd: 9 };
