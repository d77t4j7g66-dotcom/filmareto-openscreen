import { describe, expect, it } from "vitest";
import { builtInLook } from "../../looks/catalog";
import type { Look } from "../../looks/model";
import { withCaptionInsights } from "../insights";
import { EMPHASIS_ASSET_ID, emphasisDocument, entry } from "./emphasisDocument.testutil";
import { readEmphasis } from "./model";
import { suggestCaptionEmphasis } from "./ops";
import { type SuggestInput, suggestEmphasis } from "./suggest";

const look = (id: string): Look => builtInLook(id) as Look;

/** Words that score 7 alone (a power word that ends its sentence), one for each. */
const POWER_WORDS = [
	"ποτέ",
	"πάντα",
	"τίποτα",
	"μόνο",
	"ακριβώς",
	"αμέσως",
	"δωρεάν",
	"λάθος",
	"μυστικό",
	"κόλπο",
	"πρώτο",
	"πρώτη",
	"τελευταίο",
	"τελευταία",
	"καλύτερο",
	"καλύτερη",
	"εύκολο",
	"εύκολα",
	"δύσκολο",
	"δύσκολα",
].map((word) => `${word}.`);

/** Words at the given seconds, each its own sentence and its own line unless `lines` says. */
function input(
	spec: ReadonlyArray<[text: string, at: number]>,
	rest: Partial<SuggestInput> & { lines?: number[] } = {},
): SuggestInput {
	const { lines, ...more } = rest;
	return {
		words: spec.map(([text, at], i) => ({
			wordId: `x${i}`,
			text,
			startSec: at,
			endSec: at + 0.1,
		})),
		lineOf: lines ?? spec.map((_, i) => i),
		keywords: [],
		claudeKeys: new Set(),
		look: look("filmareto"),
		limit: 780,
		taken: [],
		...more,
	};
}

const froms = (input_: SuggestInput) => suggestEmphasis(input_).map((s) => s.from);

describe("suggestEmphasis: the rhythm", () => {
	it("keeps big ones 6 s apart", () => {
		const rest: Array<[string, number]> = [["εδώ", 60]];
		expect(froms(input([[POWER_WORDS[0], 0], [POWER_WORDS[1], 4], ...rest]))).toEqual([0]);
		expect(froms(input([[POWER_WORDS[0], 0], [POWER_WORDS[1], 7], ...rest]))).toEqual([0, 1]);
	});

	it("takes at most max(1, ceil(8 per minute)), the 6 s gap and the cap together", () => {
		const long = input(POWER_WORDS.map((word, i) => [word, i * 6.2]));
		expect(suggestEmphasis(long)).toHaveLength(16);
		const short = input([0, 6.1, 12.2, 18.3].map((at, i) => [POWER_WORDS[i], at]));
		expect(suggestEmphasis(short)).toHaveLength(3);
	});

	it("takes one for a line", () => {
		const two = input(
			[
				[POWER_WORDS[0], 0],
				[POWER_WORDS[1], 10],
			],
			{ lines: [0, 0] },
		);
		expect(froms(two)).toEqual([0]);
	});

	it("always offers a script key word, whatever the gap", () => {
		const keyed = input(
			[
				[POWER_WORDS[0], 0],
				["οικόπεδο", 2],
			],
			{ keywords: ["οικόπεδο"] },
		);
		expect(froms(keyed)).toEqual([0, 1]);
	});

	it("matches a key word of several words, tonos and marks aside", () => {
		const keyed = input(
			[
				["Το", 0],
				["Κοσμο-", 1],
				["Ράδιο,", 2],
				["ειναι.", 3],
				["εδώ", 20],
				["Κοσμο-", 21],
				["Ράδιο", 22],
			],
			{ keywords: ["κόσμο- ράδιο"] },
		);
		const found = suggestEmphasis(keyed);
		expect(found.map((s) => s.from)).toContain(1);
	});

	it("lets a kept entry 3 s away block a neighbour, and one 7 s away not", () => {
		const rest: Array<[string, number]> = [["εδώ", 60]];
		const base = [["Έχει.", 0], [POWER_WORDS[0], 3], ...rest] as Array<[string, number]>;
		const taken = [{ from: 0, to: 0, kind: "wide" as const }];
		expect(froms(input(base, { taken }))).toEqual([]);
		const far = [base[0], [POWER_WORDS[0], 7], ...rest] as Array<[string, number]>;
		expect(froms(input(far, { taken }))).toEqual([1]);
	});

	it("keeps Key word in line 2.5 s from anything else", () => {
		const spec: Array<[string, number]> = [
			[POWER_WORDS[1], 0],
			["δημιουργικότητα.", 2],
			["ανεξαρτησία.", 3.5],
		];
		const found = suggestEmphasis(input(spec, { look: look("editorial") }));
		expect(found.map((s) => s.from)).toEqual([0, 2]);
		expect(found[1].kind).toBe("key-word");
	});

	it("gives the first sentence one: its longest content word when nothing scores", () => {
		const spec: Array<[string, number]> = [
			["Ένα", 0],
			["μικρό", 1],
			["παράδειγμα", 2],
			["εδώ.", 3],
		];
		expect(suggestEmphasis(input(spec, { look: look("filmareto"), lines: [0, 0, 0, 0] }))).toEqual([
			expect.objectContaining({ from: 2, to: 2 }),
		]);
	});

	it("gives a look with no kinds nothing", () => {
		expect(suggestEmphasis(input([[POWER_WORDS[0], 0]], { look: look("plain") }))).toEqual([]);
	});
});

