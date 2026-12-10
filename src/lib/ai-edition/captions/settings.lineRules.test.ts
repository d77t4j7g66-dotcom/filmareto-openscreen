import { describe, expect, it } from "vitest";
import { type AxcutDocument, createEmptyDocument } from "../schema";
import {
	CAPTION_STYLES,
	type CaptionPlate,
	type CaptionStyleId,
	captionPlatePatch,
	captionStylePatch,
	DEFAULT_CAPTION_SETTINGS,
	getCaptionSettings,
	patchCaptionSettings,
} from "./settings";

function emptyDoc(): AxcutDocument {
	return createEmptyDocument({ projectId: "p1", title: "Lines" });
}

/** A project whose captions were set up before the line rules existed: a stored blob that
 *  has never heard of `lineRules`. Built by hand, because writing it through
 *  `patchCaptionSettings` would stamp the new field on it. */
function docWithStoredCaptions(
	captions: Record<string, unknown> = { enabled: true },
): AxcutDocument {
	return { ...emptyDoc(), legacyEditor: { captions } };
}

describe("line rules in the caption settings", () => {
	it("gives a new project, with no stored captions, the plugin rules", () => {
		expect(getCaptionSettings(emptyDoc()).lineRules).toBe("plugin");
		expect(getCaptionSettings(null).lineRules).toBe("plugin");
	});

	it("keeps a project that already stores captions on the legacy rules", () => {
		expect(getCaptionSettings(docWithStoredCaptions()).lineRules).toBe("legacy");
	});

	it("reads a stored choice as it is", () => {
		expect(getCaptionSettings(docWithStoredCaptions({ lineRules: "plugin" })).lineRules).toBe(
			"plugin",
		);
		expect(getCaptionSettings(docWithStoredCaptions({ lineRules: "legacy" })).lineRules).toBe(
			"legacy",
		);
	});

	it("reads an unknown stored value as legacy", () => {
		expect(getCaptionSettings(docWithStoredCaptions({ lineRules: "hybrid" })).lineRules).toBe(
			"legacy",
		);
	});

	it("does not move a legacy project to the plugin rules on an unrelated change", () => {
		const next = patchCaptionSettings(docWithStoredCaptions(), { fontSize: 60 });
		expect(getCaptionSettings(next).fontSize).toBe(60);
		expect(getCaptionSettings(next).lineRules).toBe("legacy");
	});

	it("moves a legacy project to the plugin rules when asked", () => {
		const next = patchCaptionSettings(docWithStoredCaptions(), { lineRules: "plugin" });
		expect(getCaptionSettings(next).lineRules).toBe("plugin");
	});

	it("has the defaults of the plugin: 22 characters, ?!; kept, break at a sentence end", () => {
		for (const settings of [
			getCaptionSettings(emptyDoc()),
			getCaptionSettings(docWithStoredCaptions()),
			DEFAULT_CAPTION_SETTINGS,
		]) {
			expect(settings.maxCharsPerLine).toBe(22);
			expect(settings.keepPunctuation).toBe("?!;");
			expect(settings.breakAtPunctuation).toBe(true);
		}
	});

	it("reads stored values for the three line settings", () => {
		const settings = getCaptionSettings(
			docWithStoredCaptions({
				maxCharsPerLine: 30,
				keepPunctuation: "?",
				breakAtPunctuation: false,
			}),
		);
		expect(settings.maxCharsPerLine).toBe(30);
		expect(settings.keepPunctuation).toBe("?");
		expect(settings.breakAtPunctuation).toBe(false);
	});

	it("reads an empty keepPunctuation as keeping none, not as the default", () => {
		expect(getCaptionSettings(docWithStoredCaptions({ keepPunctuation: "" })).keepPunctuation).toBe(
			"",
		);
	});

	it("falls back to the defaults for stored values of the wrong type", () => {
		const settings = getCaptionSettings(
			docWithStoredCaptions({
				maxCharsPerLine: "wide",
				keepPunctuation: 3,
				breakAtPunctuation: "yes",
			}),
		);
		expect(settings.maxCharsPerLine).toBe(22);
		expect(settings.keepPunctuation).toBe("?!;");
		expect(settings.breakAtPunctuation).toBe(true);
	});

	it("clamps maxCharsPerLine to 8..60 and rounds it", () => {
		const read = (value: unknown) =>
			getCaptionSettings(docWithStoredCaptions({ maxCharsPerLine: value })).maxCharsPerLine;
		expect(read(3)).toBe(8);
		expect(read(8)).toBe(8);
		expect(read(60)).toBe(60);
		expect(read(200)).toBe(60);
		expect(read(22.6)).toBe(23);
	});

	it("keeps a legacy project and its line length when a style or a plate is picked", () => {
		// The defaults now say "plugin" and 22: a patch built from them, or from a full
		// snapshot of the settings, would move every legacy project and reset its line length.
		const stored = { enabled: true, maxCharsPerLine: 30, keepPunctuation: "?" };
		for (const id of Object.keys(CAPTION_STYLES) as CaptionStyleId[]) {
			for (const aspect of [16 / 9, 9 / 16]) {
				const next = patchCaptionSettings(
					docWithStoredCaptions(stored),
					captionStylePatch(id, aspect),
					aspect,
				);
				const settings = getCaptionSettings(next, aspect);
				expect(settings.lineRules, id).toBe("legacy");
				expect(settings.maxCharsPerLine, id).toBe(30);
				expect(settings.keepPunctuation, id).toBe("?");
			}
		}
		for (const plate of ["none", "dark", "light"] as CaptionPlate[]) {
			const doc = docWithStoredCaptions(stored);
			const next = patchCaptionSettings(doc, captionPlatePatch(getCaptionSettings(doc), plate));
			expect(getCaptionSettings(next).lineRules, plate).toBe("legacy");
			expect(getCaptionSettings(next).maxCharsPerLine, plate).toBe(30);
		}
	});
});

