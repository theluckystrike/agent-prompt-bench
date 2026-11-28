// Prompt & memory-pack workbench modal: Free workbench + Pro snapshots/diff, assertions, and matrix export.
import { Modal, Notice, TFile, type App } from 'obsidian';
import {
	computeSideBySideDiff,
	estimateSectionTokens,
	estimateTokens,
	evaluateAssertions,
	exportMatrixAsJson,
	exportMatrixAsMarkdown,
	extractSnapshotBody,
	formatForTarget,
	generatePromptMatrix,
	lintPrompt,
	parsePromptNote,
	renderPrompt,
	type AssertionSpec,
	type ParsedPromptNote,
	type PromptTarget,
} from './prompt-core';
import { isPro, showProNotice } from './pro';
import { parseCommaList } from './settings';
import type AgentPromptBenchPlugin from './main';

export type WorkbenchTab = 'workbench' | 'snapshots' | 'assertions' | 'matrix';

export interface SnapshotRecord {
	readonly version: string;
	readonly path: string;
	readonly content: string;
}

const TARGET_LABELS: Record<PromptTarget, string> = {
	'claude-code': 'Claude Code',
	cursor: 'Cursor',
	codex: 'Codex',
	antigravity: 'Antigravity',
	raw: 'Raw Markdown',
};

export class PromptBenchModal extends Modal {
	private readonly plugin: AgentPromptBenchPlugin;
	private readonly sourceFile: TFile;
	private readonly sourceMarkdown: string;
	private readonly parsed: ParsedPromptNote;
	private activeTab: WorkbenchTab;
	private selectedTarget: PromptTarget;
	private varValues: Record<string, string> = {};
	private matrixInputs: Record<string, string> = {};
	private snapshots: SnapshotRecord[] = [];
	private diffLeftVersion = '';
	private diffRightVersion = 'current';
	private snapshotNote = '';
	private isClosed = false;

	// Live DOM containers in workbench tab (updated without destroying variable inputs)
	private metricsEl: HTMLElement | null = null;
	private lintEl: HTMLElement | null = null;
	private previewEl: HTMLElement | null = null;

	constructor(
		app: App,
		plugin: AgentPromptBenchPlugin,
		sourceFile: TFile,
		sourceMarkdown: string,
		initialTab: WorkbenchTab = 'workbench',
	) {
		super(app);
		this.plugin = plugin;
		this.sourceFile = sourceFile;
		this.sourceMarkdown = sourceMarkdown;
		this.parsed = parsePromptNote(sourceMarkdown, sourceFile.basename);
		this.activeTab = initialTab;
		this.selectedTarget = this.parsed.defaultTarget ?? plugin.settings.defaultTarget;

		for (const v of this.parsed.variables) {
			this.varValues[v.name] = v.defaultValue;
			const fmMatrix = this.parsed.matrix[v.name];
			this.matrixInputs[v.name] = fmMatrix && fmMatrix.length > 0 ? fmMatrix.join(', ') : v.defaultValue;
		}
	}

	onOpen(): void {
		this.isClosed = false;
		this.setTitle(`Agent Prompt Bench: ${this.parsed.title}`);
		this.modalEl.addClass('apb-workbench-modal');
		this.render();
		if (isPro()) {
			void this.loadSnapshotsAndRender();
		}
	}

	onClose(): void {
		this.isClosed = true;
		this.metricsEl = null;
		this.lintEl = null;
		this.previewEl = null;
		this.contentEl.empty();
	}

	private async loadSnapshotsAndRender(): Promise<void> {
		try {
			const loaded = await this.plugin.listSnapshots(this.parsed.promptId);
			if (this.isClosed) return;
			this.snapshots = loaded;
			if (this.snapshots.length > 0 && !this.diffLeftVersion) {
				this.diffLeftVersion = this.snapshots[this.snapshots.length - 1]!.version;
			}
			this.render();
		} catch {
			if (!this.isClosed) {
				new Notice('Could not load saved prompt snapshots.');
			}
		}
	}

	private getAssertionSpec(): AssertionSpec {
		const s = this.plugin.settings;
		const fm = this.parsed.assertions;
		return {
			requiredHeadings: fm.requiredHeadings ?? parseCommaList(s.defaultRequiredHeadings),
			forbiddenPatterns: fm.forbiddenPatterns ?? parseCommaList(s.defaultForbiddenPatterns),
			forbidSecrets: fm.forbidSecrets ?? s.forbidSecretsInAssertions,
			maxTokens: fm.maxTokens ?? s.defaultAssertionMaxTokens,
			requiredJsonKeys: fm.requiredJsonKeys ?? parseCommaList(s.defaultRequiredJsonKeys),
		};
	}

