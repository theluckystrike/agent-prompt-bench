// Pure-TS zero-network prompt & memory-pack engine for Agent Prompt Bench.

export type Eol = '\n' | '\r\n';
export type PromptTarget = 'raw' | 'claude-code' | 'cursor' | 'codex' | 'antigravity';

export interface PromptVariable {
	readonly name: string;
	readonly defaultValue: string;
	readonly occurrences: number;
}

export interface ParsedPromptNote {
	readonly isPromptNote: boolean;
	readonly promptId: string;
	readonly title: string;
	readonly tags: readonly string[];
	readonly defaultTarget: PromptTarget | null;
	readonly frontmatterRaw: string;
	readonly body: string;
	readonly eol: Eol;
	readonly variables: readonly PromptVariable[];
	readonly defaultVars: Readonly<Record<string, string>>;
	readonly assertions: Partial<AssertionSpec>;
	readonly matrix: Readonly<Record<string, readonly string[]>>;
}

export interface UnresolvedOccurrence {
	readonly name: string;
	readonly line: number;
}

export interface RenderResult {
	readonly rendered: string;
	readonly unresolved: readonly string[];
	readonly unresolvedOccurrences: readonly UnresolvedOccurrence[];
	readonly substitutedCount: number;
	readonly eol: Eol;
}

export interface TokenEstimate {
	readonly tokens: number;
	readonly words: number;
	readonly chars: number;
	readonly lines: number;
}

export interface SectionTokenEstimate {
	readonly heading: string;
	readonly level: number;
	readonly line: number;
	readonly tokens: number;
	readonly words: number;
	readonly chars: number;
}

export type LintSeverity = 'error' | 'warning';
export type LintCode = 'unresolved-variable' | 'secret-leak' | 'oversized-section' | 'oversized-prompt';

export interface LintFinding {
	readonly severity: LintSeverity;
	readonly code: LintCode;
	readonly message: string;
	readonly line?: number;
	readonly section?: string;
	readonly redactedMatch?: string;
}

export interface LintOptions {
	readonly maxSectionTokens?: number;
	readonly maxTotalTokens?: number;
	readonly unresolvedOccurrences?: readonly UnresolvedOccurrence[];
}

export interface DiffRow {
	readonly type: 'same' | 'added' | 'removed' | 'modified';
	readonly leftLineNumber: number | null;
	readonly leftText: string;
	readonly rightLineNumber: number | null;
	readonly rightText: string;
}

export interface SideBySideDiffResult {
	readonly rows: readonly DiffRow[];
	readonly added: number;
	readonly removed: number;
	readonly modified: number;
	readonly unchanged: number;
}

export interface AssertionSpec {
	readonly requiredHeadings: readonly string[];
	readonly forbiddenPatterns: readonly string[];
	readonly forbidSecrets: boolean;
	readonly maxTokens: number;
	readonly requiredJsonKeys: readonly string[];
}

export interface AssertionResult {
	readonly id: string;
	readonly label: string;
	readonly passed: boolean;
	readonly detail: string;
}

export interface AssertionSummary {
	readonly passed: boolean;
	readonly passedCount: number;
	readonly failedCount: number;
	readonly results: readonly AssertionResult[];
}

export interface MatrixVariantResult {
	readonly index: number;
	readonly values: Readonly<Record<string, string>>;
	readonly rendered: string;
	readonly tokens: number;
	readonly unresolvedCount: number;
	readonly secretCount: number;
	readonly assertionsPassed: boolean;
}

export interface MatrixExportResult {
	readonly promptId: string;
	readonly totalCombinations: number;
	readonly truncated: boolean;
	readonly variants: readonly MatrixVariantResult[];
}

const VALID_TARGETS: ReadonlySet<string> = new Set([
	'raw',
	'claude-code',
	'cursor',
	'codex',
	'antigravity',
]);

export function detectEol(text: string): Eol {
	return text.includes('\r\n') ? '\r\n' : '\n';
}

export function normalizeEol(text: string): string {
	return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

export function applyEol(text: string, eol: Eol): string {
	const normalized = normalizeEol(text);
	return eol === '\r\n' ? normalized.replace(/\n/g, '\r\n') : normalized;
}

export function normalizeFolderPath(folder: string): string {
	return folder
		.trim()
		.replace(/\\/g, '/')
		.replace(/^\/+/, '')
		.replace(/\/+$/, '')
		.replace(/\/{2,}/g, '/');
}

export function sanitizePromptId(raw: string): string {
	const cleaned = raw
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9._-]+/g, '-')
		.replace(/^-+|-+$/g, '');
	return cleaned || 'untitled-prompt';
}

interface FrontmatterSplit {
	readonly frontmatterRaw: string;
	readonly body: string;
	readonly hasFrontmatter: boolean;
}

function splitFrontmatter(normalizedText: string): FrontmatterSplit {
	if (!normalizedText.startsWith('---\n') && normalizedText !== '---') {
		return { frontmatterRaw: '', body: normalizedText, hasFrontmatter: false };
	}
	const closeMatch = /\n---(?:\n|$)/.exec(normalizedText.slice(3));
	if (!closeMatch || closeMatch.index === undefined) {
		return { frontmatterRaw: '', body: normalizedText, hasFrontmatter: false };
	}
	const fmEnd = 3 + closeMatch.index;
	const frontmatterRaw = normalizedText.slice(4, fmEnd);
	const bodyStart = fmEnd + closeMatch[0].length;
	const body = normalizedText.slice(bodyStart);
	return { frontmatterRaw, body, hasFrontmatter: true };
}

