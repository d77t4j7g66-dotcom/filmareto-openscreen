// The line engine keeps a drawn emphasis range on one line; with no look or no drawn entry it runs
// as it always did.

import { describe, expect, it } from "vitest";
import {
	captionLanePlacements,
	captionLinesByAsset,
	captionPhrases,
	deriveCaptionCues,
	deriveCaptionLayers,
} from "./cues";
import { emphasisDocument, entry } from "./emphasis/emphasisDocument.testutil";
import type { EmphasisEntry } from "./emphasis/model";
import { captionRows } from "./rows";
import { getCaptionSettings } from "./settings";

function linesOf(doc: ReturnType<typeof emphasisDocument>) {
	const settings = getCaptionSettings(doc, 9 / 16);
	const { placements } = captionLanePlacements(doc, settings);
	const lines = captionLinesByAsset(doc, settings, {}, placements, captionPhrases(doc));
	return (lines.get("asset_1") ?? []).map(({ text, startSec, endSec }) => ({
		text,
		startSec,
		endSec,
	}));
}

const BOX = [entry("emph_1", "w3", "w4", "box")];

describe("captionLinesByAsset with emphasis", () => {
	it("keeps a kept range whole", () => {
		const lines = linesOf(emphasisDocument({ entries: BOX }));
		expect(lines[0]).toEqual({ text: "ΦΤΑΙΕΙ ΤΟ ΠΡΩΤΟ ΚΑΡΕ", startSec: 0, endSec: 1.6 });
		expect(lines[1]).toEqual({ text: "ΚΑΙ ΟΧΙ", startSec: 1.6, endSec: 2.4 });
	});

	it("leaves the rest unchanged", () => {
		const plain = linesOf(emphasisDocument());
		const lines = linesOf(emphasisDocument({ entries: BOX }));
		expect(lines.slice(2)).toEqual(plain.slice(plain.findIndex((l) => l.text.startsWith("Ο "))));
	});

	it("is the plain lines for a suggestion or with no look", () => {
		const plain = linesOf(emphasisDocument());
		expect(
			linesOf(
				emphasisDocument({ entries: [entry("emph_1", "w3", "w4", "box", { suggested: true })] }),
			),
		).toEqual(plain);
		expect(linesOf(emphasisDocument({ look: null, entries: BOX }))).toEqual(
			linesOf(emphasisDocument({ look: null })),
		);
	});

	it("lets his cut win", () => {
		const doc = emphasisDocument({
			entries: BOX,
			extra: (d) => ({
				...d,
				transcripts: d.transcripts.map((t) => ({
					...t,
					words: t.words.map((w) => (w.id === "w3" ? { ...w, caption: { breakAfter: true } } : w)),
				})),
			}),
		});
		const texts = linesOf(doc).map((l) => l.text);
		expect(texts[0]).toBe("ΦΤΑΙΕΙ ΤΟ ΠΡΩΤΟ");
		expect(texts[1]).toBe("ΚΑΡΕ ΚΑΙ ΟΧΙ");
	});
});

type Doc = ReturnType<typeof emphasisDocument>;

function layersOf(doc: Doc) {
	return deriveCaptionLayers(doc, getCaptionSettings(doc, 9 / 16), {});
}

function cuesOf(doc: Doc) {
	return deriveCaptionCues(doc, getCaptionSettings(doc, 9 / 16), {});
}