describe("the words per line on the plugin rules", () => {
	const read = (captions: Record<string, unknown>) =>
		getCaptionSettings(docWithStoredCaptions({ enabled: true, ...captions }));

	it("keeps a stored maximum below the stored minimum: the line engine reads only the maximum", () => {
		const settings = read({ lineRules: "plugin", minWordsPerLine: 2, maxWordsPerLine: 1 });
		expect(settings.maxWordsPerLine).toBe(1);
	});

	it("clamps the minimum to the maximum instead", () => {
		expect(read({ lineRules: "plugin", minWordsPerLine: 2, maxWordsPerLine: 1 })).toMatchObject({
			minWordsPerLine: 1,
			maxWordsPerLine: 1,
		});
		expect(read({ lineRules: "plugin", minWordsPerLine: 5, maxWordsPerLine: 3 })).toMatchObject({
			minWordsPerLine: 3,
			maxWordsPerLine: 3,
		});
	});

	it("reads a pair that is in order as it is stored", () => {
		expect(read({ lineRules: "plugin", minWordsPerLine: 2, maxWordsPerLine: 7 })).toMatchObject({
			minWordsPerLine: 2,
			maxWordsPerLine: 7,
		});
		expect(read({ lineRules: "plugin", minWordsPerLine: 1, maxWordsPerLine: 1 })).toMatchObject({
			minWordsPerLine: 1,
			maxWordsPerLine: 1,
		});
	});

	it("reads it that way while a translation is shown too: the rules are the plugin's", () => {
		const settings = read({
			lineRules: "plugin",
			language: "fr",
			minWordsPerLine: 2,
			maxWordsPerLine: 1,
		});
		expect(settings.maxWordsPerLine).toBe(1);
	});

	it("keeps a stored 1 through a patch of the maximum alone", () => {
		const doc = docWithStoredCaptions({ enabled: true, lineRules: "plugin", minWordsPerLine: 3 });
		const next = patchCaptionSettings(doc, { maxWordsPerLine: 1 });
		expect(getCaptionSettings(next).maxWordsPerLine).toBe(1);
	});

	it("still reads the legacy rules as before: a maximum under the minimum is swapped up", () => {
		expect(read({ minWordsPerLine: 2, maxWordsPerLine: 1 })).toMatchObject({
			lineRules: "legacy",
			minWordsPerLine: 1,
			maxWordsPerLine: 2,
		});
		expect(read({ lineRules: "legacy", minWordsPerLine: 9, maxWordsPerLine: 3 })).toMatchObject({
			minWordsPerLine: 3,
			maxWordsPerLine: 9,
		});
	});
});