function unquoteYaml(raw: string): string {
	const trimmed = raw.trim();
	if (
		(trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2)
		|| (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
	) {
		return trimmed.slice(1, -1);
	}
	return trimmed;
}

function parseInlineYamlList(raw: string): string[] {
	const trimmed = raw.trim();
	if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) {
		return trimmed ? [unquoteYaml(trimmed)] : [];
	}
	const inner = trimmed.slice(1, -1).trim();
	if (!inner) return [];
	return inner
		.split(',')
		.map((part) => unquoteYaml(part))
		.filter((part) => part.length > 0);
}

interface ParsedFrontmatterFields {
	readonly promptId: string;
	readonly tags: string[];
	readonly target: PromptTarget | null;
	readonly defaultVars: Record<string, string>;
	readonly assertions: Partial<AssertionSpec>;
	readonly matrix: Record<string, string[]>;
}

function parseSimpleFrontmatter(fmRaw: string): ParsedFrontmatterFields {
	let promptId = '';
	const tags: string[] = [];
	let target: PromptTarget | null = null;
	const defaultVars: Record<string, string> = {};
	const requiredHeadings: string[] = [];
	const forbiddenPatterns: string[] = [];
	const requiredJsonKeys: string[] = [];
	let maxTokens: number | undefined;
	let forbidSecrets: boolean | undefined;
	const matrix: Record<string, string[]> = {};

	const lines = fmRaw.split('\n');
	let currentSection: '' | 'tags' | 'prompt_vars' | 'prompt_assertions' | 'prompt_matrix' = '';
	let currentSublist: '' | 'required_headings' | 'forbidden_patterns' | 'required_json_keys' = '';
	let currentMatrixKey = '';

	for (const line of lines) {
		if (!line.trim() || line.trim().startsWith('#')) continue;

		const topMatch = /^([a-zA-Z0-9_-]+):\s*(.*)$/.exec(line);
		if (topMatch) {
			const key = topMatch[1]!.toLowerCase();
			const val = topMatch[2]!.trim();
			currentSection = '';
			currentSublist = '';
			currentMatrixKey = '';

			if (key === 'prompt_id') {
				promptId = unquoteYaml(val);
			} else if (key === 'prompt_target' || key === 'target') {
				const candidate = unquoteYaml(val).toLowerCase();
				if (VALID_TARGETS.has(candidate)) {
					target = candidate as PromptTarget;
				}
			} else if (key === 'tags' || key === 'tag') {
				if (val) {
					tags.push(...parseInlineYamlList(val));
				} else {
					currentSection = 'tags';
				}
			} else if (key === 'prompt_vars' || key === 'variables') {
				currentSection = 'prompt_vars';
			} else if (key === 'prompt_assertions' || key === 'assertions') {
				currentSection = 'prompt_assertions';
			} else if (key === 'prompt_matrix' || key === 'matrix') {
				currentSection = 'prompt_matrix';
			}
			continue;
		}

		if (currentSection === 'tags') {
			const itemMatch = /^\s+-\s+(.+)$/.exec(line);
			if (itemMatch) {
				tags.push(unquoteYaml(itemMatch[1]!));
			}
			continue;
		}

		if (currentSection === 'prompt_vars') {
			const kvMatch = /^\s+([a-zA-Z0-9_.-]+):\s*(.*)$/.exec(line);
			if (kvMatch) {
				defaultVars[kvMatch[1]!] = unquoteYaml(kvMatch[2]!);
			}
			continue;
		}

		if (currentSection === 'prompt_assertions') {
			const listItem = /^\s+-\s+(.+)$/.exec(line);
			if (listItem && currentSublist) {
				const item = unquoteYaml(listItem[1]!);
				if (currentSublist === 'required_headings') requiredHeadings.push(item);
				else if (currentSublist === 'forbidden_patterns') forbiddenPatterns.push(item);
				else if (currentSublist === 'required_json_keys') requiredJsonKeys.push(item);
				continue;
			}
			const subKv = /^\s+([a-zA-Z0-9_-]+):\s*(.*)$/.exec(line);
			if (subKv) {
				const subKey = subKv[1]!.toLowerCase();
				const subVal = subKv[2]!.trim();
				currentSublist = '';
				if (subKey === 'required_headings') {
					if (subVal) requiredHeadings.push(...parseInlineYamlList(subVal));
					else currentSublist = 'required_headings';
				} else if (subKey === 'forbidden_patterns') {
					if (subVal) forbiddenPatterns.push(...parseInlineYamlList(subVal));
					else currentSublist = 'forbidden_patterns';
				} else if (subKey === 'required_json_keys') {
					if (subVal) requiredJsonKeys.push(...parseInlineYamlList(subVal));
					else currentSublist = 'required_json_keys';
				} else if (subKey === 'max_tokens') {
					const parsed = Number(subVal);
					if (Number.isFinite(parsed) && parsed >= 0) maxTokens = Math.round(parsed);
				} else if (subKey === 'forbid_secrets') {
					forbidSecrets = subVal.toLowerCase() !== 'false';
				}
			}
			continue;
		}

		if (currentSection === 'prompt_matrix') {
			const listItem = /^\s+-\s+(.+)$/.exec(line);
			if (listItem && currentMatrixKey) {
				matrix[currentMatrixKey]?.push(unquoteYaml(listItem[1]!));
				continue;
			}
			const subKv = /^\s+([a-zA-Z0-9_.-]+):\s*(.*)$/.exec(line);
			if (subKv) {
				currentMatrixKey = subKv[1]!;
				const subVal = subKv[2]!.trim();
				if (subVal) {
					matrix[currentMatrixKey] = parseInlineYamlList(subVal);
					currentMatrixKey = '';
				} else {
					matrix[currentMatrixKey] = [];
				}
			}
		}
	}

	const assertions: Partial<AssertionSpec> = {
		...(requiredHeadings.length > 0 ? { requiredHeadings } : {}),
		...(forbiddenPatterns.length > 0 ? { forbiddenPatterns } : {}),
		...(requiredJsonKeys.length > 0 ? { requiredJsonKeys } : {}),
		...(maxTokens !== undefined ? { maxTokens } : {}),
		...(forbidSecrets !== undefined ? { forbidSecrets } : {}),
	};

	return {
		promptId,
		tags,
		target,
		defaultVars,
		assertions,
		matrix,
	};
}