	private getRenderedState() {
		const renderRes = renderPrompt(this.parsed.body, this.varValues, {
			stripFrontmatter: false,
			useDefaults: false,
		});
		const tokenEst = estimateTokens(renderRes.rendered);
		const sections = estimateSectionTokens(renderRes.rendered);
		const findings = lintPrompt(renderRes.rendered, {
			maxSectionTokens: this.plugin.settings.maxSectionTokens,
			maxTotalTokens: this.plugin.settings.maxTotalTokens,
			unresolvedOccurrences: renderRes.unresolvedOccurrences,
		});
		return { renderRes, tokenEst, sections, findings };
	}

	private render(): void {
		const { contentEl } = this;
		contentEl.empty();
		this.metricsEl = null;
		this.lintEl = null;
		this.previewEl = null;

		const root = contentEl.createDiv({ cls: 'apb-workbench-root' });

		// Header bar
		const header = root.createDiv({ cls: 'apb-header-bar' });
		const meta = header.createDiv({ cls: 'apb-header-meta' });
		meta.createSpan({ cls: 'apb-badge apb-badge-accent', text: `prompt_id: ${this.parsed.promptId}` });
		meta.createSpan({
			cls: this.parsed.isPromptNote ? 'apb-badge apb-badge-pass' : 'apb-badge',
			text: this.parsed.isPromptNote ? 'Prompt note' : 'Standard note',
		});
		meta.createSpan({
			cls: 'apb-badge',
			text: `${this.parsed.variables.length} variable${this.parsed.variables.length === 1 ? '' : 's'}`,
		});

		const targetWrap = header.createDiv({ cls: 'apb-header-meta' });
		targetWrap.createSpan({ cls: 'apb-muted', text: 'Target:' });
		const targetSelect = targetWrap.createEl('select', { cls: 'dropdown apb-target-select' });
		for (const key of Object.keys(TARGET_LABELS) as PromptTarget[]) {
			const opt = targetSelect.createEl('option', { value: key, text: TARGET_LABELS[key] });
			if (key === this.selectedTarget) opt.selected = true;
		}
		targetSelect.addEventListener('change', () => {
			this.selectedTarget = targetSelect.value as PromptTarget;
			this.updateWorkbenchLiveRegions();
		});

		// Tabs
		const tabs = root.createDiv({ cls: 'apb-tabs' });
		const tabDefs: { id: WorkbenchTab; label: string }[] = [
			{ id: 'workbench', label: 'Workbench' },
			{ id: 'snapshots', label: isPro() ? `Snapshots & diff (${this.snapshots.length})` : 'Snapshots & diff (pro)' },
			{ id: 'assertions', label: isPro() ? 'Assertions' : 'Assertions (pro)' },
			{ id: 'matrix', label: isPro() ? 'Matrix export' : 'Matrix export (pro)' },
		];
		for (const def of tabDefs) {
			const btn = tabs.createEl('button', {
				cls: def.id === this.activeTab ? 'apb-tab is-active' : 'apb-tab',
				text: def.label,
			});
			btn.type = 'button';
			btn.dataset.apbTab = def.id;
			btn.addEventListener('click', () => {
				this.activeTab = def.id;
				this.render();
			});
		}

		const body = root.createDiv({ cls: 'apb-tab-body' });
		if (this.activeTab === 'workbench') {
			this.renderWorkbenchTab(body);
		} else if (this.activeTab === 'snapshots') {
			this.renderSnapshotsTab(body);
		} else if (this.activeTab === 'assertions') {
			this.renderAssertionsTab(body);
		} else {
			this.renderMatrixTab(body);
		}
	}

