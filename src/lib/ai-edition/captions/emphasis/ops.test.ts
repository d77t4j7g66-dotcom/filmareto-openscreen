import { describe, expect, it } from "vitest";
import type { AxcutDocument } from "../../schema";
import { EMPHASIS_ASSET_ID, emphasisDocument, entry } from "./emphasisDocument.testutil";
import { readEmphasis } from "./model";
import {
	changeCaptionEmphasisKind,
	clearCaptionSuggestions,
	EmphasisError,
	keepCaptionEmphasis,
	removeCaptionEmphasis,
	setCaptionEmphasis,
} from "./ops";

const A = EMPHASIS_ASSET_ID;
const on = (from: string, to = from) => ({ assetId: A, fromWordId: from, toWordId: to });
const list = (doc: AxcutDocument) => doc.transcripts[0].emphasis;

describe("setCaptionEmphasis", () => {
	it("writes the entry to the transcript and the legacy mirror, words untouched", () => {
		const doc = emphasisDocument();
		const next = setCaptionEmphasis(doc, on("w3", "w4"), "box");
		const expected = [
			{ id: "emph_1", fromWordId: "w3", toWordId: "w4", kind: "box", suggested: false },
		];
		expect(list(next)).toEqual(expected);
		expect(next.transcript?.emphasis).toEqual(expected);
		expect(next.transcripts[0].words).toEqual(doc.transcripts[0].words);
		expect(setCaptionEmphasis(next, on("w3", "w4"), "box")).toBe(next);
	});

	it("replaces what it touches and keeps the rest", () => {
		const doc = emphasisDocument({
			entries: [
				entry("emph_1", "w3", "w4", "box"),
				entry("emph_2", "w10", "w11", "box", { suggested: true }),
				entry("emph_3", "w13", "w13", "wide"),
			],
		});
		const next = setCaptionEmphasis(doc, on("w4"), "wide");
		expect(
			readEmphasis(next.transcripts[0]).map((e) => [e.id, e.fromWordId, e.toWordId, e.kind]),
		).toEqual([
			["emph_4", "w4", "w4", "wide"],
			["emph_2", "w10", "w11", "box"],
			["emph_3", "w13", "w13", "wide"],
		]);
	});

	it("picks the kind and narrows the range in auto", () => {
		const doc = emphasisDocument();
		const pick = (from: string, to: string, d = doc) =>
			readEmphasis(setCaptionEmphasis(d, on(from, to), "auto").transcripts[0])[0];
		expect(pick("w3", "w4")).toMatchObject({ kind: "box", fromWordId: "w3", toWordId: "w4" });
		expect(pick("w8", "w8")).toMatchObject({ kind: "key-word", fromWordId: "w8", toWordId: "w8" });
		expect(pick("w3", "w6")).toMatchObject({ kind: "box", fromWordId: "w3", toWordId: "w6" });
		expect(pick("w3", "w8")).toMatchObject({ kind: "key-word", fromWordId: "w8", toWordId: "w8" });
		expect(pick("w8", "w8", emphasisDocument({ look: "neon" }))).toMatchObject({
			kind: "key-word",
		});
	});

	it("refuses with a message that names the fix, and writes nothing", () => {
		const doc = emphasisDocument();
		const refuse = (d: AxcutDocument, t: ReturnType<typeof on>, kind: never, words: string) => {
			expect(() => setCaptionEmphasis(d, t, kind)).toThrow(EmphasisError);
			expect(() => setCaptionEmphasis(d, t, kind)).toThrow(words);
		};
		refuse(emphasisDocument({ look: null }), on("w3"), "box" as never, "Choose a look first");
		refuse(emphasisDocument({ look: "plain" }), on("w3"), "box" as never, "no emphasis");
		refuse(doc, on("w3"), "capitals" as never, "wide, box, counter");
		refuse(doc, on("w3"), "key-word" as never, "wide, box, counter");
		refuse(doc, on("w1", "w4"), "wide" as never, "1 to 3 words");
		refuse(doc, on("w3"), "counter" as never, "number");
		refuse(doc, on("nope"), "box" as never, "nope");
		refuse(doc, on("w4", "w3"), "box" as never, "backwards");
		refuse(doc, { ...on("w3"), assetId: "ext:w3" }, "box" as never, "generated");
		const typed = emphasisDocument({
			extra: (d) => {
				const t = d.transcripts[0];
				const words = t.words.map((w) => (w.id === "w3" ? { ...w, source: "synth" as const } : w));
				return { ...d, transcripts: [{ ...t, words }] };
			},
		});
		refuse(typed, on("w3", "w3"), "box" as never, "no text");
		expect(list(doc)).toBeUndefined();
	});

	it("counts only the drawn words: a hidden or typed-in word inside a range is skipped", () => {
		const mark = (id: string, change: Record<string, unknown>) =>
			emphasisDocument({
				extra: (d) => {
					const t = d.transcripts[0];
					const words = t.words.map((w) =>
						w.id === id
							? { ...w, ...change, caption: { ...w.caption, ...(change.caption as object) } }
							: w,
					);
					return { ...d, transcripts: [{ ...t, words }] };
				},
			});
		// w2 hidden: w1..w4 is three shown words, so Wide (1 to 3) takes it, as the menu says.
		const hidden = mark("w2", { caption: { hidden: true } });
		const wide = setCaptionEmphasis(hidden, on("w1", "w4"), "wide");
		expect(readEmphasis(wide.transcripts[0])[0]).toMatchObject({ kind: "wide" });
		// w3 typed in: likewise, and the entry starts and ends on drawn words.
		const typed = emphasisDocument({
			extra: (d) => {
				const t = d.transcripts[0];
				const words = t.words.map((w) => (w.id === "w3" ? { ...w, source: "synth" as const } : w));
				return { ...d, transcripts: [{ ...t, words }] };
			},
		});
		const next = setCaptionEmphasis(typed, on("w3", "w5"), "box");
		expect(readEmphasis(next.transcripts[0])[0]).toMatchObject({
			fromWordId: "w4",
			toWordId: "w5",
		});
		// A kind switch counts the shown words too.
		const kept = changeCaptionEmphasisKind(wide, A, "emph_1", "box");
		expect(readEmphasis(kept.transcripts[0])[0]).toMatchObject({ kind: "box" });
	});

	it("stores the text trimmed", () => {
		const next = setCaptionEmphasis(emphasisDocument(), on("w3", "w4"), "box", {
			text: "  hola  ",
		});
		expect(list(next)?.[0]).toMatchObject({ text: "hola" });
	});
});