const VARIABLE_REGEX = /\{\{\s*([a-zA-Z_][a-zA-Z0-9_.-]*)(?:\s*(?::|\|)\s*([^}]*?))?\s*\}\}/g;

export function extractVariables(body: string, defaultVars: Readonly<Record<string, string>> = {}): PromptVariable[] {
	const normalized = normalizeEol(body);
	const map = new Map<string, { defaultValue: string; occurrences: number }>();

	for (const match of normalized.matchAll(VARIABLE_REGEX)) {
		if (match.index > 0 && normalized[match.index - 1] === '\\') continue;
		const name = match[1]!.trim();
		const inlineDefault = match[2] !== undefined ? match[2].trim() : '';
		const existing = map.get(name);
		if (existing) {
			existing.occurrences += 1;
			if (!existing.defaultValue && inlineDefault) {
				existing.defaultValue = inlineDefault;
			}
		} else {
			map.set(name, {
				defaultValue: inlineDefault || defaultVars[name] || '',
				occurrences: 1,
			});
		}
	}

	return [...map.entries()].map(([name, info]) => ({
		name,
		defaultValue: info.defaultValue,
		occurrences: info.occurrences,
	}));
}

export function extractBodyTags(body: string): string[] {
	const found = new Set<string>();
	const tagRegex = /(?:^|[\s(])#([a-zA-Z0-9/_-]+)/g;
	for (const match of body.matchAll(tagRegex)) {
		const tag = match[1];
		if (tag) found.add(tag);
	}
	return [...found];
}

export function extractNoteTitle(body: string, fallback: string): string {
	const headingMatch = /^#\s+(.+)$/m.exec(body);
	if (headingMatch?.[1]) {
		return headingMatch[1].trim();
	}
	return fallback;
}

export function parsePromptNote(markdown: string, fallbackName = 'untitled-prompt'): ParsedPromptNote {
	const eol = detectEol(markdown);
	const normalized = normalizeEol(markdown);
	const { frontmatterRaw, body } = splitFrontmatter(normalized);
	const fm = parseSimpleFrontmatter(frontmatterRaw);
	const bodyTags = extractBodyTags(body);
	const allTags = [...new Set([...fm.tags.map((t) => t.replace(/^#/, '')), ...bodyTags])];
	const hasAgentPromptTag = allTags.some((t) => t.toLowerCase() === 'agent-prompt');
	const isPromptNote = fm.promptId.length > 0 || hasAgentPromptTag;
	const promptId = sanitizePromptId(fm.promptId || fallbackName);
	const title = extractNoteTitle(body, fallbackName);
	const variables = extractVariables(body, fm.defaultVars);

	return {
		isPromptNote,
		promptId,
		title,
		tags: allTags,
		defaultTarget: fm.target,
		frontmatterRaw,
		body: applyEol(body, eol),
		eol,
		variables,
		defaultVars: fm.defaultVars,
		assertions: fm.assertions,
		matrix: fm.matrix,
	};
}

export function renderPrompt(
	bodyOrMarkdown: string,
	values: Readonly<Record<string, string>>,
	options: { readonly stripFrontmatter?: boolean; readonly useDefaults?: boolean } = {},
): RenderResult {
	const eol = detectEol(bodyOrMarkdown);
	const normalized = normalizeEol(bodyOrMarkdown);
	const source = options.stripFrontmatter ? splitFrontmatter(normalized).body : normalized;
	const useDefaults = options.useDefaults ?? true;

	const unresolvedSet = new Set<string>();
	const unresolvedOccurrences: UnresolvedOccurrence[] = [];
	let substitutedCount = 0;

	const lines = source.split('\n');
	const renderedLines = lines.map((lineText, idx) => {
		const replaced = lineText.replace(
			VARIABLE_REGEX,
			(fullMatch: string, nameRaw: string, defaultRaw: string | undefined, offset: number): string => {
				if (offset > 0 && lineText[offset - 1] === '\\') return fullMatch;
				const name = nameRaw.trim();
				const provided = values[name];
				if (provided !== undefined && provided.length > 0) {
					substitutedCount += 1;
					return provided;
				}
				const fallback = defaultRaw !== undefined ? defaultRaw.trim() : '';
				if (useDefaults && fallback.length > 0) {
					substitutedCount += 1;
					return fallback;
				}
				unresolvedSet.add(name);
				unresolvedOccurrences.push({ name, line: idx + 1 });
				return fullMatch;
			},
		);
		// Unescape literal \{{...}} placeholders after substitution.
		return replaced.replace(/\\\{\{/g, '{{');
	});

	return {
		rendered: applyEol(renderedLines.join('\n'), eol),
		unresolved: [...unresolvedSet],
		unresolvedOccurrences,
		substitutedCount,
		eol,
	};
}

/**
 * Deterministic zero-network BPE-approximating token estimator.
 * Splits prose words, camelCase/snake_case code segments, numbers, punctuation, and CJK characters.
 */
export function estimateTokens(text: string): TokenEstimate {
	const normalized = normalizeEol(text);
	const chars = normalized.length;
	const lines = normalized.length === 0 ? 0 : normalized.split('\n').length;
	const words = normalized.trim() ? normalized.trim().split(/\s+/).length : 0;

	if (!normalized.trim()) {
		return { tokens: 0, words: 0, chars, lines };
	}

	let tokens = 0;
	const pieceRegex = /[A-Za-z]+|[0-9]+|[\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF]|[^\sA-Za-z0-9\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF]+/g;
	for (const match of normalized.matchAll(pieceRegex)) {
		const piece = match[0];
		if (/^[\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF]$/.test(piece)) {
			tokens += 1;
		} else if (/^[0-9]+$/.test(piece)) {
			tokens += Math.max(1, Math.ceil(piece.length / 3));
		} else if (/^[A-Za-z]+$/.test(piece)) {
			tokens += piece.length <= 5 ? 1 : Math.ceil(piece.length / 4);
		} else {
			tokens += Math.max(1, Math.ceil(piece.length / 2));
		}
	}

	return { tokens, words, chars, lines };
}

export function estimateSectionTokens(body: string): SectionTokenEstimate[] {
	const normalized = normalizeEol(body);
	const lines = normalized.split('\n');
	const sections: { heading: string; level: number; line: number; content: string[] }[] = [];

	let current = { heading: '(Preamble)', level: 0, line: 1, content: [] as string[] };
	let inCodeFence = false;

	for (let i = 0; i < lines.length; i += 1) {
		const lineText = lines[i]!;
		if (/^\s*```/.test(lineText)) {
			inCodeFence = !inCodeFence;
			current.content.push(lineText);
			continue;
		}
		if (!inCodeFence) {
			const headingMatch = /^(#{1,6})\s+(.+)$/.exec(lineText);
			if (headingMatch) {
				if (current.content.some((l) => l.trim().length > 0) || current.level > 0) {
					sections.push(current);
				}
				current = {
					heading: headingMatch[2]!.trim(),
					level: headingMatch[1]!.length,
					line: i + 1,
					content: [lineText],
				};
				continue;
			}
		}
		current.content.push(lineText);
	}

	if (current.content.some((l) => l.trim().length > 0) || current.level > 0) {
		sections.push(current);
	}

	return sections.map((sec) => {
		const joined = sec.content.join('\n');
		const est = estimateTokens(joined);
		return {
			heading: sec.heading,
			level: sec.level,
			line: sec.line,
			tokens: est.tokens,
			words: est.words,
			chars: est.chars,
		};
	});
}

interface SecretRule {
	readonly name: string;
	readonly regex: RegExp;
}

const SECRET_RULES: readonly SecretRule[] = [
	{ name: 'AWS access key', regex: /\bAKIA[0-9A-Z]{16}\b/g },
	{ name: 'Anthropic or OpenAI API key', regex: /\bsk-(?:ant-[a-zA-Z0-9_-]{12,}|proj-[a-zA-Z0-9_-]{12,}|[a-zA-Z0-9]{20,})\b/g },
	{ name: 'GitHub token', regex: /\b(?:ghp_[a-zA-Z0-9]{20,}|gho_[a-zA-Z0-9]{20,}|github_pat_[a-zA-Z0-9_]{20,})\b/g },
	{ name: 'Slack token', regex: /\bxox[baprs]-[a-zA-Z0-9-]{12,}\b/g },
	{ name: 'Private key block', regex: /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/g },
	{ name: 'Bearer token', regex: /\bBearer\s+[A-Za-z0-9._-]{24,}\b/g },
	{ name: 'Inline secret assignment', regex: /\b(?:api_key|api_secret|secret_key|access_token|password)\s*[:=]\s*["']?[A-Za-z0-9._/+=-]{16,}["']?/gi },
];

export function redactSecret(raw: string): string {
	const trimmed = raw.trim();
	if (trimmed.length <= 8) return '***';
	return `${trimmed.slice(0, 4)}***${trimmed.slice(-3)}`;
}

export function detectSecretLeaks(text: string): LintFinding[] {
	const normalized = normalizeEol(text);
	const lines = normalized.split('\n');
	const findings: LintFinding[] = [];

	for (let i = 0; i < lines.length; i += 1) {
		const lineText = lines[i]!;
		for (const rule of SECRET_RULES) {
			rule.regex.lastIndex = 0;
			let match: RegExpExecArray | null;
			while ((match = rule.regex.exec(lineText)) !== null) {
				const redacted = redactSecret(match[0]);
				findings.push({
					severity: 'error',
					code: 'secret-leak',
					message: `Possible ${rule.name} detected (${redacted}). Remove or replace with a placeholder before copying.`,
					line: i + 1,
					redactedMatch: redacted,
				});
			}
		}
	}

	return findings;
}

export function lintPrompt(rendered: string, options: LintOptions = {}): LintFinding[] {
	const maxSectionTokens = options.maxSectionTokens ?? 1500;
	const maxTotalTokens = options.maxTotalTokens ?? 8000;
	const findings: LintFinding[] = [];
	const normalized = normalizeEol(rendered);
	const lines = normalized.split('\n');

	// 1. Unresolved {{variable}} placeholders
	if (options.unresolvedOccurrences !== undefined) {
		for (const occ of options.unresolvedOccurrences) {
			findings.push({
				severity: 'warning',
				code: 'unresolved-variable',
				message: `Unresolved variable "{{${occ.name}}}" on line ${occ.line}.`,
				line: occ.line,
			});
		}
	} else {
		for (let i = 0; i < lines.length; i += 1) {
			const lineText = lines[i]!;
			for (const match of lineText.matchAll(VARIABLE_REGEX)) {
				if (match.index > 0 && lineText[match.index - 1] === '\\') continue;
				const varName = match[1]!.trim();
				findings.push({
					severity: 'warning',
					code: 'unresolved-variable',
					message: `Unresolved variable "{{${varName}}}" on line ${i + 1}.`,
					line: i + 1,
				});
			}
		}
	}

	// 2. Secret leaks
	findings.push(...detectSecretLeaks(normalized));

	// 3. Oversized sections
	const sections = estimateSectionTokens(normalized);
	for (const sec of sections) {
		if (maxSectionTokens > 0 && sec.tokens > maxSectionTokens) {
			findings.push({
				severity: 'warning',
				code: 'oversized-section',
				message: `Section "${sec.heading}" uses ${sec.tokens} tokens (ceiling: ${maxSectionTokens}).`,
				line: sec.line,
				section: sec.heading,
			});
		}
	}

	// 4. Total token budget
	const total = estimateTokens(normalized);
	if (maxTotalTokens > 0 && total.tokens > maxTotalTokens) {
		findings.push({
			severity: 'warning',
			code: 'oversized-prompt',
			message: `Total prompt uses ${total.tokens} tokens (budget: ${maxTotalTokens}).`,
		});
	}

	return findings;
}

export function formatForTarget(rendered: string, target: PromptTarget, promptId: string): string {
	const eol = detectEol(rendered);
	const body = normalizeEol(rendered).trim();
	if (target === 'raw') {
		return applyEol(body + '\n', eol);
	}
	if (target === 'claude-code') {
		return applyEol(`<prompt id="${sanitizePromptId(promptId)}">\n${body}\n</prompt>\n`, eol);
	}
	if (target === 'cursor') {
		return applyEol(`<!-- prompt_id: ${sanitizePromptId(promptId)} | target: cursor -->\n${body}\n`, eol);
	}
	if (target === 'codex') {
		return applyEol(`# Prompt: ${sanitizePromptId(promptId)}\n\n${body}\n`, eol);
	}
	return applyEol(`<!-- agent-prompt-bench: ${sanitizePromptId(promptId)} | target: antigravity -->\n${body}\n`, eol);
}

// --- Pro: Version snapshots & side-by-side diff ---

export function nextSnapshotVersion(existingVersions: readonly string[]): string {
	let maxNum = 0;
	for (const item of existingVersions) {
		const m = /^v(\d+)(?:\.md)?$/i.exec(item.trim());
		if (m?.[1]) {
			const num = Number(m[1]);
			if (Number.isFinite(num) && num > maxNum) {
				maxNum = num;
			}
		}
	}
	return `v${maxNum + 1}`;
}

export function buildSnapshotMarkdown(
	promptId: string,
	version: string,
	sourceMarkdown: string,
	createdAtIso: string,
	note = '',
): string {
	const eol = detectEol(sourceMarkdown);
	const normalized = normalizeEol(sourceMarkdown);
	const { body } = splitFrontmatter(normalized);
	const safeId = sanitizePromptId(promptId);
	const safeNote = note.replace(/\r?\n/g, ' ').replace(/"/g, "'").trim();
	const fmLines = [
		'---',
		`prompt_id: ${safeId}`,
		`snapshot_version: ${version}`,
		`created_at: ${createdAtIso}`,
		...(safeNote ? [`snapshot_note: "${safeNote}"`] : []),
		'---',
	];
	return applyEol(`${fmLines.join('\n')}\n${body}`, eol);
}

export function extractSnapshotBody(snapshotMarkdown: string): string {
	const eol = detectEol(snapshotMarkdown);
	const normalized = normalizeEol(snapshotMarkdown);
	const { body } = splitFrontmatter(normalized);
	return applyEol(body, eol);
}

export function computeSideBySideDiff(leftInput: string, rightInput: string): SideBySideDiffResult {
	const leftLines = normalizeEol(leftInput).split('\n');
	const rightLines = normalizeEol(rightInput).split('\n');
	const m = leftLines.length;
	const n = rightLines.length;

	// Build LCS table (capped safely for very large files with fallback).
	if (m * n > 2_000_000) {
		const maxLen = Math.max(m, n);
		const rows: DiffRow[] = [];
		let added = 0;
		let removed = 0;
		let modified = 0;
		let unchanged = 0;
		for (let i = 0; i < maxLen; i += 1) {
			const l = i < m ? leftLines[i]! : null;
			const r = i < n ? rightLines[i]! : null;
			if (l === r && l !== null) {
				unchanged += 1;
				rows.push({ type: 'same', leftLineNumber: i + 1, leftText: l, rightLineNumber: i + 1, rightText: r! });
			} else if (l === null && r !== null) {
				added += 1;
				rows.push({ type: 'added', leftLineNumber: null, leftText: '', rightLineNumber: i + 1, rightText: r });
			} else if (l !== null && r === null) {
				removed += 1;
				rows.push({ type: 'removed', leftLineNumber: i + 1, leftText: l, rightLineNumber: null, rightText: '' });
			} else {
				modified += 1;
				rows.push({ type: 'modified', leftLineNumber: i + 1, leftText: l ?? '', rightLineNumber: i + 1, rightText: r ?? '' });
			}
		}
		return { rows, added, removed, modified, unchanged };
	}

	const dp: Uint32Array[] = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));
	for (let i = m - 1; i >= 0; i -= 1) {
		const row = dp[i]!;
		const nextRow = dp[i + 1]!;
		for (let j = n - 1; j >= 0; j -= 1) {
			if (leftLines[i] === rightLines[j]) {
				row[j] = nextRow[j + 1]! + 1;
			} else {
				row[j] = nextRow[j]! >= row[j + 1]! ? nextRow[j]! : row[j + 1]!;
			}
		}
	}

	interface RawOp {
		readonly kind: 'same' | 'removed' | 'added';
		readonly leftLineNumber: number | null;
		readonly rightLineNumber: number | null;
		readonly text: string;
	}

	const ops: RawOp[] = [];
	let i = 0;
	let j = 0;
	while (i < m && j < n) {
		if (leftLines[i] === rightLines[j]) {
			ops.push({ kind: 'same', leftLineNumber: i + 1, rightLineNumber: j + 1, text: leftLines[i]! });
			i += 1;
			j += 1;
		} else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
			ops.push({ kind: 'removed', leftLineNumber: i + 1, rightLineNumber: null, text: leftLines[i]! });
			i += 1;
		} else {
			ops.push({ kind: 'added', leftLineNumber: null, rightLineNumber: j + 1, text: rightLines[j]! });
			j += 1;
		}
	}
	while (i < m) {
		ops.push({ kind: 'removed', leftLineNumber: i + 1, rightLineNumber: null, text: leftLines[i]! });
		i += 1;
	}
	while (j < n) {
		ops.push({ kind: 'added', leftLineNumber: null, rightLineNumber: j + 1, text: rightLines[j]! });
		j += 1;
	}

	// Pair consecutive removed + added runs into side-by-side modified rows.
	const rows: DiffRow[] = [];
	let added = 0;
	let removed = 0;
	let modified = 0;
	let unchanged = 0;

	let idx = 0;
	while (idx < ops.length) {
		const op = ops[idx]!;
		if (op.kind === 'same') {
			unchanged += 1;
			rows.push({
				type: 'same',
				leftLineNumber: op.leftLineNumber,
				leftText: op.text,
				rightLineNumber: op.rightLineNumber,
				rightText: op.text,
			});
			idx += 1;
			continue;
		}

		const removedRun: RawOp[] = [];
		const addedRun: RawOp[] = [];
		while (idx < ops.length && ops[idx]!.kind !== 'same') {
			if (ops[idx]!.kind === 'removed') removedRun.push(ops[idx]!);
			else addedRun.push(ops[idx]!);
			idx += 1;
		}

		const pairCount = Math.min(removedRun.length, addedRun.length);
		for (let k = 0; k < pairCount; k += 1) {
			modified += 1;
			rows.push({
				type: 'modified',
				leftLineNumber: removedRun[k]!.leftLineNumber,
				leftText: removedRun[k]!.text,
				rightLineNumber: addedRun[k]!.rightLineNumber,
				rightText: addedRun[k]!.text,
			});
		}
		for (let k = pairCount; k < removedRun.length; k += 1) {
			removed += 1;
			rows.push({
				type: 'removed',
				leftLineNumber: removedRun[k]!.leftLineNumber,
				leftText: removedRun[k]!.text,
				rightLineNumber: null,
				rightText: '',
			});
		}
		for (let k = pairCount; k < addedRun.length; k += 1) {
			added += 1;
			rows.push({
				type: 'added',
				leftLineNumber: null,
				leftText: '',
				rightLineNumber: addedRun[k]!.rightLineNumber,
				rightText: addedRun[k]!.text,
			});
		}
	}

	return { rows, added, removed, modified, unchanged };
}

// --- Pro: Local assertion checklists ---

function hasNestedKey(obj: unknown, dotPath: string): boolean {
	if (!obj || typeof obj !== 'object') return false;
	const parts = dotPath.split('.').map((p) => p.trim()).filter(Boolean);
	if (parts.length === 0) return false;
	let cur: unknown = obj;
	for (const part of parts) {
		if (!cur || typeof cur !== 'object' || !(part in (cur as Record<string, unknown>))) {
			return false;
		}
		cur = (cur as Record<string, unknown>)[part];
	}
	return true;
}

function extractJsonObjects(text: string): unknown[] {
	const objects: unknown[] = [];
	const normalized = normalizeEol(text);
	const fenceRegex = /```json\s*\n([\s\S]*?)```/gi;
	for (const match of normalized.matchAll(fenceRegex)) {
		const raw = match[1]?.trim();
		if (!raw) continue;
		try {
			objects.push(JSON.parse(raw));
		} catch {
			// Ignore malformed json blocks; assertion reports missing keys.
		}
	}
	const trimmed = normalized.trim();
	if (objects.length === 0 && trimmed.startsWith('{') && trimmed.endsWith('}')) {
		try {
			objects.push(JSON.parse(trimmed));
		} catch {
			// Ignore non-JSON body.
		}
	}
	return objects;
}

export function evaluateAssertions(rendered: string, spec: AssertionSpec): AssertionSummary {
	const results: AssertionResult[] = [];
	const normalized = normalizeEol(rendered);
	const sections = estimateSectionTokens(normalized);
	const headingNames = new Set(sections.filter((s) => s.level > 0).map((s) => s.heading.toLowerCase()));

	// 1. Required headings
	for (const required of spec.requiredHeadings) {
		const cleaned = required.replace(/^#+\s*/, '').trim();
		if (!cleaned) continue;
		const ok = headingNames.has(cleaned.toLowerCase());
		results.push({
			id: `heading:${cleaned.toLowerCase()}`,
			label: `Required heading "${cleaned}"`,
			passed: ok,
			detail: ok ? `Found heading "${cleaned}".` : `Missing heading "${cleaned}".`,
		});
	}

	// 2. Forbidden regex patterns
	for (const pattern of spec.forbiddenPatterns) {
		const trimmed = pattern.trim();
		if (!trimmed) continue;
		try {
			const re = new RegExp(trimmed, 'i');
			const match = re.exec(normalized);
			results.push({
				id: `forbidden:${trimmed}`,
				label: `Forbidden pattern /${trimmed}/i`,
				passed: match === null,
				detail: match === null ? 'No forbidden match.' : `Matched forbidden pattern "${match[0].slice(0, 32)}".`,
			});
		} catch {
			results.push({
				id: `forbidden:${trimmed}`,
				label: `Forbidden pattern /${trimmed}/i`,
				passed: false,
				detail: 'Invalid regular expression pattern.',
			});
		}
	}

	// 3. Secret leak guard
	if (spec.forbidSecrets) {
		const leaks = detectSecretLeaks(normalized);
		results.push({
			id: 'secrets:none',
			label: 'No secret leaks',
			passed: leaks.length === 0,
			detail:
				leaks.length === 0
					? 'No credentials or API keys detected.'
					: `${leaks.length} potential secret leak(s) found (${leaks.map((l) => l.redactedMatch ?? 'secret').join(', ')}).`,
		});
	}

	// 4. Max-token ceiling
	if (spec.maxTokens > 0) {
		const est = estimateTokens(normalized);
		const ok = est.tokens <= spec.maxTokens;
		results.push({
			id: 'tokens:max',
			label: `Max token ceiling (${spec.maxTokens})`,
			passed: ok,
			detail: `${est.tokens} / ${spec.maxTokens} tokens.`,
		});
	}

	// 5. Required JSON-schema keys
	if (spec.requiredJsonKeys.length > 0) {
		const jsonObjects = extractJsonObjects(normalized);
		for (const keyPath of spec.requiredJsonKeys) {
			const cleaned = keyPath.trim();
			if (!cleaned) continue;
			const ok = jsonObjects.some((obj) => hasNestedKey(obj, cleaned));
			results.push({
				id: `json:${cleaned}`,
				label: `JSON key "${cleaned}"`,
				passed: ok,
				detail:
					jsonObjects.length === 0
						? 'No valid JSON block found in rendered prompt.'
						: ok
							? `Key "${cleaned}" present in JSON block.`
							: `Key "${cleaned}" missing from JSON block.`,
			});
		}
	}

	const passedCount = results.filter((r) => r.passed).length;
	const failedCount = results.length - passedCount;
	return {
		passed: failedCount === 0,
		passedCount,
		failedCount,
		results,
	};
}

// --- Pro: Batch matrix export ---

export function expandMatrixCombinations(
	matrixInput: Readonly<Record<string, readonly string[]>>,
	maxVariants = 64,
): { readonly combinations: readonly Record<string, string>[]; readonly total: number; readonly truncated: boolean } {
	const entries = Object.entries(matrixInput)
		.map(([k, vals]) => [k, vals.map((v) => v.trim()).filter((v) => v.length > 0)] as const)
		.filter(([, vals]) => vals.length > 0);

	if (entries.length === 0) {
		return { combinations: [{}], total: 1, truncated: false };
	}

	let total = 1;
	for (const [, vals] of entries) {
		total *= vals.length;
	}

	const combinations: Record<string, string>[] = [];
	const cap = Math.max(1, maxVariants);

	const walk = (idx: number, current: Record<string, string>): void => {
		if (combinations.length >= cap) return;
		if (idx >= entries.length) {
			combinations.push({ ...current });
			return;
		}
		const [key, vals] = entries[idx]!;
		for (const val of vals) {
			if (combinations.length >= cap) return;
			current[key] = val;
			walk(idx + 1, current);
		}
	};

	walk(0, {});
	return { combinations, total, truncated: total > combinations.length };
}

export function generatePromptMatrix(
	markdown: string,
	matrixInput: Readonly<Record<string, readonly string[]>>,
	options: {
		readonly baseValues?: Readonly<Record<string, string>>;
		readonly assertions?: AssertionSpec;
		readonly maxVariants?: number;
		readonly fallbackName?: string;
	} = {},
): MatrixExportResult {
	const parsed = parsePromptNote(markdown, options.fallbackName ?? 'prompt');
	const { combinations, total, truncated } = expandMatrixCombinations(matrixInput, options.maxVariants ?? 64);

	const variants: MatrixVariantResult[] = combinations.map((combo, index) => {
		const merged: Record<string, string> = {
			...parsed.defaultVars,
			...(options.baseValues ?? {}),
			...combo,
		};
		const rendered = renderPrompt(parsed.body, merged, { stripFrontmatter: false, useDefaults: true });
		const tokens = estimateTokens(rendered.rendered).tokens;
		const secrets = detectSecretLeaks(rendered.rendered).length;
		const assertionSummary = options.assertions
			? evaluateAssertions(rendered.rendered, options.assertions)
			: null;

		return {
			index: index + 1,
			values: combo,
			rendered: rendered.rendered,
			tokens,
			unresolvedCount: rendered.unresolved.length,
			secretCount: secrets,
			assertionsPassed: assertionSummary ? assertionSummary.passed : true,
		};
	});

	return {
		promptId: parsed.promptId,
		totalCombinations: total,
		truncated,
		variants,
	};
}

export function exportMatrixAsJson(result: MatrixExportResult): string {
	return `${JSON.stringify(result, null, 2)}\n`;
}

export function exportMatrixAsMarkdown(result: MatrixExportResult): string {
	const lines: string[] = [
		`# Prompt variant matrix: ${result.promptId}`,
		'',
		`- Total combinations: ${result.totalCombinations}${result.truncated ? ` (exported first ${result.variants.length})` : ''}`,
		'',
		'| # | Variables | Tokens | Unresolved | Secrets | Assertions |',
		'|---|---|---:|---:|---:|---|',
	];

	for (const v of result.variants) {
		const varsSummary = Object.entries(v.values)
			.map(([k, val]) => `${k}=${val}`)
			.join(', ') || '(default)';
		lines.push(
			`| ${v.index} | ${varsSummary.replace(/\|/g, '\\|')} | ${v.tokens} | ${v.unresolvedCount} | ${v.secretCount} | ${v.assertionsPassed ? 'PASS' : 'FAIL'} |`,
		);
	}

	for (const v of result.variants) {
		const varsSummary = Object.entries(v.values)
			.map(([k, val]) => `${k}=${val}`)
			.join(', ') || '(default)';
		lines.push('', `## Variant ${v.index}: ${varsSummary}`, '', '```markdown', normalizeEol(v.rendered).trimEnd(), '```');
	}

	return `${lines.join('\n')}\n`;
}

// --- Golden vector spec entrypoint ---

export interface PromptBenchSpecInput {
	readonly markdown: string;
	readonly values?: Record<string, string>;
	readonly maxSectionTokens?: number;
	readonly maxTotalTokens?: number;
	readonly compareWith?: string;
	readonly assertions?: AssertionSpec;
	readonly matrix?: Record<string, string[]>;
}

export interface PromptBenchSpecOutput {
	readonly isPromptNote: boolean;
	readonly promptId: string;
	readonly variableNames: string[];
	readonly unresolved: string[];
	readonly eol: Eol;
	readonly tokens: number;
	readonly sectionCount: number;
	readonly secretLeakCount: number;
	readonly oversizedSectionCount: number;
	readonly diffAdded?: number;
	readonly diffRemoved?: number;
	readonly diffModified?: number;
	readonly assertionsPassed?: boolean;
	readonly assertionFailedCount?: number;
	readonly matrixVariantCount?: number;
}

export function evaluatePromptBenchForSpec(input: PromptBenchSpecInput): PromptBenchSpecOutput {
	const parsed = parsePromptNote(input.markdown, 'spec-prompt');
	const rendered = renderPrompt(parsed.body, input.values ?? {}, { useDefaults: true });
	const est = estimateTokens(rendered.rendered);
	const sections = estimateSectionTokens(rendered.rendered);
	const lint = lintPrompt(rendered.rendered, {
		maxSectionTokens: input.maxSectionTokens ?? 1500,
		maxTotalTokens: input.maxTotalTokens ?? 8000,
		unresolvedOccurrences: rendered.unresolvedOccurrences,
	});

	const out: {
		isPromptNote: boolean;
		promptId: string;
		variableNames: string[];
		unresolved: string[];
		eol: Eol;
		tokens: number;
		sectionCount: number;
		secretLeakCount: number;
		oversizedSectionCount: number;
		diffAdded?: number;
		diffRemoved?: number;
		diffModified?: number;
		assertionsPassed?: boolean;
		assertionFailedCount?: number;
		matrixVariantCount?: number;
	} = {
		isPromptNote: parsed.isPromptNote,
		promptId: parsed.promptId,
		variableNames: parsed.variables.map((v) => v.name),
		unresolved: [...rendered.unresolved],
		eol: rendered.eol,
		tokens: est.tokens,
		sectionCount: sections.length,
		secretLeakCount: lint.filter((f) => f.code === 'secret-leak').length,
		oversizedSectionCount: lint.filter((f) => f.code === 'oversized-section').length,
	};

	if (input.compareWith !== undefined) {
		const diff = computeSideBySideDiff(input.compareWith, rendered.rendered);
		out.diffAdded = diff.added;
		out.diffRemoved = diff.removed;
		out.diffModified = diff.modified;
	}

	if (input.assertions) {
		const summary = evaluateAssertions(rendered.rendered, input.assertions);
		out.assertionsPassed = summary.passed;
		out.assertionFailedCount = summary.failedCount;
	}

	if (input.matrix) {
		const matrixResult = generatePromptMatrix(input.markdown, input.matrix, {
			baseValues: input.values,
			assertions: input.assertions,
		});
		out.matrixVariantCount = matrixResult.variants.length;
	}

	return out;
}
