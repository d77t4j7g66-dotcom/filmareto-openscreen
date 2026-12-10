// A document that parses, for the tests of a project that carries a look. Test-only.
//
// Built the way `fixtureDocument` in `electron/ai-edition/caption-tools.test.ts` is: an empty
// document run through `documentSchema.parse`, so the schema round trip in the tests is on a
// document the schema really accepts (a hand-cast one does not parse).

import { type AxcutDocument, createEmptyDocument, documentSchema } from "../schema";

export const FIXTURE_ASSET_ID = "asset_1";
export const FIXTURE_SEGMENT_ID = "seg_1";

/** Six words, 0.4 s each, one after the other with no pause, in one speech segment. */
export const FIXTURE_WORDS = ["So", "today", "we", "record", "the", "screen."] as const;

/**
 * One asset with one speech segment of `FIXTURE_WORDS` and one clip over it. `legacyEditor` is the
 * project's stored settings blob (`null`: the project has none).
 */
export function fixtureDocument(
	legacyEditor: Record<string, unknown> | null = null,
): AxcutDocument {
	const base = createEmptyDocument({
		title: "Looks",
		projectId: "proj_1",
		createdAt: "2026-01-01T00:00:00.000Z",
	});
	const words = FIXTURE_WORDS.map((text, i) => ({
		id: `w${i + 1}`,
		segmentId: FIXTURE_SEGMENT_ID,
		startSec: i * 0.4,
		endSec: (i + 1) * 0.4,
		text,
	}));
	return documentSchema.parse({
		...base,
		project: { ...base.project, primaryAssetId: FIXTURE_ASSET_ID },
		assets: [
			{
				id: FIXTURE_ASSET_ID,
				kind: "video",
				label: "Rec",
				originalPath: "/tmp/rec.mp4",
				durationSec: 10,
			},
		],
		transcripts: [
			{
				assetId: FIXTURE_ASSET_ID,
				language: "en",
				segments: [
					{
						id: FIXTURE_SEGMENT_ID,
						kind: "speech",
						startSec: 0,
						endSec: words.length * 0.4,
						text: FIXTURE_WORDS.join(" "),
						wordIds: words.map((word) => word.id),
					},
				],
				words,
			},
		],
		timeline: {
			...base.timeline,
			clips: [
				{
					id: "clip_1",
					assetId: FIXTURE_ASSET_ID,
					sourceStartSec: 0,
					sourceEndSec: 10,
					timelineStartSec: 0,
					timelineEndSec: 10,
					wordRefs: [],
					origin: "user",
					reason: "",
				},
			],
		},
		legacyEditor,
	});
}
