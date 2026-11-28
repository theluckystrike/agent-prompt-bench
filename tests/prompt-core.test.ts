import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
	buildSnapshotMarkdown,
	computeSideBySideDiff,
	detectEol,
	detectSecretLeaks,
	estimateSectionTokens,
	estimateTokens,
	evaluateAssertions,
	evaluatePromptBenchForSpec,
	exportMatrixAsJson,
	exportMatrixAsMarkdown,
	extractSnapshotBody,
	extractVariables,
	formatForTarget,
	generatePromptMatrix,
	lintPrompt,
	nextSnapshotVersion,
	parsePromptNote,
	redactSecret,
	renderPrompt,
	type PromptBenchSpecInput,
} from '../src/prompt-core';

describe('prompt-core: variable extraction, rendering, and CRLF preservation', () => {
	it('parses prompt_id frontmatter, tags, defaults, and variables', () => {
		const md = [
			'---',
			'prompt_id: code-review',
			'prompt_target: cursor',
			'tags:',
			'  - agent-prompt',
			'prompt_vars:',
			'  repo: core-api',
			'---',
			'# Review {{repo}}',
			'Branch: {{branch:main}} | Style: {{style | strict}} | Escaped: \\{{literal}}',
			'Repeat: {{repo}}',
		].join('\n');

		const parsed = parsePromptNote(md, 'fallback');
		expect(parsed.isPromptNote).toBe(true);
		expect(parsed.promptId).toBe('code-review');
		expect(parsed.defaultTarget).toBe('cursor');
		expect(parsed.variables).toEqual([
			{ name: 'repo', defaultValue: 'core-api', occurrences: 2 },
			{ name: 'branch', defaultValue: 'main', occurrences: 1 },
			{ name: 'style', defaultValue: 'strict', occurrences: 1 },
		]);

		const rendered = renderPrompt(parsed.body, { repo: 'payments' });
		expect(rendered.unresolved).toEqual([]);
		expect(rendered.unresolvedOccurrences).toEqual([]);
		expect(rendered.substitutedCount).toBe(4);
		expect(rendered.rendered).toContain('# Review payments');
		expect(rendered.rendered).toContain('Branch: main | Style: strict | Escaped: {{literal}}');

		// Escaped \{{literal}} must not trigger unresolved-variable lint warnings after rendering
		const postRenderLint = lintPrompt(rendered.rendered, {
			unresolvedOccurrences: rendered.unresolvedOccurrences,
		});
		expect(postRenderLint.filter((f) => f.code === 'unresolved-variable')).toEqual([]);
	});

	it('leaves defaultTarget null when omitted in frontmatter and parses 4-space YAML with max_tokens: 0', () => {
		const md = [
			'---',
			'prompt_id: custom-yaml',
			'prompt_assertions:',
			'    max_tokens: 0',
			'    required_headings:',
			'      - Context',
			'---',
			'',
			'# Custom YAML',
		].join('\n');
		const parsed = parsePromptNote(md, 'fallback');
		expect(parsed.defaultTarget).toBeNull();
		expect(parsed.assertions.maxTokens).toBe(0);
		expect(parsed.assertions.requiredHeadings).toEqual(['Context']);

		// Snapshot round-trip preserves leading blank line with zero diff
		const snap = buildSnapshotMarkdown('custom-yaml', 'v1', md, '2026-11-27T10:00:00Z');
		const diff = computeSideBySideDiff(extractSnapshotBody(snap), parsed.body);
		expect(diff.added).toBe(0);
		expect(diff.removed).toBe(0);
		expect(diff.modified).toBe(0);
	});

	it('recognizes #agent-prompt inline tag even without prompt_id', () => {
		const md = '# Memory pack\n#agent-prompt\nSummarize {{topic}}.\n';
		const parsed = parsePromptNote(md, 'Memory Pack');
		expect(parsed.isPromptNote).toBe(true);
		expect(parsed.promptId).toBe('memory-pack');
		expect(extractVariables(parsed.body).map((v) => v.name)).toEqual(['topic']);
	});

	it('preserves CRLF line endings across rendering, target formatting, and snapshots', () => {
		const crlf = '---\r\nprompt_id: win-pack\r\n---\r\n# Hello {{user}}\r\n\r\n## Context\r\nLine A\r\n';
		expect(detectEol(crlf)).toBe('\r\n');

		const rendered = renderPrompt(crlf, { user: 'Ada' }, { stripFrontmatter: true });
		expect(rendered.eol).toBe('\r\n');
		expect(rendered.rendered).toContain('\r\n');
		expect(rendered.rendered.replace(/\r\n/g, '')).not.toContain('\n');

		const formatted = formatForTarget(rendered.rendered, 'claude-code', 'win-pack');
		expect(formatted).toContain('\r\n');
		expect(formatted.replace(/\r\n/g, '')).not.toContain('\n');

		const snap = buildSnapshotMarkdown('win-pack', 'v1', crlf, '2026-11-27T10:00:00Z', 'Initial');
		expect(snap).toContain('\r\n');
		expect(snap.replace(/\r\n/g, '')).not.toContain('\n');
		expect(extractSnapshotBody(snap)).toContain('# Hello {{user}}\r\n');
	});
});

