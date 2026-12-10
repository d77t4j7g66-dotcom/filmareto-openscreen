import { describe, expect, it } from "vitest";
import { applyScriptEdits, setWordText, withTranscript } from "../../document/transcript";
import { type AxcutTranscript, documentSchema } from "../../schema";
import { emphasisDocument, entry } from "./emphasisDocument.testutil";
import {
	EMPHASIS_ENTRIES_MAX,
	EMPHASIS_TEXT_MAX,
	emphasisKindOf,
	entryWordIds,
	nextEmphasisId,
	readEmphasis,
	withEmphasis,
} from "./model";

function base(): AxcutTranscript {
	return emphasisDocument().transcripts[0];
}

/** The fixture transcript with this raw `emphasis` stored. */
function withRaw(emphasis: unknown): AxcutTranscript {
	return { ...base(), emphasis: emphasis as unknown[] };
}

const good = { id: "e1", fromWordId: "w3", toWordId: "w4", kind: "box", suggested: false };

describe("readEmphasis", () => {
	it("returns [] for no key, a non-array and entries that are not objects", () => {
		expect(readEmphasis(base())).toEqual([]);
		expect(readEmphasis(withRaw("nope"))).toEqual([]);
		expect(readEmphasis(withRaw({ id: "e1" }))).toEqual([]);
		expect(readEmphasis(withRaw([null, "x", 5, {}]))).toEqual([]);
	});

	it("keeps a good entry unchanged and reads a missing suggested as false", () => {
		expect(readEmphasis(withRaw([good]))).toEqual([good]);
		const { suggested: _s, ...noFlag } = good;
		expect(readEmphasis(withRaw([noFlag]))).toEqual([good]);
	});

	it("reads suggested as true only for the boolean true", () => {
		expect(readEmphasis(withRaw([{ ...good, suggested: true }]))[0].suggested).toBe(true);
		expect(readEmphasis(withRaw([{ ...good, suggested: "false" }]))[0].suggested).toBe(false);
		expect(readEmphasis(withRaw([{ ...good, suggested: "true" }]))[0].suggested).toBe(false);
		expect(readEmphasis(withRaw([{ ...good, suggested: 1 }]))[0].suggested).toBe(false);
	});

	it("drops a text that is not a string and keeps the entry", () => {
		const [read] = readEmphasis(withRaw([{ ...good, text: 5 }]));
		expect(read).toEqual(good);
		expect("text" in read).toBe(false);
	});

	it("drops an entry whose id or word ids are not strings", () => {
		expect(readEmphasis(withRaw([{ ...good, id: 7 }]))).toEqual([]);
		expect(readEmphasis(withRaw([{ ...good, fromWordId: 3 }]))).toEqual([]);
		expect(readEmphasis(withRaw([{ ...good, toWordId: null }]))).toEqual([]);
	});

	it("drops an empty id", () => {
		expect(readEmphasis(withRaw([{ ...good, id: "" }]))).toEqual([]);
	});

	it("drops an id of 65 characters and keeps one of 64", () => {
		expect(readEmphasis(withRaw([{ ...good, id: "a".repeat(65) }]))).toEqual([]);
		expect(readEmphasis(withRaw([{ ...good, id: "a".repeat(64) }]))).toHaveLength(1);
	});

	it("drops a word that is not in the transcript", () => {
		expect(readEmphasis(withRaw([{ ...good, fromWordId: "w99" }]))).toEqual([]);
		expect(readEmphasis(withRaw([{ ...good, toWordId: "w99" }]))).toEqual([]);
	});

	it("drops a reversed range", () => {
		expect(readEmphasis(withRaw([{ ...good, fromWordId: "w4", toWordId: "w3" }]))).toEqual([]);
	});

	it("drops a kind that is not a string, an empty one and one of 33 characters", () => {
		expect(readEmphasis(withRaw([{ ...good, kind: 3 }]))).toEqual([]);
		expect(readEmphasis(withRaw([{ ...good, kind: "" }]))).toEqual([]);
		expect(readEmphasis(withRaw([{ ...good, kind: "k".repeat(33) }]))).toEqual([]);
		expect(readEmphasis(withRaw([{ ...good, kind: "k".repeat(32) }]))).toHaveLength(1);
	});

	it("drops a second entry with a repeated id and keeps the first", () => {
		const read = readEmphasis(
			withRaw([good, { ...good, fromWordId: "w6", toWordId: "w6", kind: "wide" }]),
		);
		expect(read).toEqual([good]);
	});

	it("drops the later one of two entries that share a word", () => {
		const a = { ...good, id: "a", fromWordId: "w2", toWordId: "w4" };
		const b = { ...good, id: "b", fromWordId: "w4", toWordId: "w5" };
		expect(readEmphasis(withRaw([a, b])).map((e) => e.id)).toEqual(["a"]);
		// Stored the other way round: the one that starts later by position still goes.
		expect(readEmphasis(withRaw([b, a])).map((e) => e.id)).toEqual(["a"]);
	});

	it("keeps at most 500 entries", () => {
		const words = Array.from({ length: 600 }, (_, i) => ({
			id: `x${i}`,
			segmentId: "s",
			startSec: i,
			endSec: i + 1,
			text: "a",
		}));
		const many = words.map((w, i) => entry(`e${i}`, w.id, w.id, "box"));
		const read = readEmphasis({ words, emphasis: many });
		expect(read).toHaveLength(EMPHASIS_ENTRIES_MAX);
		expect(read[499].id).toBe("e499");
	});

	it("keeps a kind it does not know, and emphasisKindOf says null for it", () => {
		const [read] = readEmphasis(withRaw([{ ...good, kind: "sparkle" }]));
		expect(read.kind).toBe("sparkle");
		expect(emphasisKindOf(read)).toBeNull();
		expect(emphasisKindOf({ kind: "box" })).toBe("box");
	});

	it("trims text, drops an empty one and cuts a long one to 120", () => {
		expect(readEmphasis(withRaw([{ ...good, text: "  hola  " }]))[0].text).toBe("hola");
		for (const text of ["", "   "]) {
			const [read] = readEmphasis(withRaw([{ ...good, text }]));
			expect("text" in read).toBe(false);
		}
		expect(readEmphasis(withRaw([{ ...good, text: "x".repeat(200) }]))[0].text).toHaveLength(
			EMPHASIS_TEXT_MAX,
		);
	});

	it("sorts by the position of the first word", () => {
		const late = { ...good, id: "late", fromWordId: "w10", toWordId: "w10" };
		const early = { ...good, id: "early", fromWordId: "w1", toWordId: "w2" };
		expect(readEmphasis(withRaw([late, early])).map((e) => e.id)).toEqual(["early", "late"]);
	});
});