	private renderWorkbenchTab(container: HTMLElement): void {
		// Variable form
		const formBox = container.createDiv({ cls: 'apb-section-box' });
		formBox.createEl('h4', { cls: 'apb-section-title', text: 'Template variables' });

		if (this.parsed.variables.length === 0) {
			formBox.createEl('p', {
				cls: 'apb-muted',
				text: 'No {{variable}} placeholders found in this note. You can still inspect token counts, lint for secrets, and copy.',
			});
		} else {
			const grid = formBox.createDiv({ cls: 'apb-var-grid' });
			for (const variable of this.parsed.variables) {
				const field = grid.createDiv({ cls: 'apb-var-field' });
				const label = field.createEl('label', {
					cls: 'apb-var-label',
					text: `{{${variable.name}}}${variable.occurrences > 1 ? ` (x${variable.occurrences})` : ''}`,
				});
				const inputId = `apb-var-${variable.name}`;
				label.htmlFor = inputId;
				const input = field.createEl('input', {
					cls: 'apb-var-input',
					type: 'text',
					value: this.varValues[variable.name] ?? '',
					placeholder: variable.defaultValue || `Enter ${variable.name}`,
				});
				input.id = inputId;
				input.dataset.apbVar = variable.name;
				input.addEventListener('input', () => {
					this.varValues[variable.name] = input.value;
					this.updateWorkbenchLiveRegions();
				});
			}
		}

		// Live token & section metrics
		const metricsBox = container.createDiv({ cls: 'apb-section-box' });
		metricsBox.createEl('h4', { cls: 'apb-section-title', text: 'Token estimate & section breakdown' });
		this.metricsEl = metricsBox.createDiv({ cls: 'apb-metrics-container' });

		// Live lint findings
		const lintBox = container.createDiv({ cls: 'apb-section-box' });
		lintBox.createEl('h4', { cls: 'apb-section-title', text: 'Prompt linter' });
		this.lintEl = lintBox.createDiv({ cls: 'apb-lint-container' });

		// Preview + Copy button
		const previewBox = container.createDiv({ cls: 'apb-section-box' });
		previewBox.createEl('h4', { cls: 'apb-section-title', text: 'Rendered prompt preview' });
		this.previewEl = previewBox.createEl('pre', { cls: 'apb-preview-pre' });

		const actions = previewBox.createDiv({ cls: 'apb-actions-row' });
		const copyBtn = actions.createEl('button', {
			cls: 'mod-cta apb-copy-btn',
			text: 'Copy rendered prompt',
		});
		copyBtn.type = 'button';
		copyBtn.addEventListener('click', () => {
			void this.copyRenderedPrompt();
		});

		const resetBtn = actions.createEl('button', { text: 'Reset defaults' });
		resetBtn.type = 'button';
		resetBtn.addEventListener('click', () => {
			for (const v of this.parsed.variables) {
				this.varValues[v.name] = v.defaultValue;
			}
			this.render();
		});

		this.updateWorkbenchLiveRegions();
	}

	private updateWorkbenchLiveRegions(): void {
		const { renderRes, tokenEst, sections, findings } = this.getRenderedState();
		const formatted = formatForTarget(renderRes.rendered, this.selectedTarget, this.parsed.promptId);

		if (this.metricsEl) {
			this.metricsEl.empty();
			const row = this.metricsEl.createDiv({ cls: 'apb-metrics-row' });
			row.createSpan({ cls: 'apb-badge apb-badge-accent apb-token-badge', text: `Tokens: ${tokenEst.tokens}` });
			row.createSpan({ cls: 'apb-badge', text: `Words: ${tokenEst.words}` });
			row.createSpan({ cls: 'apb-badge', text: `Chars: ${tokenEst.chars}` });
			row.createSpan({ cls: 'apb-badge', text: `Lines: ${tokenEst.lines}` });

			if (sections.length > 0) {
				const secList = this.metricsEl.createDiv({ cls: 'apb-section-list' });
				for (const sec of sections) {
					const isOver = sec.tokens > this.plugin.settings.maxSectionTokens;
					secList.createSpan({
						cls: isOver ? 'apb-badge apb-badge-warn' : 'apb-badge',
						text: `${sec.heading}: ${sec.tokens} tok`,
					});
				}
			}
		}

		if (this.lintEl) {
			this.lintEl.empty();
			if (findings.length === 0) {
				this.lintEl.createSpan({ cls: 'apb-badge apb-badge-pass', text: 'No lint issues detected' });
			} else {
				const list = this.lintEl.createDiv({ cls: 'apb-lint-list' });
				for (const finding of findings) {
					const item = list.createDiv({
						cls: finding.severity === 'error' ? 'apb-lint-item is-error' : 'apb-lint-item',
					});
					item.setText(`[${finding.code}] ${finding.message}`);
				}
			}
		}

		if (this.previewEl) {
			this.previewEl.setText(formatted);
		}
	}

