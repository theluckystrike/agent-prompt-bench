import { PluginSettingTab, Setting, type SettingDefinitionItem } from 'obsidian';
import { sponsorsSettingItems } from './license/github-obsidian';
import { normalizeFolderPath, type PromptTarget } from './prompt-core';
import { isPro, PRO_UI, proGoUrl } from './pro';
import type AgentPromptBenchPlugin from './main';

export interface AgentPromptBenchSettings {
	defaultTarget: PromptTarget;
	maxSectionTokens: number;
	maxTotalTokens: number;
	blockCopyOnSecretLeak: boolean;
	// Pro settings
	snapshotsFolder: string;
	matrixExportFolder: string;
	defaultRequiredHeadings: string;
	defaultForbiddenPatterns: string;
	defaultRequiredJsonKeys: string;
	defaultAssertionMaxTokens: number;
	forbidSecretsInAssertions: boolean;
}

export const DEFAULT_SETTINGS: AgentPromptBenchSettings = {
	defaultTarget: 'claude-code',
	maxSectionTokens: 1500,
	maxTotalTokens: 8000,
	blockCopyOnSecretLeak: true,
	snapshotsFolder: 'Prompt-Snapshots',
	matrixExportFolder: 'Prompt-Exports',
	defaultRequiredHeadings: 'Context, Constraints',
	defaultForbiddenPatterns: 'TODO, FIXME',
	defaultRequiredJsonKeys: '',
	defaultAssertionMaxTokens: 4000,
	forbidSecretsInAssertions: true,
};

const VALID_TARGETS: ReadonlySet<string> = new Set([
	'raw',
	'claude-code',
	'cursor',
	'codex',
	'antigravity',
]);

export function parseCommaList(raw: string): string[] {
	return raw
		.split(',')
		.map((part) => part.trim())
		.filter((part) => part.length > 0);
}

/** Fills gaps and drops bad values from saved data, so old or hand-edited data.json never breaks the plugin. */
export function normalizeSettings(
	saved: Partial<AgentPromptBenchSettings> | null | undefined,
): AgentPromptBenchSettings {
	const s = saved ?? {};
	const defaultTarget: PromptTarget =
		typeof s.defaultTarget === 'string' && VALID_TARGETS.has(s.defaultTarget)
			? s.defaultTarget
			: DEFAULT_SETTINGS.defaultTarget;

	const rawSecMax =
		typeof s.maxSectionTokens === 'number' && Number.isFinite(s.maxSectionTokens)
			? Math.round(s.maxSectionTokens)
			: DEFAULT_SETTINGS.maxSectionTokens;
	const maxSectionTokens = Math.min(100000, Math.max(50, rawSecMax));

	const rawTotalMax =
		typeof s.maxTotalTokens === 'number' && Number.isFinite(s.maxTotalTokens)
			? Math.round(s.maxTotalTokens)
			: DEFAULT_SETTINGS.maxTotalTokens;
	const maxTotalTokens = Math.min(200000, Math.max(100, rawTotalMax));

	const rawSnapshots =
		typeof s.snapshotsFolder === 'string'
			? normalizeFolderPath(s.snapshotsFolder)
			: DEFAULT_SETTINGS.snapshotsFolder;
	const snapshotsFolder = rawSnapshots || DEFAULT_SETTINGS.snapshotsFolder;

	const rawExports =
		typeof s.matrixExportFolder === 'string'
			? normalizeFolderPath(s.matrixExportFolder)
			: DEFAULT_SETTINGS.matrixExportFolder;
	const matrixExportFolder = rawExports || DEFAULT_SETTINGS.matrixExportFolder;

	const rawAssertMax =
		typeof s.defaultAssertionMaxTokens === 'number' && Number.isFinite(s.defaultAssertionMaxTokens)
			? Math.round(s.defaultAssertionMaxTokens)
			: DEFAULT_SETTINGS.defaultAssertionMaxTokens;
	const defaultAssertionMaxTokens = Math.min(200000, Math.max(0, rawAssertMax));

	return {
		defaultTarget,
		maxSectionTokens,
		maxTotalTokens,
		blockCopyOnSecretLeak:
			typeof s.blockCopyOnSecretLeak === 'boolean'
				? s.blockCopyOnSecretLeak
				: DEFAULT_SETTINGS.blockCopyOnSecretLeak,
		snapshotsFolder,
		matrixExportFolder,
		defaultRequiredHeadings:
			typeof s.defaultRequiredHeadings === 'string'
				? s.defaultRequiredHeadings
				: DEFAULT_SETTINGS.defaultRequiredHeadings,
		defaultForbiddenPatterns:
			typeof s.defaultForbiddenPatterns === 'string'
				? s.defaultForbiddenPatterns
				: DEFAULT_SETTINGS.defaultForbiddenPatterns,
		defaultRequiredJsonKeys:
			typeof s.defaultRequiredJsonKeys === 'string'
				? s.defaultRequiredJsonKeys
				: DEFAULT_SETTINGS.defaultRequiredJsonKeys,
		defaultAssertionMaxTokens,
		forbidSecretsInAssertions:
			typeof s.forbidSecretsInAssertions === 'boolean'
				? s.forbidSecretsInAssertions
				: DEFAULT_SETTINGS.forbidSecretsInAssertions,
	};
}

export class AgentPromptBenchSettingTab extends PluginSettingTab {
	declare plugin: AgentPromptBenchPlugin;

