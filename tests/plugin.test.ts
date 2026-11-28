import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, normalizeSettings, parseCommaList } from '../src/settings';
import { isPro, proGoUrl, resetPro, SPONSORS } from '../src/pro';

describe('settings normalization and Pro helpers', () => {
	it('returns defaults for null or corrupted saved data', () => {
		expect(normalizeSettings(null)).toEqual(DEFAULT_SETTINGS);
		expect(normalizeSettings(undefined)).toEqual(DEFAULT_SETTINGS);

		const normalized = normalizeSettings({
			defaultTarget: 'unknown-target' as never,
			maxSectionTokens: -50,
			maxTotalTokens: 9999999,
			snapshotsFolder: '///My Snapshots///',
			matrixExportFolder: '  ',
			defaultAssertionMaxTokens: -10,
		});

		expect(normalized.defaultTarget).toBe('claude-code');
		expect(normalized.maxSectionTokens).toBe(50);
		expect(normalized.maxTotalTokens).toBe(200000);
		expect(normalized.snapshotsFolder).toBe('My Snapshots');
		expect(normalized.matrixExportFolder).toBe(DEFAULT_SETTINGS.matrixExportFolder);
		expect(normalized.defaultAssertionMaxTokens).toBe(0);
	});

	it('parses comma-separated lists cleanly', () => {
		expect(parseCommaList(' Context , Constraints ,, Output ')).toEqual(['Context', 'Constraints', 'Output']);
		expect(parseCommaList('   ')).toEqual([]);
	});

	it('generates NoteMods pro redirect links without hardcoded GitHub Sponsors URLs', () => {
		expect(proGoUrl('settings')).toBe('https://notemods.com/pro/go?p=agent-prompt-bench&s=settings');
		expect(proGoUrl('modal')).toBe('https://notemods.com/pro/go?p=agent-prompt-bench&s=modal');
		expect(SPONSORS.sponsorLogin).toBe('theluckystrike');
		resetPro();
		expect(isPro()).toBe(false);
	});
});