	private async copyRenderedPrompt(): Promise<void> {
		const { renderRes, findings } = this.getRenderedState();
		const secretCount = findings.filter((f) => f.code === 'secret-leak').length;
		if (secretCount > 0 && this.plugin.settings.blockCopyOnSecretLeak) {
			new Notice(
				`Copy blocked: ${secretCount} potential secret leak(s) detected. Remove secrets or adjust settings before copying.`,
			);
			return;
		}
		const formatted = formatForTarget(renderRes.rendered, this.selectedTarget, this.parsed.promptId);
		try {
			await navigator.clipboard.writeText(formatted);
			const warnText =
				renderRes.unresolved.length > 0
					? ` (${renderRes.unresolved.length} unresolved variable${renderRes.unresolved.length === 1 ? '' : 's'})`
					: '';
			new Notice(`Copied rendered prompt for ${TARGET_LABELS[this.selectedTarget]}${warnText}.`);
		} catch {
			new Notice('Could not access clipboard. Select and copy from the preview box.');
		}
	}

	private renderProGateBanner(container: HTMLElement, featureLabel: string): void {
		const banner = container.createDiv({ cls: 'apb-pro-banner' });
		banner.createSpan({
			text: `${featureLabel} is a Pro feature. Preview the interactive demos or unlock Pro in settings.`,
		});
		const btn = banner.createEl('button', { cls: 'mod-cta', text: 'See what pro adds' });
		btn.type = 'button';
		btn.addEventListener('click', () => {
			this.plugin.openWhatPro();
		});
	}

	private renderSnapshotsTab(container: HTMLElement): void {
		if (!isPro()) {
			this.renderProGateBanner(container, 'Version snapshots and side-by-side diff');
			const infoBox = container.createDiv({ cls: 'apb-section-box' });
			infoBox.createEl('h4', { cls: 'apb-section-title', text: 'Vault-stored prompt versions' });
			infoBox.createEl('p', {
				cls: 'apb-muted',
				text: `Save immutable v1, v2, ... snapshots inside "${this.plugin.settings.snapshotsFolder}/${this.parsed.promptId}/" and compare any two versions side by side.`,
			});
			return;
		}

		const saveBox = container.createDiv({ cls: 'apb-section-box' });
		saveBox.createEl('h4', { cls: 'apb-section-title', text: 'Save version snapshot' });
		const controls = saveBox.createDiv({ cls: 'apb-diff-controls' });
		const noteInput = controls.createEl('input', {
			type: 'text',
			placeholder: 'Optional snapshot note (for example: tighter JSON constraints)',
			value: this.snapshotNote,
		});
		noteInput.addEventListener('input', () => {
			this.snapshotNote = noteInput.value;
		});

		const saveBtn = controls.createEl('button', { cls: 'mod-cta', text: 'Save snapshot' });
		saveBtn.type = 'button';
		saveBtn.addEventListener('click', () => {
			if (!isPro()) {
				showProNotice('Prompt version snapshots');
				return;
			}
			void this.handleSaveSnapshot();
		});

		const diffBox = container.createDiv({ cls: 'apb-section-box' });
		diffBox.createEl('h4', { cls: 'apb-section-title', text: 'Side-by-side line diff' });

		if (this.snapshots.length === 0) {
			diffBox.createEl('p', {
				cls: 'apb-muted',
				text: 'No snapshots saved yet for this prompt. Save v1 to start comparing versions.',
			});
			return;
		}

		const pickerRow = diffBox.createDiv({ cls: 'apb-diff-controls' });
		pickerRow.createSpan({ cls: 'apb-muted', text: 'Left:' });
		const leftSelect = pickerRow.createEl('select', { cls: 'dropdown' });
		for (const snap of this.snapshots) {
			const opt = leftSelect.createEl('option', { value: snap.version, text: snap.version });
			if (snap.version === this.diffLeftVersion) opt.selected = true;
		}
		leftSelect.addEventListener('change', () => {
			this.diffLeftVersion = leftSelect.value;
			this.render();
		});

		pickerRow.createSpan({ cls: 'apb-muted', text: 'Right:' });
		const rightSelect = pickerRow.createEl('select', { cls: 'dropdown' });
		const curOpt = rightSelect.createEl('option', { value: 'current', text: 'Current note' });
		if (this.diffRightVersion === 'current') curOpt.selected = true;
		for (const snap of this.snapshots) {
			const opt = rightSelect.createEl('option', { value: snap.version, text: snap.version });
			if (snap.version === this.diffRightVersion) opt.selected = true;
		}
		rightSelect.addEventListener('change', () => {
			this.diffRightVersion = rightSelect.value;
			this.render();
		});

		const leftSnap = this.snapshots.find((s) => s.version === this.diffLeftVersion) ?? this.snapshots[0]!;
		const leftBody = extractSnapshotBody(leftSnap.content);
		const rightBody =
			this.diffRightVersion === 'current'
				? this.parsed.body
				: extractSnapshotBody(
						(this.snapshots.find((s) => s.version === this.diffRightVersion) ?? leftSnap).content,
					);

		const diff = computeSideBySideDiff(leftBody, rightBody);
		const stats = diffBox.createDiv({ cls: 'apb-metrics-row' });
		stats.createSpan({ cls: 'apb-badge apb-badge-pass', text: `+${diff.added} added` });
		stats.createSpan({ cls: 'apb-badge apb-badge-error', text: `-${diff.removed} removed` });
		stats.createSpan({ cls: 'apb-badge apb-badge-warn', text: `~${diff.modified} modified` });
		stats.createSpan({ cls: 'apb-badge', text: `=${diff.unchanged} unchanged` });

		const tableWrap = diffBox.createDiv({ cls: 'apb-diff-table-wrap' });
		const table = tableWrap.createEl('table', { cls: 'apb-diff-table' });
		const thead = table.createEl('thead');
		const headRow = thead.createEl('tr');
		headRow.createEl('th', { text: '#' });
		headRow.createEl('th', { text: leftSnap.version });
		headRow.createEl('th', { text: '#' });
		headRow.createEl('th', { text: this.diffRightVersion === 'current' ? 'Current' : this.diffRightVersion });

		const tbody = table.createEl('tbody');
		for (const row of diff.rows) {
			const tr = tbody.createEl('tr', {
				cls:
					row.type === 'added'
						? 'apb-diff-row-added'
						: row.type === 'removed'
							? 'apb-diff-row-removed'
							: row.type === 'modified'
								? 'apb-diff-row-modified'
								: '',
			});
			tr.createEl('td', { cls: 'apb-diff-num', text: row.leftLineNumber !== null ? String(row.leftLineNumber) : '' });
			tr.createEl('td', { text: row.leftText });
			tr.createEl('td', { cls: 'apb-diff-num', text: row.rightLineNumber !== null ? String(row.rightLineNumber) : '' });
			tr.createEl('td', { text: row.rightText });
		}
	}

