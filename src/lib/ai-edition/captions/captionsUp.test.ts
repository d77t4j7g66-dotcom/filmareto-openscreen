import { describe, expect, it } from "vitest";
import { documentSchema } from "../schema";
import { CAPTIONS_UP_FLAG, CaptionsUpError, setCaptionsUp } from "./captionsUp";
import { emphasisDocument } from "./emphasis/emphasisDocument.testutil";
import { cutCaptionLineAfter, setCaptionWordsHidden } from "./wordEdits";

const A = "asset_1";
const wordsOf = (doc: ReturnType<typeof emphasisDocument>) => doc.transcripts[0].words;
const wordOf = (doc: ReturnType<typeof emphasisDocument>, id: string) =>
	wordsOf(doc).find((w) => w.id === id);

describe("setCaptionsUp", () => {
	it("names the flag", () => {
		expect(CAPTIONS_UP_FLAG).toBe("up");
	});

	it("sets the flag from one word to another and nothing else, in the legacy mirror too", () => {
		const doc = emphasisDocument();
		const next = setCaptionsUp(doc, A, "w1", "w3", true);
		for (const id of ["w1", "w2", "w3"]) expect(wordOf(next, id)?.caption).toEqual({ up: true });
		for (const word of wordsOf(next).slice(3)) expect(word).not.toHaveProperty("caption");
		expect(next.transcript).toEqual(next.transcripts[0]);
	});

	it("returns the same document when nothing changes", () => {
		const once = setCaptionsUp(emphasisDocument(), A, "w1", "w3", true);
		expect(setCaptionsUp(once, A, "w1", "w3", true)).toBe(once);
		expect(setCaptionsUp(emphasisDocument(), A, "w1", "w3", false)).toBeDefined();
	});

	it("clears the flag and the emptied caption key", () => {
		const doc = emphasisDocument();
		const back = setCaptionsUp(setCaptionsUp(doc, A, "w1", "w3", true), A, "w1", "w3", false);
		expect(wordsOf(back)).toEqual(wordsOf(doc));
	});

	it("gives a hidden word no flag", () => {
		const hidden = setCaptionWordsHidden(emphasisDocument(), A, ["w2"], true);
		const next = setCaptionsUp(hidden, A, "w1", "w3", true);
		expect(wordOf(next, "w1")?.caption).toEqual({ up: true });
		expect(wordOf(next, "w2")?.caption).toEqual({ hidden: true });
	});

	it("refuses with no look, an unknown word and a generated asset", () => {
		expect(() => setCaptionsUp(emphasisDocument({ look: null }), A, "w1", "w3", true)).toThrow(
			CaptionsUpError,
		);
		expect(() => setCaptionsUp(emphasisDocument({ look: null }), A, "w1", "w3", true)).toThrow(
			/Choose a look first/,
		);
		expect(() => setCaptionsUp(emphasisDocument(), A, "w1", "nope", true)).toThrow(CaptionsUpError);
		expect(() => setCaptionsUp(emphasisDocument(), "ext:w1", "w1", "w3", true)).toThrow(
			CaptionsUpError,
		);
	});

	it("does not mutate its input", () => {
		const doc = emphasisDocument();
		const before = JSON.stringify(doc);
		setCaptionsUp(doc, A, "w1", "w3", true);
		expect(JSON.stringify(doc)).toBe(before);
	});

	it("survives the other flag edits", () => {
		const up = setCaptionsUp(emphasisDocument(), A, "w1", "w2", true);
		const cut = cutCaptionLineAfter(up, A, "w1");
		expect(wordOf(cut, "w1")?.caption).toEqual({ up: true, breakAfter: true });
		const hid = setCaptionWordsHidden(up, A, ["w2"], true);
		expect(wordOf(hid, "w2")?.caption).toEqual({ up: true, hidden: true });
	});
});

describe("the schema", () => {
	it("keeps up beside hidden, and refuses up: false", () => {
		const doc = emphasisDocument();
		const word = (caption: unknown) => ({
			...doc.transcripts[0],
			words: doc.transcripts[0].words.map((w, i) => (i === 0 ? { ...w, caption } : w)),
		});
		const ok = documentSchema.parse({
			...doc,
			transcripts: [word({ up: true, hidden: true })],
		});
		expect(ok.transcripts[0].words[0].caption).toEqual({ up: true, hidden: true });
		expect(() => documentSchema.parse({ ...doc, transcripts: [word({ up: false })] })).toThrow();
	});
});
