// A 9:16 document with a look and sixteen Greek words, for the tests of caption emphasis. Test-only.

import { builtInLook } from "../../looks/catalog";
import type { Look } from "../../looks/model";
import { withLook } from "../../looks/project";
import { type AxcutDocument, createEmptyDocument, documentSchema } from "../../schema";
import type { EmphasisEntry } from "./model";

export const EMPHASIS_ASSET_ID = "asset_1";

/** The sixteen words: id `w1`..`w16`, text, and the second they start and end. */
export const GREEK_TALK: ReadonlyArray<{
	id: string;
	text: string;
	startSec: number;
	endSec: number;
}> = [
	["Φταίει", 0, 0.4],
	["το", 0.4, 0.8],
	["πρώτο", 0.8, 1.2],
	["καρέ", 1.2, 1.6],
	["και", 1.6, 2.0],
	["όχι", 2.0, 2.4],
	["ο", 2.4, 2.8],
	["αλγόριθμος.", 2.8, 3.4],
	["Έχω", 9.6, 10.0],
	["10", 10.0, 10.4],
	["πελάτες", 10.4, 10.8],
	["σήμερα.", 10.8, 11.4],
	["Ποτέ", 20.0, 20.4],
	["μην", 20.4, 20.8],
	["το", 20.8, 21.2],
	["ξεχάσεις.", 21.2, 21.8],
].map(([text, startSec, endSec], i) => ({
	id: `w${i + 1}`,
	text: text as string,
	startSec: startSec as number,
	endSec: endSec as number,
}));

/** The words w1-w8, w9-w12 and w13-w16 are one speech segment each. */
const SEGMENTS: ReadonlyArray<[number, number]> = [
	[0, 8],
	[8, 12],
	[12, 16],
];

/** An entry that is kept (`suggested: false`) unless `extra` says otherwise. */
export function entry(
	id: string,
	from: string,
	to: string,
	kind: string,
	extra: Partial<EmphasisEntry> = {},
): EmphasisEntry {
	return { id, fromWordId: from, toWordId: to, kind, suggested: false, ...extra };
}

function lookOf(id: string): Look {
	const look = builtInLook(id);
	if (!look) throw new Error(`No built-in look "${id}"`);
	return look;
}

export interface EmphasisDocumentOptions {
	/** A built-in look id (default `"filmareto"`); `null` leaves the project with no look. */
	look?: string | null;
	/** Written raw into `transcripts[0].emphasis` and the primary `transcript`. */
	entries?: readonly unknown[];
	extra?: (doc: AxcutDocument) => AxcutDocument;
}

export function emphasisDocument(options: EmphasisDocumentOptions = {}): AxcutDocument {
	const { look = "filmareto", entries, extra } = options;
	const base = createEmptyDocument({
		title: "Emphasis",
		projectId: "proj_1",
		createdAt: "2026-01-01T00:00:00.000Z",
	});
	const segments = SEGMENTS.map(([a, b], i) => {
		const words = GREEK_TALK.slice(a, b);
		return {
			id: `seg_${i + 1}`,
			kind: "speech" as const,
			startSec: words[0].startSec,
			endSec: words[words.length - 1].endSec,
			text: words.map((word) => word.text).join(" "),
			wordIds: words.map((word) => word.id),
		};
	});
	const words = GREEK_TALK.map((word, i) => ({
		...word,
		segmentId: `seg_${SEGMENTS.findIndex(([a, b]) => i >= a && i < b) + 1}`,
	}));
	const transcript = {
		assetId: EMPHASIS_ASSET_ID,
		language: "el",
		segments,
		words,
		...(entries ? { emphasis: [...entries] } : {}),
	};
	const parsed = documentSchema.parse({
		...base,
		project: { ...base.project, primaryAssetId: EMPHASIS_ASSET_ID },
		assets: [
			{
				id: EMPHASIS_ASSET_ID,
				kind: "video",
				label: "Rec",
				originalPath: "/tmp/rec.mp4",
				durationSec: 30,
			},
		],
		transcript,
		transcripts: [transcript],
		timeline: {
			...base.timeline,
			clips: [
				{
					id: "clip_1",
					assetId: EMPHASIS_ASSET_ID,
					sourceStartSec: 0,
					sourceEndSec: 30,
					timelineStartSec: 0,
					timelineEndSec: 30,
					wordRefs: [],
					origin: "user",
					reason: "",
				},
			],
		},
		legacyEditor: { aspectRatio: "9:16", captions: { enabled: true, lineRules: "plugin" } },
	});
	const looked = look === null ? parsed : withLook(parsed, lookOf(look));
	return extra ? extra(looked) : looked;
}
