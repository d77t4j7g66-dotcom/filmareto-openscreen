import { describe, expect, it } from "vitest";
import { captionStylePatch, getStoredCaptionSettings } from "../captions/settings";
import { type AxcutDocument, documentSchema } from "../schema";
import { builtInLook } from "./catalog";
import { fixtureDocument } from "./lookDocument.testutil";
import type { Look } from "./model";
import { withDefaultLookForEdit, withLook } from "./project";
import { lookKindForAspect, readProjectLook } from "./read";

const filmareto = (): Look => {
	const look = builtInLook("filmareto");
	if (!look) throw new Error("no built-in look filmareto");
	return look;
};

/** The project's stored caption blob as it is written, before any reader has touched it. */
function rawCaptions(doc: AxcutDocument): Record<string, unknown> {
	const legacy = doc.legacyEditor as Record<string, unknown> | null;
	return legacy?.captions as Record<string, unknown>;
}

/** A document with `value` as its `project.look`, whatever that is. */
function withRawLook(value: unknown): AxcutDocument {
	const doc = fixtureDocument();
	return { ...doc, project: { ...doc.project, look: value } };
}

describe("readProjectLook", () => {
	it("is null for a document with no look", () => {
		expect(readProjectLook(fixtureDocument())).toBeNull();
	});

	it("is null for no document at all", () => {
		expect(readProjectLook(null)).toBeNull();
		expect(readProjectLook(undefined)).toBeNull();
	});

	it("is null for a look that is garbage", () => {
		expect(readProjectLook(withRawLook("garbage"))).toBeNull();
		expect(readProjectLook(withRawLook(42))).toBeNull();
		expect(readProjectLook(withRawLook([]))).toBeNull();
		expect(readProjectLook(withRawLook({ version: 1 }))).toBeNull();
	});

	it("is null for a look from a newer build", () => {
		expect(readProjectLook(withRawLook({ ...filmareto(), version: 2 }))).toBeNull();
	});

	it("returns the look for a good one", () => {
		expect(readProjectLook(withRawLook(filmareto()))).toEqual(filmareto());
	});

	it("reads a new object every time, so a caller cannot change the stored look", () => {
		const doc = withRawLook(filmareto());
		const first = readProjectLook(doc);
		expect(first).not.toBeNull();
		if (!first) return;
		first.subtitle.fontSize = 99;
		expect(readProjectLook(doc)?.subtitle.fontSize).toBe(filmareto().subtitle.fontSize);
	});
});

describe("lookKindForAspect", () => {
	it("is portrait below 3:2 and landscape from it", () => {
		expect(lookKindForAspect(9 / 16)).toBe("portrait");
		expect(lookKindForAspect(1)).toBe("portrait");
		expect(lookKindForAspect(4 / 3)).toBe("portrait");
		expect(lookKindForAspect(16 / 9)).toBe("landscape");
		expect(lookKindForAspect(1.5)).toBe("landscape");
	});
});