	private async handleSaveSnapshot(): Promise<void> {
		const created = await this.plugin.saveSnapshotForFile(this.sourceFile, this.sourceMarkdown, this.snapshotNote);
		if (created) {
			this.snapshotNote = '';
			this.diffLeftVersion = created.version;
			this.diffRightVersion = 'current';
			await this.loadSnapshotsAndRender();
		}
	}

	private renderAssertionsTab(container: HTMLElement): void {
		const spec = this.getAssertionSpec();
		if (!isPro()) {
			this.renderProGateBanner(container, 'Local assertion checklists');
			const box = container.createDiv({ cls: 'apb-section-box' });
			box.createEl('h4', { cls: 'apb-section-title', text: 'Configured assertion rules' });
			const summaryRow = box.createDiv({ cls: 'apb-metrics-row' });
			summaryRow.createSpan({ cls: 'apb-badge', text: `Required headings: ${spec.requiredHeadings.length}` });
			summaryRow.createSpan({ cls: 'apb-badge', text: `Forbidden patterns: ${spec.forbiddenPatterns.length}` });
			summaryRow.createSpan({ cls: 'apb-badge', text: `JSON keys: ${spec.requiredJsonKeys.length}` });
			summaryRow.createSpan({
				cls: 'apb-badge',
				text: spec.maxTokens > 0 ? `Max tokens: ${spec.maxTokens}` : 'Max tokens: off',
			});
			box.createEl('p', {
				cls: 'apb-muted',
				text: 'Unlock pro to evaluate local assertion checklists on your prompt notes, or open the interactive demo.',
			});
			return;
		}

		const { renderRes } = this.getRenderedState();
		const summary = evaluateAssertions(renderRes.rendered, spec);

		const box = container.createDiv({ cls: 'apb-section-box' });
		box.createEl('h4', { cls: 'apb-section-title', text: 'Local assertion checklist' });

		const metrics = box.createDiv({ cls: 'apb-metrics-row' });
		metrics.createSpan({
			cls: summary.passed ? 'apb-badge apb-badge-pass' : 'apb-badge apb-badge-error',
			text: summary.passed ? 'All assertions passed' : `${summary.failedCount} assertion(s) failed`,
		});
		metrics.createSpan({
			cls: 'apb-badge',
			text: `${summary.passedCount}/${summary.results.length} passed`,
		});

		if (summary.results.length === 0) {
			box.createEl('p', {
				cls: 'apb-muted',
				text: 'No assertions configured. Add prompt_assertions in frontmatter or configure defaults in plugin settings.',
			});
			return;
		}

		const list = box.createDiv({ cls: 'apb-assertion-list' });
		for (const item of summary.results) {
			const row = list.createDiv({ cls: 'apb-assertion-row' });
			row.createSpan({ text: `${item.label}: ${item.detail}` });
			row.createSpan({
				cls: item.passed ? 'apb-badge apb-badge-pass' : 'apb-badge apb-badge-error',
				text: item.passed ? 'PASS' : 'FAIL',
			});
		}
	}

