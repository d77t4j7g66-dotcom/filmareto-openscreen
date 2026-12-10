import { describe, expect, it } from "vitest";
import { builtInLook } from "../../looks/catalog";
import type { Look } from "../../looks/model";
import { withLookEmphasis } from "../../looks/project";
import type { AxcutDocument } from "../../schema";
import { deriveCaptionLayers } from "../cues";
import { emphasisBoxes } from "../graphics/boxes";
import { type CaptionSettings, getCaptionSettings } from "../settings";
import type { EmphasisPiece } from "./blocks";
import { emphasisDocument, entry } from "./emphasisDocument.testutil";
import type { EmphasisEntry } from "./model";
import {
	BOTTOM_MARGIN_UNITS,
	counterSteps,
	emphasisMotion,
	emphasisRegions,
	placeLockups,
} from "./regions";

const look = (id: string): Look => {
	const found = builtInLook(id);
	if (!found) throw new Error(id);
	return found;
};

function setup(
	entries: EmphasisEntry[],
	options: { look?: string; kinds?: string[] } = {},
): { pieces: EmphasisPiece[]; settings: CaptionSettings; look: Look; doc: AxcutDocument } {
	let doc = emphasisDocument({ look: options.look ?? "filmareto", entries });
	if (options.kinds) doc = withLookEmphasis(doc, { kinds: options.kinds });
	const settings = getCaptionSettings(doc, 9 / 16);
	const { pieces } = deriveCaptionLayers(doc, settings, {});
	return { pieces, settings, look: look(options.look ?? "filmareto"), doc };
}

const run = (s: ReturnType<typeof setup>, guard?: Parameters<typeof emphasisRegions>[0]["guard"]) =>
	emphasisRegions({
		pieces: s.pieces,
		settings: s.settings,
		look: s.look,
		aspectValue: 9 / 16,
		guard,
	});

describe("emphasisMotion", () => {
	it("is the look's frames over its fps", () => {
		expect(emphasisMotion(look("filmareto"))).toEqual({
			big: { inMs: 500, outMs: 375 },
			small: { inMs: 266.7, outMs: 200 },
		});
	});
});