describe('prompt-core: token counting and linter', () => {
	it('returns deterministic token, word, char, and per-section estimates', () => {
		const body = [
			'# System Prompt',
			'Short intro.',
			'## Context',
			'Inspect src/auth/jwt.ts and verify expiration logic.',
			'## Constraints',
			'```ts',
			'const maxRetries = 3;',
			'```',
		].join('\n');

		const est = estimateTokens(body);
		expect(est.tokens).toBeGreaterThan(10);
		expect(est.words).toBeGreaterThan(10);
		expect(est.lines).toBe(8);
		expect(estimateTokens(body)).toEqual(est);

		const sections = estimateSectionTokens(body);
		expect(sections.map((s) => s.heading)).toEqual(['System Prompt', 'Context', 'Constraints']);
		expect(sections.every((s) => s.tokens > 0)).toBe(true);
	});

	it('detects unresolved variables, secret leaks with redaction, and oversized sections', () => {
		const text = [
			'## Secrets',
			'OpenAI: ' + 'sk-proj-' + 'abcdefghijklmnopqrstuvwxyz123456',
			'GitHub: ' + 'ghp_' + '1234567890abcdefghijklmnop',
			'AWS: AKIAIOSFODNN7EXAMPLE',
			'## Body',
			'Hello {{missing_var}}',
			'word '.repeat(60),
		].join('\n');

		const secrets = detectSecretLeaks(text);
		expect(secrets.length).toBe(3);
		for (const s of secrets) {
			expect(s.redactedMatch).toContain('***');
			expect(s.message).not.toContain('abcdefghijklmnopqrstuvwxyz');
		}
		expect(redactSecret('short')).toBe('***');

		const findings = lintPrompt(text, { maxSectionTokens: 20, maxTotalTokens: 30 });
		expect(findings.some((f) => f.code === 'unresolved-variable')).toBe(true);
		expect(findings.some((f) => f.code === 'secret-leak')).toBe(true);
		expect(findings.some((f) => f.code === 'oversized-section')).toBe(true);
		expect(findings.some((f) => f.code === 'oversized-prompt')).toBe(true);
	});
});