	private renderMatrixTab(container: HTMLElement): void {
		if (!isPro()) {
			this.renderProGateBanner(container, 'Batch matrix export');
		}

		const box = container.createDiv({ cls: 'apb-section-box' });
		box.createEl('h4', { cls: 'apb-section-title', text: 'Batch variable matrix (comma-separated values)' });

		if (this.parsed.variables.length === 0) {
			box.createEl('p', {
				cls: 'apb-muted',
				text: 'Add {{variable}} placeholders to this prompt to generate a multi-variant matrix.',
			});
		} else {
			const grid = box.createDiv({ cls: 'apb-var-grid' });
			for (const v of this.parsed.variables) {
				const field = grid.createDiv({ cls: 'apb-var-field' });
				field.createEl('label', { cls: 'apb-var-label', text: `{{${v.name}}} values` });
				const input = field.createEl('input', {
					cls: 'apb-var-input',
					type: 'text',
					value: this.matrixInputs[v.name] ?? '',
					placeholder: 'val1, val2, val3',
				});
				input.addEventListener('input', () => {
					this.matrixInputs[v.name] = input.value;
				});
			}
		}

		const actions = box.createDiv({ cls: 'apb-actions-row' });
		const exportJsonBtn = actions.createEl('button', { cls: 'mod-cta', text: 'Export JSON to vault' });
		exportJsonBtn.type = 'button';
		exportJsonBtn.addEventListener('click', () => {
			void this.handleMatrixExport('json', 'vault');
		});

		const exportMdBtn = actions.createEl('button', { text: 'Export Markdown to vault' });
		exportMdBtn.type = 'button';
		exportMdBtn.addEventListener('click', () => {
			void this.handleMatrixExport('markdown', 'vault');
		});

		const copyJsonBtn = actions.createEl('button', { text: 'Copy JSON' });
		copyJsonBtn.type = 'button';
		copyJsonBtn.addEventListener('click', () => {
			void this.handleMatrixExport('json', 'clipboard');
		});

		const copyMdBtn = actions.createEl('button', { text: 'Copy Markdown' });
		copyMdBtn.type = 'button';
		copyMdBtn.addEventListener('click', () => {
			void this.handleMatrixExport('markdown', 'clipboard');
		});
	}

	private async handleMatrixExport(format: 'json' | 'markdown', destination: 'vault' | 'clipboard'): Promise<void> {
		if (!isPro()) {
			showProNotice('Batch matrix export');
			return;
		}
		const matrixMap: Record<string, string[]> = {};
		for (const v of this.parsed.variables) {
			const raw = this.matrixInputs[v.name] ?? '';
			const parts = parseCommaList(raw);
			if (parts.length > 0) {
				matrixMap[v.name] = parts;
			}
		}
		const result = generatePromptMatrix(this.sourceMarkdown, matrixMap, {
			baseValues: this.varValues,
			assertions: this.getAssertionSpec(),
			fallbackName: this.sourceFile.basename,
		});
		const payload = format === 'json' ? exportMatrixAsJson(result) : exportMatrixAsMarkdown(result);
		if (destination === 'clipboard') {
			try {
				await navigator.clipboard.writeText(payload);
				new Notice(`Copied ${result.variants.length} matrix variant(s) as ${format.toUpperCase()}.`);
			} catch {
				new Notice('Could not access clipboard.');
			}
			return;
		}
		try {
			const ext = format === 'json' ? 'json' : 'md';
			const savedPath = await this.plugin.writeMatrixExportFile(this.parsed.promptId, ext, payload);
			new Notice(`Exported ${result.variants.length} variant(s) to ${savedPath}.`);
		} catch {
			new Notice('Could not write matrix export file to the vault.');
		}
	}
}
