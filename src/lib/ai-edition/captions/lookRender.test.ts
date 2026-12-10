// What a project with a look and no emphasis draws, pinned as file snapshots.
//
// Part 3 of the captions redesign (emphasis) touches the line engine, the cues and the scene. A
// project that has a look and no emphasis must keep drawing exactly what it draws now; so must the
// Tutorial look with Claude's key words stored (`keyLit` lights that word today). A snapshot that
// changes means a looked project changed.
//
// The snapshots are written by the first run (vitest creates a missing file snapshot, and fails
// instead when the `CI` variable is set), and compared on every run after it.

import { describe, expect, it } from "vitest";
import { builtInLook } from "../looks/catalog";
import { FIXTURE_ASSET_ID, fixtureDocument } from "../looks/lookDocument.testutil";
import type { Look } from "../looks/model";
import { withLook } from "../looks/project";
import { captionCuesToTextRegions, deriveCaptionCues } from "./cues";
import { insightKey, withCaptionInsights } from "./insights";
import { captionRows } from "./rows";
import { getCaptionSettings } from "./settings";
import { getCaptionTranslations } from "./translations";

/** A 9:16 export: the shape the looks are measured on. */
const ASPECT = 9 / 16;

const LOOK_IDS = ["filmareto", "plain", "editorial", "neon", "tutorial"] as const;

function lookOf(id: string): Look {
	const look = builtInLook(id);
	if (!look) throw new Error(`no built-in look ${id}`);
	return look;
}

function lookedDocument(id: string) {
	return withLook(
		fixtureDocument({ aspectRatio: "9:16", captions: { enabled: true } }),
		lookOf(id),
	);
}

async function expectSnapshot(value: unknown, name: string) {
	await expect(JSON.stringify(value, null, "\t")).toMatchFileSnapshot(
		`./__snapshots__/${name}.json`,
	);
}

function regionsOf(doc: ReturnType<typeof lookedDocument>) {
	const settings = getCaptionSettings(doc, ASPECT);
	return captionCuesToTextRegions(
		deriveCaptionCues(doc, settings, getCaptionTranslations(doc)),
		settings,
		ASPECT,
		null,
	);
}

describe("the text regions of a project with a look and no emphasis", () => {
	for (const id of LOOK_IDS) {
		it(`draws the ${id} look as it does today`, async () => {
			const regions = regionsOf(lookedDocument(id));
			expect(regions.length).toBeGreaterThan(0);
			await expectSnapshot(regions, `look-${id}`);
		});
	}

	it("draws the Tutorial look with Claude's key word as it does today", async () => {
		// "record" starts at 1.2 s.
		const doc = withCaptionInsights(lookedDocument("tutorial"), FIXTURE_ASSET_ID, {
			keys: [insightKey(1.2)],
			emoji: {},
		});
		await expectSnapshot(regionsOf(doc), "look-tutorial-keys");
	});

	it("lists the rows of the Filmareto look as it does today", async () => {
		const doc = lookedDocument("filmareto");
		const settings = getCaptionSettings(doc, ASPECT);
		const rows = captionRows(doc, settings, new Set());
		expect(rows.length).toBeGreaterThan(0);
		await expectSnapshot(rows, "look-rows-filmareto");
	});
});