describe('prompt-core: snapshots, side-by-side diff, assertions, and matrix export', () => {
	it('increments snapshot versions and computes accurate side-by-side line diff', () => {
		expect(nextSnapshotVersion([])).toBe('v1');
		expect(nextSnapshotVersion(['v1', 'v2.md', 'v10'])).toBe('v11');

		const left = 'line 1\nline 2\nline 3\nline 4';
		const right = 'line 1\nline 2 edited\nline 3\nline 5 added';
		const diff = computeSideBySideDiff(left, right);
		expect(diff.unchanged).toBe(2);
		expect(diff.modified).toBe(2);
		expect(diff.added).toBe(0);
		expect(diff.removed).toBe(0);

		const diffAddRemove = computeSideBySideDiff('a\nb\nc', 'a\nc\nd');
		expect(diffAddRemove.removed).toBe(1);
		expect(diffAddRemove.added).toBe(1);
		expect(diffAddRemove.unchanged).toBe(2);
		expect(diffAddRemove.rows).toEqual([
			{ type: 'same', leftLineNumber: 1, leftText: 'a', rightLineNumber: 1, rightText: 'a' },
			{ type: 'removed', leftLineNumber: 2, leftText: 'b', rightLineNumber: null, rightText: '' },
			{ type: 'same', leftLineNumber: 3, leftText: 'c', rightLineNumber: 2, rightText: 'c' },
			{ type: 'added', leftLineNumber: null, leftText: '', rightLineNumber: 3, rightText: 'd' },
		]);
	});

	it('evaluates local assertions including headings, regex, secrets, tokens, and nested JSON keys', () => {
		const rendered = [
			'## Context',
			'Audit billing service.',
			'## Constraints',
			'No side effects.',
			'## Output',
			'```json',
			'{"status": "ok", "result": {"score": 98}}',
			'```',
		].join('\n');

		const pass = evaluateAssertions(rendered, {
			requiredHeadings: ['Context', 'Constraints'],
			forbiddenPatterns: ['TODO', 'FIXME'],
			forbidSecrets: true,
			maxTokens: 200,
			requiredJsonKeys: ['status', 'result.score'],
		});
		expect(pass.passed).toBe(true);
		expect(pass.failedCount).toBe(0);

		const fail = evaluateAssertions(`${rendered}\nTODO: clean up\n`, {
			requiredHeadings: ['Context', 'Missing Heading'],
			forbiddenPatterns: ['TODO', '[invalid-regex'],
			forbidSecrets: true,
			maxTokens: 5,
			requiredJsonKeys: ['result.nonexistent'],
		});
		expect(fail.passed).toBe(false);
		expect(fail.failedCount).toBe(5);
	});

	it('generates Cartesian prompt matrix and exports JSON and Markdown', () => {
		const md = '---\nprompt_id: bench-matrix\n---\n## Context\nRun {{model}} on {{task}}.\n';
		const matrix = generatePromptMatrix(
			md,
			{ model: ['sonnet', 'opus'], task: ['lint', 'refactor'] },
			{
				assertions: {
					requiredHeadings: ['Context'],
					forbiddenPatterns: [],
					forbidSecrets: true,
					maxTokens: 200,
					requiredJsonKeys: [],
				},
			},
		);

		expect(matrix.totalCombinations).toBe(4);
		expect(matrix.truncated).toBe(false);
		expect(matrix.variants).toHaveLength(4);
		expect(matrix.variants.every((v) => v.assertionsPassed)).toBe(true);

		const jsonText = exportMatrixAsJson(matrix);
		const parsedJson = JSON.parse(jsonText) as { promptId: string; variants: unknown[] };
		expect(parsedJson.promptId).toBe('bench-matrix');
		expect(parsedJson.variants).toHaveLength(4);

		const mdText = exportMatrixAsMarkdown(matrix);
		expect(mdText).toContain('# Prompt variant matrix: bench-matrix');
		expect(mdText).toContain('## Variant 4:');
	});
});

describe('golden vectors', () => {
	it('matches every case in packages/spec/vectors/agent-prompt-bench.json when present in monorepo', () => {
		const vecPath = resolve(__dirname, '../../../packages/spec/vectors/agent-prompt-bench.json');
		if (!existsSync(vecPath)) {
			// Exported standalone repository does not include monorepo packages/spec.
			const fallback = evaluatePromptBenchForSpec({
				markdown: '---\nprompt_id: standalone-check\n---\n# Review {{repo}}\n## Context\nTarget {{target:claude-code}}\n',
				values: { repo: 'core-api' },
			});
			expect(fallback.isPromptNote).toBe(true);
			expect(fallback.unresolved).toEqual([]);
			return;
		}
		const vec = JSON.parse(readFileSync(vecPath, 'utf8')) as {
			cases: Array<{
				name: string;
				args: [PromptBenchSpecInput];
				expected: Record<string, unknown>;
			}>;
		};
		expect(vec.cases.length).toBeGreaterThanOrEqual(7);
		for (const c of vec.cases) {
			const actual = evaluatePromptBenchForSpec(c.args[0]) as unknown as Record<string, unknown>;
			for (const [k, v] of Object.entries(c.expected)) {
				expect(actual[k], `${c.name} -> ${k}`).toEqual(v);
			}
		}
	});
});
