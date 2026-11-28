// Interactive "What pro adds" modal with live pure-TS demos.
import { Modal, Setting, type App } from 'obsidian';
import {
	computeSideBySideDiff,
	evaluateAssertions,
	exportMatrixAsMarkdown,
	generatePromptMatrix,
} from './prompt-core';
import { isPro, PRO_UI, proGoUrl } from './pro';

interface DemoItem {
	readonly id: string;
	readonly title: string;
	readonly summary: string;
	readonly render: (el: HTMLElement) => void;
}

const SAMPLE_V1 = [
	'# Code review prompt',
	'## Context',
	'Review the pull request for {{repo}}.',
	'## Constraints',
	'- Keep diff minimal.',
	'- Check edge cases.',
].join('\n');

const SAMPLE_V2 = [
	'# Code review prompt',
	'## Context',
	'Review the pull request for {{repo}} targeting {{branch:main}}.',
	'## Constraints',
	'- Keep diff minimal and reversible.',
	'- Check edge cases and secret leaks.',
	'## Output Format',
	'```json',
	'{"verdict": "pass", "summary": "concise findings"}',
	'```',
].join('\n');

const SAMPLE_MATRIX_PROMPT = [
	'---',
	'prompt_id: review-pr',
	'tags: [agent-prompt]',
	'---',
	'# Review {{repo}}',
	'## Context',
	'Focus on {{focus}} for {{target}}.',
	'## Constraints',
	'Return concise actionable findings.',
].join('\n');

function createDemoItems(): DemoItem[] {
	return [
		{
			id: 'snapshot-diff',
			title: 'Version snapshots & side-by-side diff',
			summary:
				'Save immutable v1, v2, ... snapshots inside your vault with CRLF/LF preservation and inspect line-by-line additions, removals, and modifications.',
			render: (el) => {
				const diff = computeSideBySideDiff(SAMPLE_V1, SAMPLE_V2);
				const lines = [
					`Comparing v1 -> v2: +${diff.added} added, -${diff.removed} removed, ~${diff.modified} modified, =${diff.unchanged} unchanged`,
					'',
				];
				for (const row of diff.rows) {
					const tag =
						row.type === 'same'
							? ' '
							: row.type === 'added'
								? '+'
								: row.type === 'removed'
									? '-'
									: '~';
					const lNum = row.leftLineNumber !== null ? String(row.leftLineNumber).padStart(2, ' ') : '  ';
					const rNum = row.rightLineNumber !== null ? String(row.rightLineNumber).padStart(2, ' ') : '  ';
					lines.push(`${tag} [L${lNum}|R${rNum}] ${row.leftText || '(empty)'}  ==>  ${row.rightText || '(empty)'}`);
				}
				const pre = el.createEl('pre', { cls: 'apb-demo-pre' });
				pre.setText(lines.join('\n'));
			},
		},
		{
			id: 'assertions',
			title: 'Local assertion checklists',
			summary:
				'Verify required headings, forbidden regex patterns, secret-free content, max-token ceilings, and JSON keys locally before sending a prompt to any agent.',
			render: (el) => {
				const summary = evaluateAssertions(SAMPLE_V2, {
					requiredHeadings: ['Context', 'Constraints', 'Output Format'],
					forbiddenPatterns: ['TODO', 'FIXME'],
					forbidSecrets: true,
					maxTokens: 200,
					requiredJsonKeys: ['verdict', 'summary'],
				});
				const lines = [
					`Overall: ${summary.passed ? 'PASS' : 'FAIL'} (${summary.passedCount}/${summary.results.length} passed)`,
					'',
					...summary.results.map((r) => `[${r.passed ? 'PASS' : 'FAIL'}] ${r.label} — ${r.detail}`),
				];
				const pre = el.createEl('pre', { cls: 'apb-demo-pre' });
				pre.setText(lines.join('\n'));
			},
		},
		{
			id: 'matrix-export',
			title: 'Batch matrix export (JSON / Markdown)',
			summary:
				'Expand variable combinations into a full prompt test matrix with token counts and assertion status, then export to JSON or Markdown in one click.',
			render: (el) => {
				const matrix = generatePromptMatrix(
					SAMPLE_MATRIX_PROMPT,
					{
						repo: ['auth-service'],
						focus: ['security', 'performance'],
						target: ['claude-code', 'cursor'],
					},
					{
						assertions: {
							requiredHeadings: ['Context', 'Constraints'],
							forbiddenPatterns: [],
							forbidSecrets: true,
							maxTokens: 300,
							requiredJsonKeys: [],
						},
					},
				);
				const md = exportMatrixAsMarkdown(matrix).split('\n').slice(0, 14).join('\n');
				const pre = el.createEl('pre', { cls: 'apb-demo-pre' });
				pre.setText(md);
			},
		},
	];
}

export class WhatProModal extends Modal {
	private activeId = 'snapshot-diff';

	constructor(app: App) {
		super(app);
	}

	onOpen(): void {
		this.setTitle('What pro adds');
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass('apb-what-pro-modal');

		contentEl.createEl('p', {
			cls: 'apb-muted',
			text: `${PRO_UI.proSummary} ${PRO_UI.priceText}`,
		});

		const demos = createDemoItems();
		const tabsEl = contentEl.createDiv({ cls: 'apb-demo-tabs' });
		const bodyEl = contentEl.createDiv({ cls: 'apb-demo-body' });

		const renderActive = (): void => {
			tabsEl.empty();
			bodyEl.empty();
			for (const demo of demos) {
				const btn = tabsEl.createEl('button', {
					cls: demo.id === this.activeId ? 'apb-demo-tab is-active' : 'apb-demo-tab',
					text: demo.title,
				});
				btn.type = 'button';
				btn.addEventListener('click', () => {
					this.activeId = demo.id;
					renderActive();
				});
			}
			const current = demos.find((d) => d.id === this.activeId) ?? demos[0];
			if (current) {
				bodyEl.createEl('p', { text: current.summary });
				current.render(bodyEl);
			}
		};

		renderActive();

		const footer = new Setting(contentEl)
			.setName(isPro() ? 'Pro is active' : 'Unlock pro')
			.setDesc(
				isPro()
					? 'All Pro features are unlocked on this device.'
					: 'Sponsor on GitHub via NoteMods, then sign in from plugin settings.',
			);

		if (!isPro()) {
			footer.addButton((btn) =>
				btn
					.setButtonText('Get pro')
					.setCta()
					.onClick(() => {
						window.open(proGoUrl('modal'), '_blank', 'noopener,noreferrer');
					}),
			);
		}
		footer.addButton((btn) =>
			btn.setButtonText('Close').onClick(() => {
				this.close();
			}),
		);
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