describe("withEmphasis", () => {
	it("removes the key for no entries, without mutating", () => {
		const t = withRaw([good]);
		const before = structuredClone(t);
		const out = withEmphasis(t, []);
		expect("emphasis" in out).toBe(false);
		const { emphasis: _e, ...rest } = t;
		expect(out).toEqual(rest);
		expect(out).not.toBe(t);
		expect(t).toEqual(before);
	});

	it("stores exactly the entries, without mutating", () => {
		const t = base();
		const before = structuredClone(t);
		const entries = [
			entry("e1", "w3", "w4", "box"),
			entry("e2", "w6", "w6", "wide", { text: "ok" }),
		];
		const out = withEmphasis(t, entries);
		expect(out.emphasis).toEqual(entries);
		expect(out).not.toBe(t);
		expect(t).toEqual(before);
	});
});

describe("entryWordIds", () => {
	it("lists the words of the range in transcript order, both ends included", () => {
		const t = base();
		expect(entryWordIds(t, { fromWordId: "w3", toWordId: "w4" })).toEqual(["w3", "w4"]);
		expect(entryWordIds(t, { fromWordId: "w2", toWordId: "w10" })).toEqual([
			"w2",
			"w3",
			"w4",
			"w5",
			"w6",
			"w7",
			"w8",
			"w9",
			"w10",
		]);
	});
});

describe("nextEmphasisId", () => {
	it("counts on from the highest number", () => {
		expect(nextEmphasisId([])).toBe("emph_1");
		expect(nextEmphasisId([entry("emph_7", "w1", "w1", "box")])).toBe("emph_8");
		expect(nextEmphasisId([entry("emph_2", "w1", "w1", "box")])).toBe("emph_3");
		expect(nextEmphasisId([entry("other", "w1", "w1", "box")])).toBe("emph_1");
	});
});

describe("schema", () => {
	it("keeps an emphasis array of anything untouched and does not throw", () => {
		const doc = emphasisDocument();
		const raw = [{ x: 1 }, "a", 5];
		const parsed = documentSchema.parse({
			...doc,
			transcripts: [{ ...doc.transcripts[0], emphasis: raw }],
		});
		expect(parsed.transcripts[0].emphasis).toEqual(raw);
	});

	it("parses a document with no key as before", () => {
		const parsed = documentSchema.parse(emphasisDocument());
		expect("emphasis" in parsed.transcripts[0]).toBe(false);
	});
});

describe("writers keep the key", () => {
	const entries = [entry("e1", "w3", "w4", "box")];
	const t = (): AxcutTranscript => withEmphasis(base(), entries);

	it("setWordText", () => {
		expect(setWordText(t(), "w3", "πρώτα").emphasis).toEqual(entries);
	});

	it("applyScriptEdits", () => {
		expect(applyScriptEdits(t(), [{ wordId: "w4", text: "καρέ;" }]).emphasis).toEqual(entries);
	});

	it("withTranscript keeps it in transcripts and in the primary mirror (a pin)", () => {
		const doc = withTranscript(emphasisDocument(), t());
		expect(doc.transcripts[0].emphasis).toEqual(entries);
		expect(doc.transcript?.emphasis).toEqual(entries);
	});
});