describe("suggestCaptionEmphasis", () => {
	const kinds = (doc: ReturnType<typeof emphasisDocument>) =>
		readEmphasis(doc.transcripts[0]).map((e) => [e.fromWordId, e.toWordId, e.kind, e.suggested]);

	it("suggests by the plugin's rules, Filmareto", () => {
		const next = suggestCaptionEmphasis(emphasisDocument());
		expect(kinds(next)).toEqual([
			["w8", "w8", "key-word", true],
			["w10", "w11", "counter", true],
			["w13", "w13", "wide", true],
		]);
		expect(next.transcript?.emphasis).toEqual(next.transcripts[0].emphasis);
	});

	it("suggests by the plugin's rules, Editorial", () => {
		const next = suggestCaptionEmphasis(emphasisDocument({ look: "editorial" }));
		expect(kinds(next)).toEqual([
			["w8", "w8", "key-word", true],
			["w10", "w11", "counter", true],
			["w13", "w13", "serif-word", true],
		]);
	});

	it("suggests nothing for Plain, and returns the same document", () => {
		const doc = emphasisDocument({ look: "plain" });
		expect(suggestCaptionEmphasis(doc)).toBe(doc);
	});

	it("needs a look", () => {
		expect(() => suggestCaptionEmphasis(emphasisDocument({ look: null }))).toThrow(
			"Choose a look first",
		);
	});

	it("gives the same document the second time", () => {
		const once = suggestCaptionEmphasis(emphasisDocument());
		expect(suggestCaptionEmphasis(once)).toBe(once);
	});

	it("keeps a kept entry and replaces the old suggestions", () => {
		const doc = emphasisDocument({
			entries: [
				entry("emph_1", "w13", "w13", "wide"),
				entry("emph_2", "w3", "w3", "key-word", { suggested: true }),
			],
		});
		const next = suggestCaptionEmphasis(doc);
		expect(kinds(next)).toEqual([
			["w8", "w8", "key-word", true],
			["w10", "w11", "counter", true],
			["w13", "w13", "wide", false],
		]);
		expect(readEmphasis(next.transcripts[0]).find((e) => e.id === "emph_1")).toBeDefined();
	});

	it("reads Claude's key on w3", () => {
		const doc = emphasisDocument({
			look: "editorial",
			extra: (d) => withCaptionInsights(d, EMPHASIS_ASSET_ID, { keys: [800], emoji: {} }),
		});
		expect(kinds(suggestCaptionEmphasis(doc))).toEqual([
			["w3", "w3", "serif-word", true],
			["w10", "w11", "counter", true],
			["w13", "w13", "serif-word", true],
		]);
	});

	it("reads the script box's key words", () => {
		const doc = emphasisDocument({
			extra: (d) => ({ ...d, project: { ...d.project, captionScript: "πελάτες" } }),
		});
		expect(kinds(suggestCaptionEmphasis(doc))).toEqual([
			["w8", "w8", "key-word", true],
			["w11", "w11", "key-word", true],
			["w13", "w13", "wide", true],
		]);
	});

	describe("the call to action", () => {
		const talk = (middle: boolean) => (d: ReturnType<typeof emphasisDocument>) => {
			const texts: Array<[string, number]> = middle
				? [
						["Ακολούθησε", 0],
						["με", 0.4],
						["εδώ.", 0.8],
						["Τέλος", 10],
						["του", 10.4],
						["βίντεο.", 10.8],
					]
				: [
						["Φταίει", 0],
						["το", 0.4],
						["καρέ.", 0.8],
						["Ακολούθησε", 10],
						["με", 10.4],
						["εδώ", 10.8],
					];
			const words = texts.map(([text, startSec], i) => ({
				id: `c${i}`,
				text,
				startSec,
				endSec: startSec + 0.4,
				segmentId: "seg_1",
			}));
			const transcript = { ...d.transcripts[0], words, segments: [] };
			return { ...d, transcript, transcripts: [transcript] };
		};
		const wides = (doc: ReturnType<typeof emphasisDocument>) =>
			readEmphasis(doc.transcripts[0]).filter((e) => e.kind === "wide" && e.fromWordId === "c3");

		it("is a Wide when the look lists Wide", () => {
			const next = suggestCaptionEmphasis(emphasisDocument({ extra: talk(false) }));
			expect(wides(next)).toHaveLength(1);
		});

		it("is nothing for a look without Wide", () => {
			const next = suggestCaptionEmphasis(
				emphasisDocument({ look: "editorial", extra: talk(false) }),
			);
			expect(readEmphasis(next.transcripts[0]).some((e) => e.kind === "wide")).toBe(false);
		});

		it("is nothing in a middle line", () => {
			const next = suggestCaptionEmphasis(emphasisDocument({ extra: talk(true) }));
			expect(
				readEmphasis(next.transcripts[0]).some((e) => e.kind === "wide" && e.fromWordId === "c0"),
			).toBe(false);
		});
	});
});
