// What a project with no look draws, pinned as file snapshots.
//
// Part 2 of the captions redesign adds looks. A project that never chose one must keep drawing
// exactly what it drew before, so these cases write down today's text regions for the four ways an
// old project can reach the renderer: a named old style, a word-by-word one, a project showing a
// translation, and a project with no stored captions at all. Every later task keeps them green;
// a snapshot that changes means an old project changed.
//
// The snapshots are written by the first run (vitest creates a missing file snapshot, and fails
// instead when the `CI` variable is set), and compared on every run after it.

import { describe, expect, it } from "vitest";
import type { AxcutAsset, AxcutDocument, AxcutTranscript, AxcutWord } from "../schema";
import { captionCuesToTextRegions, deriveCaptionCues } from "./cues";
import { captionStylePatch, getCaptionSettings, patchCaptionSettings } from "./settings";
import { getCaptionTranslations } from "./translations";

const ASSET = "rec";
/** A 9:16 export: the shape the safe frame and the later looks are measured on. */
const ASPECT = 9 / 16;

/** Six words, 0.4 s each, one after the other with no pause, in one speech segment. */
const SPOKEN = ["So", "today", "we", "record", "the", "screen."];

function transcriptOf(): AxcutTranscript {
	const words: AxcutWord[] = SPOKEN.map((text, i) => ({
		id: `w${i + 1}`,
		segmentId: "seg_1",
		text,
		startSec: i * 0.4,
		endSec: (i + 1) * 0.4,
	}));
	return {
		assetId: ASSET,
		language: "en",
		segments: [
			{
				id: "seg_1",
				kind: "speech",
				startSec: 0,
				endSec: SPOKEN.length * 0.4,
				text: SPOKEN.join(" "),
				wordIds: words.map((w) => w.id),
			},
		],
		words,
	};
}

/** One asset, one clip, the six words above. `legacyEditor` is the project's stored settings blob. */
function docOf(legacyEditor: Record<string, unknown> | null): AxcutDocument {
	return {
		schemaVersion: 8,
		project: {
			id: "p1",
			title: "Legacy render",
			createdAt: "2026-01-01T00:00:00.000Z",
			updatedAt: "2026-01-01T00:00:00.000Z",
			primaryAssetId: ASSET,
		},
		assets: [
			{
				id: ASSET,
				kind: "video",
				label: "take",
				originalPath: "C:/rec/take.mp4",
				video: { width: 1920, height: 1080, fps: 30 },
				cameraTrack: null,
			} as unknown as AxcutAsset,
		],
		transcript: null,
		transcripts: [transcriptOf()],
		timeline: {
			clips: [
				{
					id: "clip-1",
					assetId: ASSET,
					sourceStartSec: 0,
					sourceEndSec: 10,
					timelineStartSec: 0,
					timelineEndSec: 10,
					wordRefs: [],
					origin: "user",
					reason: "",
				},
			],
			gaps: [],
			trimRanges: [],
			muteRanges: [],
			speedRanges: [],
			captionRanges: [],
		},
		annotations: [],
		zoomRanges: [],
		legacyEditor,
	} as unknown as AxcutDocument;
}

/** What the renderer is handed for a document: the same chain `buildSceneDescription` runs. */
function textRegionsOf(doc: AxcutDocument) {
	const settings = getCaptionSettings(doc, ASPECT);
	return captionCuesToTextRegions(
		deriveCaptionCues(doc, settings, getCaptionTranslations(doc)),
		settings,
		ASPECT,
		null,
	);
}

async function expectSnapshot(value: unknown, name: string) {
	await expect(JSON.stringify(value, null, "\t")).toMatchFileSnapshot(
		`./__snapshots__/${name}.json`,
	);
}

describe("what a project with no look draws", () => {
	it("draws the TikTok style as it always has", async () => {
		const doc = docOf({
			captions: { enabled: true, lineRules: "legacy", ...captionStylePatch("tiktok", ASPECT) },
		});
		const regions = textRegionsOf(doc);
		expect(regions.length).toBeGreaterThan(0);
		await expectSnapshot(regions, "legacy-tiktok");
	});

	it("draws the karaoke style one region per word", async () => {
		const doc = docOf({
			captions: { enabled: true, lineRules: "legacy", ...captionStylePatch("karaoke", ASPECT) },
		});
		const regions = textRegionsOf(doc);
		expect(regions).toHaveLength(SPOKEN.length);
		await expectSnapshot(regions, "legacy-karaoke");
	});

	it("draws a stored translation in place of the words said", async () => {
		// Written straight into the blob, as an old project's file has it: the app writes none any
		// more, so the snapshot depends on no writer.
		const doc = docOf({
			captions: { enabled: true, lineRules: "legacy", language: "fr" },
			captionTranslations: {
				fr: {
					label: "Français",
					byAsset: { [ASSET]: { "u:seg_1": "bonjour à tous" } },
				},
			},
		});
		const regions = textRegionsOf(doc);
		expect(regions.map((region) => region.content).join(" ")).toContain("bonjour");
		await expectSnapshot(regions, "legacy-translated");
	});

	it("draws a project with no stored captions on the defaults, once they are shown", async () => {
		const doc = patchCaptionSettings(docOf(null), { enabled: true }, ASPECT);
		const regions = textRegionsOf(doc);
		expect(regions.length).toBeGreaterThan(0);
		await expectSnapshot(regions, "legacy-no-blob");
	});
});