describe("the other edits", () => {
	const doc = emphasisDocument({
		entries: [
			entry("emph_1", "w3", "w4", "box", { suggested: true }),
			entry("emph_2", "w10", "w10", "counter", { suggested: true }),
			entry("emph_3", "w13", "w13", "wide"),
		],
	});

	it("removes by id", () => {
		expect(readEmphasis(removeCaptionEmphasis(doc, A, "emph_1").transcripts[0])).toHaveLength(2);
		expect(removeCaptionEmphasis(doc, A, "zzz")).toBe(doc);
	});

	it("changes the kind and keeps a suggestion", () => {
		const next = changeCaptionEmphasisKind(doc, A, "emph_1", "wide");
		expect(readEmphasis(next.transcripts[0])[0]).toMatchObject({
			id: "emph_1",
			kind: "wide",
			suggested: false,
			fromWordId: "w3",
		});
		expect(() => changeCaptionEmphasisKind(doc, A, "emph_1", "capitals")).toThrow(EmphasisError);
	});

	it("keeps suggestions", () => {
		const some = readEmphasis(keepCaptionEmphasis(doc, A, ["emph_2"]).transcripts[0]);
		expect(some.map((e) => e.suggested)).toEqual([true, false, false]);
		for (const next of [keepCaptionEmphasis(doc, A), keepCaptionEmphasis(doc, null)]) {
			expect(readEmphasis(next.transcripts[0]).every((e) => !e.suggested)).toBe(true);
		}
		const kept = keepCaptionEmphasis(doc, null);
		expect(keepCaptionEmphasis(kept, null)).toBe(kept);
	});

	it("clears suggestions", () => {
		const next = clearCaptionSuggestions(doc, A);
		expect(readEmphasis(next.transcripts[0]).map((e) => e.id)).toEqual(["emph_3"]);
		expect(clearCaptionSuggestions(next, null)).toBe(next);
	});
});