describe("emphasisRegions", () => {
	const box = () => setup([entry("emph_1", "w3", "w4", "box")]);

	it("draws a box as an above line and a plate", () => {
		const regions = run(box());
		expect(regions.map((r) => r.id)).toEqual([
			"emph-asset_1-emph_1-above-0",
			"emph-asset_1-emph_1-big-0",
		]);
		const [above, big] = regions;
		expect(big.content).toBe("ΠΡΩΤΟ ΚΑΡΕ");
		expect(big.style.color).toBe("#FFFFFF");
		expect(big.fx?.linePlate?.color).toBe("#FF7A1A");
		expect(big.fx?.trackingEm).toBe(-0.03);
		expect(big.startMs).toBe(800);
		expect(big.endMs).toBe(1600);
		expect(big.style.textAnimation).toBe("fade");
		expect(big.animationMs).toBe(500);
		expect(big.animationOutMs).toBe(375);
		expect(above.content).toBe("ΦΤΑΙΕΙ ΤΟ");
		expect(above.startMs).toBe(0);
		expect(above.animationMs).toBe(266.7);
		expect(above.animationOutMs).toBe(200);
		for (const r of regions) {
			expect(r.space).toBe("frame");
			expect(r.verticalAlign).toBe("center");
			expect(r.zIndex).toBeGreaterThanOrEqual(150000);
		}
	});

	it("keeps every region box inside the frame and the safe columns", () => {
		const all = [
			...run(box()),
			...run(setup([entry("emph_1", "w13", "w13", "invert")], { kinds: ["invert"] })),
			...run(setup([entry("emph_1", "w10", "w11", "counter")])),
			...run(setup([entry("emph_1", "w13", "w14", "wide")])),
			...run(setup([entry("emph_1", "w8", "w8", "serif-word")], { look: "editorial" })),
		];
		expect(all.length).toBeGreaterThan(5);
		for (const r of all) {
			expect((r.position.x / 100) * 1080).toBeGreaterThanOrEqual(150 - 1e-6);
			expect(((r.position.x + r.size.width) / 100) * 1080).toBeLessThanOrEqual(930 + 1e-6);
			expect(r.position.y).toBeGreaterThanOrEqual(0);
			expect(r.position.y + r.size.height).toBeLessThanOrEqual(100);
		}
	});

	it("draws the region boxes of 16:9 at 68 % wide, centred", () => {
		const s = box();
		const [r] = emphasisRegions({
			pieces: s.pieces,
			settings: getCaptionSettings(s.doc, 16 / 9),
			look: s.look,
			aspectValue: 16 / 9,
		});
		expect(r.size.width).toBeCloseTo(68, 6);
		expect(r.position.x).toBeCloseTo(16, 6);
	});

	it("asks the guard once per piece and follows its answer", () => {
		const s = box();
		const calls: number[][] = [];
		const plain = run(s);
		run(s, (startMs, endMs, insetY, blockPct) => {
			calls.push([startMs, endMs, insetY, blockPct]);
			return { insetY, scale: 1 };
		});
		expect(calls).toHaveLength(s.pieces.length);
		expect(calls[0][2]).toBe(s.settings.insetY);
		expect(calls[0][3]).toBeGreaterThan(0);
		const lowered = run(s, () => ({ insetY: 25, scale: 1 }));
		lowered.forEach((r, i) => {
			expect(r.position.y - plain[i].position.y).toBeCloseTo(37.5 - 25, 6);
		});
		const smaller = run(s, () => ({ insetY: 37.5, scale: 0.72 }));
		smaller.forEach((r, i) => {
			expect(r.style.fontSize).toBeCloseTo(plain[i].style.fontSize * 0.72, 6);
		});
	});

	it("keeps the lowest region a margin above the guard's floor (plate, stroke, shadow)", () => {
		const s = box();
		const floored = run(s, () => ({ insetY: 25, scale: 1 }));
		const margin = (BOTTOM_MARGIN_UNITS / 1080) * 100;
		// 1440 of 1920 is 75 % down: every region's centre sits at least the margin above it, and
		// the Box plate (ink height / 2 below the centre) ends above y 1440 less the margin.
		for (const r of floored)
			expect(r.position.y + r.size.height / 2).toBeLessThanOrEqual(75 - margin);
		const plain = run(s);
		const flat = run(s, () => ({ insetY: s.settings.insetY, scale: 1 }));
		flat.forEach((r, i) => {
			expect(r.position.y).toBeCloseTo(plain[i].position.y, 6);
		});
		expect(BOTTOM_MARGIN_UNITS).toBeCloseTo(3.375, 6);
	});

	it("draws invert with a difference blend and no stroke or shadow", () => {
		const [r] = run(setup([entry("emph_1", "w13", "w13", "invert")], { kinds: ["invert"] }));
		expect(r.style.color).toBe("#FFFFFF");
		expect(r.blend).toBe("difference");
		expect("stroke" in r).toBe(false);
		expect("shadow" in r).toBe(false);
	});

	it("carries the font's stand-in only when it has one", () => {
		const serif = run(
			setup([entry("emph_1", "w8", "w8", "serif-word")], { look: "editorial" }),
		).find((r) => r.id.includes("-big-"))!;
		expect(serif.style.fontFamily).toBe("Baskerville Bold Italic");
		expect(serif.fontFallback).toBe("LT Remark Black Italic");
		const wide = run(setup([entry("emph_1", "w13", "w13", "wide")])).find((r) =>
			r.id.includes("-big-"),
		)!;
		expect("fontFallback" in wide).toBe(false);
	});

	it("emits no below region for a block with no words after it", () => {
		// w16 ends its line: nothing follows the range.
		const regions = run(setup([entry("emph_1", "w15", "w16", "wide")]));
		expect(regions.some((r) => r.id.includes("-below-"))).toBe(false);
		expect(regions.some((r) => r.id.includes("-big-"))).toBe(true);
	});

	it("takes the entrance and the exit away when the piece has none", () => {
		const s = box();
		const bigOf = (patch: Partial<EmphasisPiece>) =>
			emphasisRegions({
				pieces: s.pieces.map((p) => ({ ...p, ...patch })),
				settings: s.settings,
				look: s.look,
				aspectValue: 9 / 16,
			}).find((r) => r.id.includes("-big-"))!;
		expect(bigOf({ entrance: false }).animationMs).toBe(0);
		expect(bigOf({ exit: false }).animationOutMs).toBe(0);
		const none = bigOf({ entrance: false, exit: false });
		expect(none.style.textAnimation).toBe("none");
		expect("animationMs" in none).toBe(false);
		expect("animationOutMs" in none).toBe(false);
	});
});