describe("withLook", () => {
	it("stores a deep copy of the look in the project", () => {
		const look = filmareto();
		const after = withLook(fixtureDocument(), look);
		expect(after.project.look).toEqual(look);
		expect(after.project.look).not.toBe(look);
		const stored = after.project.look as Look;
		expect(stored.subtitle).not.toBe(look.subtitle);
		expect(stored.positions.portrait).not.toBe(look.positions.portrait);
		expect(stored.emphasis.kinds).not.toBe(look.emphasis.kinds);
		// Changing the look it was given afterwards must not change what the project holds.
		look.subtitle.fontSize = 99;
		look.emphasis.kinds.push("invert");
		expect(readProjectLook(after)).toEqual(filmareto());
	});

	it("replaces the look the project had", () => {
		const neon = builtInLook("neon");
		if (!neon) throw new Error("no built-in look neon");
		const after = withLook(withLook(fixtureDocument(), filmareto()), neon);
		expect(readProjectLook(after)).toEqual(neon);
	});

	it("sets the line rules to plugin and the language to the transcript's own, whatever was stored", () => {
		const before = fixtureDocument({
			captions: { enabled: true, lineRules: "legacy", language: "fr", fontSize: 99 },
		});
		expect(getStoredCaptionSettings(before)).toMatchObject({ lineRules: "legacy", language: "fr" });

		const after = withLook(before, filmareto());
		expect(getStoredCaptionSettings(after)).toMatchObject({ lineRules: "plugin", language: null });
		expect(rawCaptions(after).lineRules).toBe("plugin");
		expect(rawCaptions(after).language).toBeNull();
	});

	it("adds exactly those two keys to the stored blob and keeps every other", () => {
		const blob = {
			enabled: true,
			captionLane: "voiceover",
			avoidFace: false,
			emoji: true,
			fontSize: 99,
			language: "fr",
			unknownKey: { kept: true },
		};
		const before = fixtureDocument({ captions: blob, captionTranslations: { fr: {} } });
		const after = withLook(before, filmareto());

		expect(Object.keys(rawCaptions(after)).sort()).toEqual(
			[...new Set([...Object.keys(blob), "lineRules", "language"])].sort(),
		);
		expect(rawCaptions(after)).toEqual({ ...blob, lineRules: "plugin", language: null });
		// The rest of the passthrough blob is left alone, the translation data included.
		expect(after.legacyEditor).toEqual({
			captions: { ...blob, lineRules: "plugin", language: null },
			captionTranslations: { fr: {} },
		});
	});

	it("keeps the captions on or off, the lane, the face guard and Claude's emoji as they were", () => {
		const before = fixtureDocument({
			captions: { enabled: true, captionLane: "voiceover", avoidFace: false, emoji: true },
		});
		const after = getStoredCaptionSettings(withLook(before, filmareto()));
		const was = getStoredCaptionSettings(before);
		expect(after.enabled).toBe(true);
		expect(after.captionLane).toBe("voiceover");
		expect(after.avoidFace).toBe(false);
		expect(after.emoji).toBe(true);
		expect({
			enabled: after.enabled,
			captionLane: after.captionLane,
			avoidFace: after.avoidFace,
			emoji: after.emoji,
		}).toEqual({
			enabled: was.enabled,
			captionLane: was.captionLane,
			avoidFace: was.avoidFace,
			emoji: was.emoji,
		});
	});

	it("does not fill in the defaults of a document that had no blob", () => {
		const after = withLook(fixtureDocument(), filmareto());
		expect(after.legacyEditor).toEqual({ captions: { lineRules: "plugin", language: null } });
	});

	it("starts a blob of its own where the stored captions are not an object", () => {
		const after = withLook(fixtureDocument({ captions: "garbage", speedRegions: [] }), filmareto());
		expect(after.legacyEditor).toEqual({
			captions: { lineRules: "plugin", language: null },
			speedRegions: [],
		});
	});

	it("leaves every transcript flag and the transcripts alone", () => {
		const doc = fixtureDocument({ captions: { enabled: true } });
		const [transcript] = doc.transcripts;
		const flagged = documentSchema.parse({
			...doc,
			transcripts: [
				{
					...transcript,
					words: transcript.words.map((word) =>
						word.id === "w2"
							? { ...word, caption: { breakAfter: true } }
							: word.id === "w3"
								? { ...word, caption: { noBreak: true, hidden: true } }
								: word,
					),
				},
			],
		});
		const after = withLook(flagged, filmareto());
		expect(after.transcripts).toEqual(flagged.transcripts);
		expect(after.transcripts[0].words[1].caption).toEqual({ breakAfter: true });
		expect(after.transcripts[0].words[2].caption).toEqual({ noBreak: true, hidden: true });
	});

	it("returns a new document and never changes the old one", () => {
		const before = fixtureDocument({ captions: { enabled: true, language: "fr" } });
		const snapshot = structuredClone(before);
		const after = withLook(before, filmareto());
		expect(after).not.toBe(before);
		expect(after.project).not.toBe(before.project);
		expect(after.legacyEditor).not.toBe(before.legacyEditor);
		expect(before).toEqual(snapshot);
		expect("look" in before.project).toBe(false);
	});

	it("survives the schema and a JSON round trip", () => {
		const after = withLook(fixtureDocument({ captions: { enabled: true } }), filmareto());
		expect(documentSchema.parse(after).project.look).toEqual(filmareto());
		const viaJson = JSON.parse(JSON.stringify(after));
		expect(documentSchema.parse(viaJson).project.look).toEqual(filmareto());
		expect(readProjectLook(documentSchema.parse(viaJson))).toEqual(filmareto());
	});
});

describe("the document schema and a look", () => {
	it("keeps a project that has no look as it was", () => {
		expect("look" in fixtureDocument().project).toBe(false);
	});

	it("never refuses a file because of what is in project.look", () => {
		const base = fixtureDocument();
		for (const look of ["garbage", 42, null, [], { version: 99, whatever: true }]) {
			const parsed = documentSchema.safeParse({ ...base, project: { ...base.project, look } });
			expect(parsed.success).toBe(true);
			expect(readProjectLook(parsed.success ? parsed.data : null)).toBeNull();
		}
	});
});

describe("withDefaultLookForEdit", () => {
	it("gives a project with the classic defaults the default look", () => {
		const doc = fixtureDocument({ captions: { enabled: true } });
		const after = withDefaultLookForEdit(doc, 9 / 16);
		expect(readProjectLook(after)).toEqual(filmareto());
		// It is the same step as choosing the look: the line rules and the transcript's own words.
		expect(getStoredCaptionSettings(after)).toMatchObject({ lineRules: "plugin", language: null });
	});

	it("gives one with no stored captions at all the default look too", () => {
		expect(readProjectLook(withDefaultLookForEdit(fixtureDocument(), 16 / 9))?.id).toBe(
			"filmareto",
		);
	});

	it("returns the same document for a project with another old style", () => {
		const doc = fixtureDocument({
			captions: { enabled: true, ...captionStylePatch("tiktok", 9 / 16) },
		});
		expect(withDefaultLookForEdit(doc, 9 / 16)).toBe(doc);
		expect(readProjectLook(doc)).toBeNull();
	});

	it("returns the same document for a project that already has a look", () => {
		const neon = builtInLook("neon");
		if (!neon) throw new Error("no built-in look neon");
		const doc = withLook(fixtureDocument({ captions: { enabled: true } }), neon);
		expect(withDefaultLookForEdit(doc, 9 / 16)).toBe(doc);
		expect(readProjectLook(doc)?.id).toBe("neon");
	});
});
