// The caption style images in `public/caption-styles` are the title picker's alone now: the pane
// chooses a look, drawn as DOM, and no caption style has a picture of its own any more. A file that
// no title uses would ship in the app for nothing, and the script that draws them (`scripts/
// caption-style-thumbs.py`) must not be allowed to bring the others back unnoticed.

import { readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { TITLE_STYLE_IDS } from "./styleCatalog";

const DIR = new URL("../../../../public/caption-styles/", import.meta.url);

describe("public/caption-styles", () => {
	it("holds one image for each title style and nothing else", () => {
		// Not a Finder's `.DS_Store`: only what the app could ship.
		const files = readdirSync(DIR)
			.filter((name) => !name.startsWith("."))
			.sort();
		expect(files).toEqual(TITLE_STYLE_IDS.map((id) => `${id}.webp`).sort());
	});
});