describe("deriveCaptionLayers", () => {
	it("is today's cues and no pieces with nothing drawn", () => {
		const cases: Array<[string | null, EmphasisEntry]> = [
			["filmareto", entry("emph_1", "w3", "w4", "box", { suggested: true })],
			[null, entry("emph_1", "w3", "w4", "box")],
			["plain", entry("emph_1", "w3", "w4", "box")],
			["filmareto", entry("emph_1", "w3", "w3", "capitals")],
		];
		for (const [look, kept] of cases) {
			const layers = layersOf(emphasisDocument({ look, entries: [kept] }));
			expect(layers.cues).toEqual(cuesOf(emphasisDocument({ look })));
			expect(layers.pieces).toEqual([]);
		}
	});

	it("steps the subtitle aside for a box and gives one piece", () => {
		const { cues, pieces } = layersOf(emphasisDocument({ entries: BOX }));
		expect(cues.map((c) => c.text)).toEqual([
			"ΚΑΙ ΟΧΙ",
			"Ο ΑΛΓΟΡΙΘΜΟΣ",
			"ΕΧΩ 10 ΠΕΛΑΤΕΣ",
			"ΣΗΜΕΡΑ",
			"ΠΟΤΕ",
			"ΜΗΝ ΤΟ ΞΕΧΑΣΕΙΣ",
		]);
		expect(pieces).toHaveLength(1);
		expect(pieces[0]).toMatchObject({
			startMs: 0,
			endMs: 1600,
			aboveStartMs: 0,
			bigStartMs: 800,
			index: 0,
			entrance: true,
			exit: true,
		});
	});

	it("draws a counter and a wide on the later lines", () => {
		const counter = layersOf(
			emphasisDocument({ entries: [entry("emph_1", "w10", "w11", "counter")] }),
		);
		expect(counter.pieces[0]).toMatchObject({ startMs: 9600, endMs: 10800, bigStartMs: 10000 });
		expect(counter.cues.map((c) => c.text)).not.toContain("ΕΧΩ 10 ΠΕΛΑΤΕΣ");
		const wide = layersOf(emphasisDocument({ entries: [entry("emph_1", "w12", "w12", "wide")] }));
		expect(wide.pieces[0]).toMatchObject({ startMs: 10800, endMs: 12400 });
	});

	it("never stays over the next line", () => {
		const { pieces } = layersOf(
			emphasisDocument({ entries: [entry("emph_1", "w13", "w13", "wide")] }),
		);
		expect(pieces[0].startMs).toBe(20000);
		expect(pieces[0].endMs).toBe(20400);
	});

	it("marks a key word in the line, not as a piece", () => {
		const entries = [entry("emph_1", "w8", "w8", "key-word")];
		const plain = cuesOf(emphasisDocument({ look: "editorial" }));
		const editorial = layersOf(emphasisDocument({ look: "editorial", entries }));
		expect(editorial.pieces).toEqual([]);
		const marked = editorial.cues.find((c) => c.text === "ο αλγόριθμος");
		expect(marked?.inlineAt).toEqual([1]);
		expect(editorial.cues.filter((c) => c !== marked)).toEqual(
			plain.filter((c) => c.text !== "ο αλγόριθμος"),
		);
		const filmareto = layersOf(emphasisDocument({ entries }));
		expect(filmareto.cues.find((c) => c.text === "Ο ΑΛΓΟΡΙΘΜΟΣ")?.inlineAt).toEqual([1]);
		const none = layersOf(emphasisDocument({ look: "plain", entries }));
		expect(none.cues.some((c) => c.inlineAt)).toBe(false);
	});

	it("marks the inline word on the cue's words", () => {
		const doc = emphasisDocument({
			look: "editorial",
			entries: [entry("emph_1", "w8", "w8", "key-word")],
		});
		const cue = layersOf(doc).cues.find((c) => c.text === "ο αλγόριθμος");
		if (cue?.words) expect(cue.words.map((w) => w.inline === true)).toEqual([false, true]);
	});

	it("splits a piece at a clip seam", () => {
		const doc = emphasisDocument({
			entries: BOX,
			extra: (d) => ({
				...d,
				timeline: {
					...d.timeline,
					clips: [
						{ ...d.timeline.clips[0], sourceEndSec: 0.6, timelineEndSec: 0.6 },
						{
							...d.timeline.clips[0],
							id: "clip_2",
							sourceStartSec: 0.6,
							timelineStartSec: 0.6,
						},
					],
				},
			}),
		});
		const { pieces } = layersOf(doc);
		expect(pieces).toHaveLength(2);
		expect(pieces[0]).toMatchObject({
			index: 0,
			entrance: true,
			exit: false,
			startMs: 0,
			endMs: 600,
		});
		expect(pieces[1]).toMatchObject({ index: 1, entrance: false, exit: true, startMs: 600 });
	});

	it("leaves a hidden word out of the core", () => {
		const doc = emphasisDocument({
			entries: BOX,
			extra: (d) => ({
				...d,
				transcripts: d.transcripts.map((t) => ({
					...t,
					words: t.words.map((w) => (w.id === "w4" ? { ...w, caption: { hidden: true } } : w)),
				})),
			}),
		});
		const { pieces } = layersOf(doc);
		expect(pieces[0].block.core.map((w) => w.wordId)).toEqual(["w3"]);
	});

	it("covers the second of two entries in one line, in the rows", () => {
		const doc = emphasisDocument({
			entries: [entry("emph_1", "w1", "w1", "wide"), entry("emph_2", "w3", "w3", "wide")],
		});
		const settings = getCaptionSettings(doc, 9 / 16);
		const row = captionRows(doc, settings, new Set())[0];
		expect(row.emphasis?.map((e) => [e.entryId, e.off])).toEqual([
			["emph_1", false],
			["emph_2", "covered"],
		]);
		expect(row.words.find((w) => w.wordId === "w3")?.emphasis?.off).toBe("covered");
	});
});