	getSettingDefinitions(): SettingDefinitionItem[] {
		const p = this.plugin;
		return [
			{
				type: 'group',
				heading: 'Workbench and linter (free)',
				items: [
					{
						name: 'Default copy target',
						desc: 'Default formatting wrapper used when copying a rendered prompt.',
						control: {
							type: 'dropdown',
							key: 'defaultTarget',
							defaultValue: DEFAULT_SETTINGS.defaultTarget,
							options: {
								'claude-code': 'Claude Code',
								cursor: 'Cursor',
								codex: 'Codex',
								antigravity: 'Antigravity',
								raw: 'Raw Markdown',
							},
						},
					},
					{
						name: 'Section token ceiling',
						desc: 'Warn when any single Markdown section exceeds this token estimate.',
						control: {
							type: 'number',
							key: 'maxSectionTokens',
							defaultValue: DEFAULT_SETTINGS.maxSectionTokens,
						},
					},
					{
						name: 'Total prompt token budget',
						desc: 'Warn when the full rendered prompt exceeds this token estimate.',
						control: {
							type: 'number',
							key: 'maxTotalTokens',
							defaultValue: DEFAULT_SETTINGS.maxTotalTokens,
						},
					},
					{
						name: 'Block copy when secret leaks are detected',
						desc: 'Prevent one-click copy if an API key, token, or private key pattern is found in the rendered prompt.',
						control: {
							type: 'toggle',
							key: 'blockCopyOnSecretLeak',
							defaultValue: DEFAULT_SETTINGS.blockCopyOnSecretLeak,
						},
					},
					{
						name: 'Workbench actions',
						render: (setting: Setting) => {
							setting
								.setName('Open prompt workbench')
								.setDesc('Open the live variable form, token estimator, and linter for the active note.')
								.addButton((btn) =>
									btn
										.setButtonText('Open workbench')
										.setCta()
										.onClick(() => {
											p.openWorkbench('workbench');
										}),
								);
						},
					},
				],
			},
			{
				type: 'group',
				heading: 'Snapshots, assertions, and matrix export (pro)',
				items: [
					{
						name: 'Snapshots folder',
						desc: 'Pro: vault folder where versioned prompt snapshots (v1, v2, ...) are saved.',
						control: {
							type: 'text',
							key: 'snapshotsFolder',
							defaultValue: DEFAULT_SETTINGS.snapshotsFolder,
						},
					},
					{
						name: 'Matrix export folder',
						desc: 'Pro: vault folder where batch variant matrix JSON and Markdown files are exported.',
						control: {
							type: 'text',
							key: 'matrixExportFolder',
							defaultValue: DEFAULT_SETTINGS.matrixExportFolder,
						},
					},
					{
						name: 'Default required headings',
						desc: 'Pro: comma-separated Markdown headings checked by local assertions when not overridden in frontmatter.',
						control: {
							type: 'text',
							key: 'defaultRequiredHeadings',
							defaultValue: DEFAULT_SETTINGS.defaultRequiredHeadings,
						},
					},
					{
						name: 'Default forbidden patterns',
						desc: 'Pro: comma-separated regex patterns that must not appear in rendered prompts.',
						control: {
							type: 'text',
							key: 'defaultForbiddenPatterns',
							defaultValue: DEFAULT_SETTINGS.defaultForbiddenPatterns,
						},
					},
					{
						name: 'Default required JSON keys',
						desc: 'Pro: comma-separated JSON keys (supports dot paths) checked inside fenced JSON blocks.',
						control: {
							type: 'text',
							key: 'defaultRequiredJsonKeys',
							defaultValue: DEFAULT_SETTINGS.defaultRequiredJsonKeys,
						},
					},
					{
						name: 'Assertion max token ceiling',
						desc: 'Pro: maximum token count allowed by the local assertion checklist (0 disables).',
						control: {
							type: 'number',
							key: 'defaultAssertionMaxTokens',
							defaultValue: DEFAULT_SETTINGS.defaultAssertionMaxTokens,
						},
					},
					{
						name: 'Forbid secrets in assertions',
						desc: 'Pro: fail the assertion checklist if any secret leak pattern is found.',
						control: {
							type: 'toggle',
							key: 'forbidSecretsInAssertions',
							defaultValue: DEFAULT_SETTINGS.forbidSecretsInAssertions,
						},
					},
					{
						name: 'What pro adds',
						render: (setting: Setting) => {
							setting
								.setName('What pro adds')
								.setDesc('Preview vault version snapshots with side-by-side line diff, local assertion checklists, and batch matrix export.')
								.addButton((btn) =>
									btn
										.setButtonText('Open interactive demos')
										.onClick(() => {
											p.openWhatPro();
										}),
								)
								.addButton((btn) =>
									btn
										.setButtonText('Learn more')
										.onClick(() => {
											window.open(proGoUrl('settings'), '_blank', 'noopener,noreferrer');
										}),
								);
						},
					},
				],
			},
			...(p.pro ? sponsorsSettingItems(p.pro, PRO_UI) : []),
		];
	}

	getControlValue(key: string): unknown {
		const s = this.plugin.settings;
		if (!isPro() && key === 'forbidSecretsInAssertions') {
			return false;
		}
		return (s as unknown as Record<string, unknown>)[key];
	}

	async setControlValue(key: string, value: unknown): Promise<void> {
		const applied = await this.plugin.updateSetting(key, value);
		if (!applied) {
			this.update();
		}
	}
}