describe("counterSteps", () => {
	const args = { to: 10, from: 0, startMs: 10000, endMs: 10800, durationMs: 400, fps: 30 };
	it("eases out from the start to the number", () => {
		const steps = counterSteps(args);
		expect(steps.length).toBeLessThanOrEqual(12);
		expect(steps[0].value).toBe(2);
		expect(steps[steps.length - 1].value).toBe(10);
		for (let i = 1; i < steps.length; i++) {
			expect(steps[i].value).toBeGreaterThan(steps[i - 1].value);
			expect(steps[i].startMs).toBe(steps[i - 1].endMs);
		}
		expect(steps[steps.length - 1].endMs).toBe(10800);
	});
	it("starts from a number above zero", () => {
		expect(counterSteps({ ...args, from: 5 })[0].value).toBeGreaterThanOrEqual(5);
	});
	it("still reaches the number in a span of a few frames", () => {
		const steps = counterSteps({ ...args, endMs: 10100 });
		expect(steps[steps.length - 1].value).toBe(10);
		expect(steps[steps.length - 1].startMs).toBeLessThan(10100);
	});
});

describe("a counter piece", () => {
	it("steps one region, fading out on the last", () => {
		const regions = run(setup([entry("emph_1", "w10", "w11", "counter")]));
		const steps = regions.filter((r) => r.id === "emph-asset_1-emph_1-count-0");
		expect(steps.length).toBeGreaterThan(2);
		expect(steps[0].content).toBe("2 ΠΕΛΑΤΕΣ");
		expect(steps[steps.length - 1].content).toBe("10 ΠΕΛΑΤΕΣ");
		for (const step of steps.slice(0, -1)) {
			expect("animationMs" in step).toBe(false);
			expect("animationOutMs" in step).toBe(false);
		}
		const last = steps[steps.length - 1];
		expect(last.animationMs).toBe(0);
		expect(last.animationOutMs).toBe(375);
	});

	it("goes on from the number before when it ended just before", () => {
		const s = setup([
			entry("emph_1", "w10", "w11", "counter", { text: "5 ΠΕΛΑΤΕΣ" }),
			entry("emph_2", "w13", "w13", "counter", { text: "50 ΠΕΛΑΤΕΣ" }),
		]);
		const first = s.pieces[0];
		const second = s.pieces[1];
		const moved = {
			...second,
			startMs: first.endMs + 2000,
			aboveStartMs: first.endMs + 2000,
			bigStartMs: first.endMs + 2000,
			belowStartMs: first.endMs + 2000,
			endMs: first.endMs + 4000,
		};
		const regions = emphasisRegions({
			pieces: [first, moved],
			settings: s.settings,
			look: s.look,
			aspectValue: 9 / 16,
		});
		const a = regions.filter((r) => r.id.includes("emph_1-count"));
		const b = regions.filter((r) => r.id.includes("emph_2-count"));
		const num = (r: { content: string }) => Number.parseInt(r.content, 10);
		expect(num(b[0])).toBeGreaterThanOrEqual(num(a[a.length - 1]));
	});

	it("does not count again in the second piece of one counter", () => {
		const s = setup([entry("emph_1", "w10", "w11", "counter")]);
		const a = s.pieces[0];
		const b = {
			...a,
			index: 1,
			entrance: false,
			startMs: a.endMs,
			aboveStartMs: a.endMs,
			bigStartMs: a.endMs,
			belowStartMs: a.endMs,
			endMs: a.endMs + 1000,
		};
		const regions = emphasisRegions({
			pieces: [{ ...a, exit: false }, b],
			settings: s.settings,
			look: s.look,
			aspectValue: 9 / 16,
		});
		const second = regions.filter((r) => r.id === "emph-asset_1-emph_1-count-1");
		expect(second).toHaveLength(1);
		expect(second[0].content).toBe("10 ΠΕΛΑΤΕΣ");
		expect(second[0].animationOutMs).toBe(375);
	});

	it("keeps the thousands separator of the number", () => {
		const s = setup([entry("emph_1", "w10", "w11", "counter", { text: "1.250 ΠΕΛΑΤΕΣ" })]);
		const steps = run(s).filter((r) => r.id.includes("-count-"));
		expect(steps[steps.length - 1].content).toBe("1.250 ΠΕΛΑΤΕΣ");
		expect(steps.every((r) => /^\d{1,3}(\.\d{3})? ΠΕΛΑΤΕΣ$/.test(r.content))).toBe(true);
	});
});

