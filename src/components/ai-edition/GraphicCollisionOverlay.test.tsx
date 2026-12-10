// @vitest-environment jsdom
import "@testing-library/jest-dom";
import { readFileSync } from "node:fs";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { deriveCaptionAndGraphicLayers, getCaptionSettings } from "@/lib/ai-edition/captions";
import { findCollisions, graphicBoxes } from "@/lib/ai-edition/captions/graphics/boxes";
import {
	graphic,
	graphicsDocument,
} from "@/lib/ai-edition/captions/graphics/graphicsDocument.testutil";
import { readProjectLook } from "@/lib/ai-edition/looks/read";
import { useProjectStore } from "@/lib/ai-edition/store/projectStore";
import { GraphicCollisionOverlay } from "./GraphicCollisionOverlay";

const P = 9 / 16;

const PILL = graphic("sg_1", "w1", "w2", "pill", { text: "P" });
const STEPS = graphic("sg_2", "w1", "w5", "steps", { text: "S" }, [
	{ wordId: "w1", text: "One" },
	{ wordId: "w3", text: "Two" },
]);
const TITLE = graphic("sg_3", "w9", "w10", "title", { text: "T" });

function mount(
	graphics: unknown[],
	timeMs: number,
	opts: { look?: string | null; playing?: boolean } = {},
) {
	const doc = graphicsDocument({
		graphics,
		...(opts.look !== undefined ? { look: opts.look } : {}),
	});
	useProjectStore.setState({ document: doc, currentTimeSec: timeMs / 1000 });
	return render(<GraphicCollisionOverlay aspectValue={P} playing={opts.playing ?? false} />);
}

beforeEach(() => useProjectStore.setState({ document: null, currentTimeSec: 0 }));
afterEach(cleanup);

describe("GraphicCollisionOverlay", () => {
	it("outlines both boxes of a colliding pair in the warn colour, paused", () => {
		mount([PILL, STEPS], 1000);
		const outlines = screen.getAllByTestId("graphic-collision");
		expect(outlines).toHaveLength(2);
		for (const el of outlines) {
			expect(el.style.border).toBe("2px solid var(--warn)");
			expect(el.style.pointerEvents).toBe("none");
			expect(el).toHaveAttribute("aria-hidden", "true");
		}
	});

	it("draws nothing while playing", () => {
		mount([PILL, STEPS], 1000, { playing: true });
		expect(screen.queryAllByTestId("graphic-collision")).toHaveLength(0);
	});

	it("draws nothing once both graphics are gone", () => {
		mount([PILL, STEPS], 3000);
		expect(screen.queryAllByTestId("graphic-collision")).toHaveLength(0);
	});

	it("draws nothing with no look", () => {
		mount([PILL, STEPS], 1000, { look: null });
		expect(screen.queryAllByTestId("graphic-collision")).toHaveLength(0);
	});

	it("draws nothing for a pill and a title that do not collide", () => {
		mount([PILL, TITLE], 1000);
		expect(screen.queryAllByTestId("graphic-collision")).toHaveLength(0);
		cleanup();
		mount([PILL, TITLE], 10000);
		expect(screen.queryAllByTestId("graphic-collision")).toHaveLength(0);
	});

	it("positions each outline at its box's rect in percent", () => {
		const { container } = mount([PILL, STEPS], 1000);
		const doc = useProjectStore.getState().document;
		if (!doc) throw new Error("no document");
		const settings = getCaptionSettings(doc, P);
		const look = readProjectLook(doc);
		if (!look) throw new Error("no look");
		const { graphics } = deriveCaptionAndGraphicLayers(doc, settings, {});
		const boxes = graphicBoxes({ pieces: graphics.pieces, look, aspectValue: P, settings });
		const pair = findCollisions(boxes, 1000);
		expect(pair).toHaveLength(1);
		const wanted = [pair[0].a, pair[0].b].map((b) => b.rect);
		const shown = [...container.querySelectorAll<HTMLElement>("[data-testid=graphic-collision]")];
		expect(shown.map((el) => el.style.left)).toEqual(wanted.map((r) => `${r.x}%`));
		expect(shown.map((el) => el.style.top)).toEqual(wanted.map((r) => `${r.y}%`));
		expect(shown.map((el) => el.style.width)).toEqual(wanted.map((r) => `${r.w}%`));
		expect(shown.map((el) => el.style.height)).toEqual(wanted.map((r) => `${r.h}%`));
	});

	it("is DOM over the preview only: the native scene does not know it", () => {
		const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
		expect(read("./GraphicCollisionOverlay.tsx")).not.toMatch(/from "@\/native|from "electron/);
		expect(read("../../native/sceneDescription.ts")).not.toMatch(/GraphicCollisionOverlay/);
	});
});