describe("emphasisRegions follow the caption's vertical anchor", () => {
	const s = setup([entry("emph_1", "w3", "w4", "box")]);
	const at = (anchorV: "top" | "bottom", insetY: number, guard?: Parameters<typeof run>[1]) =>
		run({ ...s, settings: { ...s.settings, anchorV, insetY } }, guard);
	const blockOf = (regions: ReturnType<typeof run>) => ({
		top: Math.min(...regions.map((r) => r.position.y)),
		bottom: Math.max(...regions.map((r) => r.position.y + r.size.height)),
	});

	it("puts a top caption's block near the top, below insetY, and keeps it above the floor", () => {
		const top = at("top", 8);
		const bottom = at("bottom", 37.5);
		expect(blockOf(top).top).toBeLessThan(blockOf(bottom).top);
		// the ink starts at insetY (the region boxes are taller than the ink by a margin)
		expect(blockOf(top).top).toBeGreaterThanOrEqual(8 - 6);
		expect(blockOf(top).top).toBeLessThan(8 + 6);
		for (const r of top) {
			expect(r.position.y).toBeGreaterThanOrEqual(-1);
			expect(r.position.y + r.size.height).toBeLessThanOrEqual(100 - 25 + 6);
		}
	});

	it("clamps a top caption that would run past the safe frame's floor", () => {
		const low = at("top", 90);
		const floor = 100 - (s.settings.safe?.floorInsetY ?? 0);
		for (const r of low) expect(r.position.y + r.size.height / 2).toBeLessThanOrEqual(floor);
	});

	it("does not ask the face guard for a top caption, and still does for a bottom one", () => {
		let asked = 0;
		const guard = (_a: number, _b: number, insetY: number) => {
			asked++;
			return { insetY, scale: 1 };
		};
		at("top", 8, guard);
		expect(asked).toBe(0);
		at("bottom", 37.5, guard);
		expect(asked).toBeGreaterThan(0);
	});

	it("stays centred horizontally whatever the horizontal anchor", () => {
		const left = run({ ...s, settings: { ...s.settings, anchorH: "left", insetX: 20 } });
		for (const r of left) expect(r.position.x + r.size.width / 2).toBeCloseTo(50, 6);
	});
});

describe("counterSteps cap", () => {
	it("never makes more than 30 steps, whatever the fps", () => {
		const steps = counterSteps({
			to: 100000,
			from: 0,
			startMs: 0,
			endMs: 5000,
			durationMs: 1000,
			fps: 120,
		});
		expect(steps.length).toBeLessThanOrEqual(30);
		expect(steps[steps.length - 1].value).toBe(100000);
	});
});

describe("placeLockups", () => {
	it("gives the bottom edge and the width the lockup's box shares with the regions", () => {
		const s = setup([entry("emph_1", "w3", "w4", "wide")]);
		const args = { pieces: s.pieces, settings: s.settings, look: s.look, aspectValue: 9 / 16 };
		const placed = placeLockups(args);
		expect(placed).toHaveLength(s.pieces.length);
		const boxes = emphasisBoxes(args);
		placed.forEach((p, i) => {
			expect(boxes[i].rect.y + boxes[i].rect.h).toBeCloseTo(
				p.bottomEdgePct - (BOTTOM_MARGIN_UNITS * p.place.scale) / 10.8,
				9,
			);
			expect(boxes[i].rect.w).toBeCloseTo(p.lockup.widthUnits / 6.075, 9);
		});
	});
});
