import { describe, expect, it } from "vitest";
import { CAPTION_STYLES } from "../captions/styleCatalog";
import { BUILT_IN_LOOKS, builtInLook } from "./catalog";
import {
	clampLook,
	emphasisKindsOf,
	keycapThemeOf,
	LOOK_BOUNDS,
	LOOK_TEXT_LIMITS,
	type Look,
	PORTRAIT_FRAME,
	readLook,
	subtitleMotionOf,
} from "./model";

type Node = Record<string, unknown>;

/** A copy of a built-in look. */
function copyOf(id: string): Look {
	const look = builtInLook(id);
	if (!look) throw new Error(`no built-in look ${id}`);
	return look;
}

/** The node that holds the last key of a dotted path, and that key. */
function holderOf(look: Look, path: string): [Node, string] {
	const keys = path.split(".");
	let node = look as unknown as Node;
	for (const key of keys.slice(0, -1)) node = node[key] as Node;
	return [node, keys[keys.length - 1]];
}

/** A copy of a built-in look with the value at `path` replaced (or removed, when `undefined`). */
function withValue(id: string, path: string, value: unknown): Look {
	const look = copyOf(id);
	const [node, key] = holderOf(look, path);
	node[key] = value;
	return look;
}

function valueAt(look: Look | null, path: string): unknown {
	if (!look) throw new Error("the look was refused");
	const [node, key] = holderOf(look, path);
	return node[key];
}

describe("readLook", () => {
	it("reads a good look back unchanged", () => {
		const plain = builtInLook("plain");
		expect(readLook(plain)).toEqual(plain);
	});

	it("reads a look that went through JSON, as a saved project does", () => {
		const tutorial = builtInLook("tutorial");
		expect(readLook(JSON.parse(JSON.stringify(tutorial)))).toEqual(tutorial);
	});

	it("refuses what is not a look", () => {
		expect(readLook(null)).toBeNull();
		expect(readLook(undefined)).toBeNull();
		expect(readLook("x")).toBeNull();
		expect(readLook({})).toBeNull();
		expect(readLook([])).toBeNull();
	});

	it("refuses a look from a newer build", () => {
		expect(readLook(withValue("plain", "version", 2))).toBeNull();
	});

	it("refuses a look that lost a whole section", () => {
		expect(readLook(withValue("plain", "subtitle", undefined))).toBeNull();
	});

	it("refuses a look that lost one field", () => {
		expect(readLook(withValue("plain", "subtitle.fx", undefined))).toBeNull();
		expect(readLook(withValue("plain", "motion.frames.card", undefined))).toBeNull();
	});

	it("refuses a number that is a string", () => {
		expect(readLook(withValue("plain", "subtitle.fontSize", "30"))).toBeNull();
	});

	it("refuses a number that is not finite", () => {
		for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
			expect(readLook(withValue("filmareto", "subtitle.fontSize", bad))).toBeNull();
			expect(readLook(withValue("filmareto", "motion.frames.card", [bad, 15]))).toBeNull();
			expect(readLook(withValue("filmareto", "positions.landscape.columnPct", bad))).toBeNull();
		}
	});

	it("keeps an id it does not know in the strings that may grow", () => {
		const grown = copyOf("filmareto");
		grown.emphasis.kinds = ["wide", "sparkle"];
		grown.graphics.keycaps = "neon";
		grown.motion.subtitle = "bounce";
		const read = readLook(grown);
		expect(read?.emphasis.kinds).toEqual(["wide", "sparkle"]);
		expect(read?.graphics.keycaps).toBe("neon");
		expect(read?.motion.subtitle).toBe("bounce");
	});

	it("reads a look whose optional fields are absent", () => {
		const bare = copyOf("filmareto");
		bare.motion.subtitle = undefined;
		const read = readLook(JSON.parse(JSON.stringify(bare)));
		expect(read).not.toBeNull();
		expect(read?.motion.subtitle).toBeUndefined();
		expect(read?.subtitle.letterEm).toBeUndefined();
	});

	it("keeps a good fx as it is", () => {
		const fx = { glow: { colors: ["#40D9FF"], em: 0.3, strength: 1 } };
		expect(readLook(withValue("filmareto", "subtitle.fx", fx))?.subtitle.fx).toEqual(fx);
	});

	it("refuses an fx that is not an object", () => {
		expect(readLook(withValue("filmareto", "subtitle.fx", "blur"))).toBeNull();
		expect(readLook(withValue("filmareto", "subtitle.fx", ["blur"]))).toBeNull();
	});

	it("does not hand back the object it was given", () => {
		const given = copyOf("plain");
		const read = readLook(given);
		expect(read).not.toBe(given);
		expect(read?.subtitle.fx).not.toBe(given.subtitle.fx);
		expect(read?.emphasis.kinds).not.toBe(given.emphasis.kinds);
	});
});

describe("readLook clamps every number (Review Focus 3)", () => {
	// [look, path, the number given, the number read]
	const CASES: Array<[string, string, number, number]> = [
		// The portrait column stays inside the spec's 780 px of 1080.
		["filmareto", "positions.portrait.columnPct", 500, 72.22],
		["filmareto", "positions.portrait.columnPct", -5, 20],
		["filmareto", "positions.landscape.columnPct", 500, 90],
		["filmareto", "positions.landscape.columnPct", 1, 20],
		// Both insets stay inside what the Position controls offer. A portrait caption's bottom edge
		// is never below the safe frame's, y 1440: an inset of 25 at 1920.
		["filmareto", "positions.portrait.insetY", -5, 25],
		["filmareto", "positions.portrait.insetY", 10, 25],
		["filmareto", "positions.portrait.insetY", 30, 30],
		["filmareto", "positions.portrait.insetY", 99, 50],
		["filmareto", "positions.landscape.insetY", -5, 0],
		["filmareto", "positions.landscape.insetY", 10, 10],
		["filmareto", "positions.landscape.insetY", 99, 50],
		["filmareto", "positions.portrait.insetX", -1, 0],
		["filmareto", "positions.landscape.insetX", 99, 25],
		// A portrait caption is never pushed below the safe frame's bottom edge, y 1440.
		["filmareto", "positions.portrait.floorInsetY", 3, 25],
		["filmareto", "positions.portrait.floorInsetY", 99, 50],
		["filmareto", "positions.landscape.floorInsetY", 3, 3],
		["filmareto", "positions.landscape.floorInsetY", -3, 0],
		["filmareto", "positions.landscape.floorInsetY", 99, 50],
		// The subtitle.
		["filmareto", "subtitle.fontSize", 9999, 200],
		["filmareto", "subtitle.fontSize", 1, 12],
		["filmareto", "subtitle.backgroundOpacity", 0.1, 0.4],
		["filmareto", "subtitle.backgroundOpacity", 3, 0.9],
		["filmareto", "subtitle.strokeEm", 4, 0.3],
		["filmareto", "subtitle.strokeEm", -1, 0],
		["filmareto", "subtitle.activeWordPop", 9, 2],
		["filmareto", "subtitle.activeWordPop", 0, 1],
		["filmareto", "subtitle.activeWordHold", 9, 2],
		["filmareto", "subtitle.activeWordHold", 0, 1],
		["filmareto", "subtitle.letterEm", 9, 2],
		["filmareto", "subtitle.letterEm", 0.01, 0.2],
		// The line rules.
		["filmareto", "lines.maxCharsPerLine", 3, 8],
		["filmareto", "lines.maxCharsPerLine", 300, 60],
		["filmareto", "lines.maxWordsPerLine", 0, 1],
		["filmareto", "lines.maxWordsPerLine", 99, 12],
		// Whole numbers: a line holds whole words and letters. Rounded after the clamp.
		["filmareto", "lines.maxWordsPerLine", 2.5, 3],
		["filmareto", "lines.maxWordsPerLine", 0.4, 1],
		["filmareto", "lines.maxCharsPerLine", 22.4, 22],
		["filmareto", "lines.maxCharsPerLine", 59.6, 60],
		["filmareto", "lines.maxCharsPerLine", 7.6, 8],
		// The line plate's em numbers (the only numbers inside the five looks' `fx`).
		["plain", "subtitle.fx.linePlate.radiusEm", 50, 2],
		["plain", "subtitle.fx.linePlate.radiusEm", -1, 0],
		["plain", "subtitle.fx.linePlate.padXEm", 50, 2],
		["plain", "subtitle.fx.linePlate.padXEm", -1, 0],
		["plain", "subtitle.fx.linePlate.padYEm", 50, 2],
		["plain", "subtitle.fx.linePlate.padYEm", -1, 0],
		// The graphics and the emphasis box.
		["filmareto", "graphics.fillOpacity", 7, 1],
		["filmareto", "graphics.fillOpacity", -7, 0],
		["filmareto", "graphics.radiusPx", 900, 200],
		["neon", "graphics.stroke.widthPx", 90, 50],
		["neon", "graphics.stroke.widthPx", -1, 0],
		["filmareto", "emphasis.box.radiusPx", -1, 0],
		["filmareto", "emphasis.box.radiusPx", 900, 200],
		// The motion.
		["filmareto", "motion.fps", 0, 1],
		["filmareto", "motion.fps", 999, 120],
		["filmareto", "motion.exitRatio", 9, 2],
		["filmareto", "motion.exitRatio", -1, 0],
	];

	it.each(CASES)("%s: %s given %s reads %s", (id, path, given, expected) => {
		expect(valueAt(readLook(withValue(id, path, given)), path)).toBe(expected);
	});

	it("keeps both numbers of every frame pair, and of the box padding, in range", () => {
		const read = readLook(withValue("filmareto", "motion.frames.big", [-3, 999]));
		expect(read?.motion.frames.big).toEqual([0, 120]);
		expect(
			valueAt(
				readLook(withValue("filmareto", "emphasis.box.padPx", [500, -2])),
				"emphasis.box.padPx",
			),
		).toEqual([200, 0]);
	});

	it("keeps a good line plate as it is", () => {
		const plate = { color: "#FFFFFF", radiusEm: 0.41, padXEm: 0.56, padYEm: 0.38 };
		expect(readLook(copyOf("plain"))?.subtitle.fx).toEqual({ linePlate: plate });
		const block = withValue("plain", "subtitle.fx", { linePlate: { ...plate, block: true } });
		expect(readLook(block)?.subtitle.fx).toEqual({ linePlate: { ...plate, block: true } });
	});

	it("drops a line plate that is not a plate, and keeps the rest of the fx", () => {
		const plate = { color: "#FFFFFF", radiusEm: 0.41, padXEm: 0.56, padYEm: 0.38 };
		const glow = { colors: ["#40D9FF"], em: 0.3, strength: 1 };
		const broken = [
			5,
			"plate",
			[plate],
			null,
			{},
			{ ...plate, padYEm: "x" },
			{ ...plate, padXEm: null },
			{ ...plate, radiusEm: undefined },
			{ ...plate, color: 7 },
			{ radiusEm: 0.41, padXEm: 0.56, padYEm: 0.38 },
		];
		for (const linePlate of broken) {
			const look = withValue("plain", "subtitle.fx", { linePlate, glow });
			const read = readLook(JSON.parse(JSON.stringify(look)));
			expect(read, JSON.stringify(linePlate)).not.toBeNull();
			expect(read?.subtitle.fx, JSON.stringify(linePlate)).toEqual({ glow });
		}
	});

	it("drops a line plate whose number is NaN or infinite, in a look that never went through JSON", () => {
		for (const bad of [Number.NaN, Number.POSITIVE_INFINITY]) {
			const plate = { color: "#FFFFFF", radiusEm: 0.41, padXEm: bad, padYEm: 0.38 };
			const look = withValue("plain", "subtitle.fx", { linePlate: plate });
			expect(clampLook(look).subtitle.fx).toEqual({});
			expect(readLook(look)?.subtitle.fx).toEqual({});
		}
	});

	it("drops a non-boolean block of a line plate and keeps the plate", () => {
		const plate = { color: "#FFFFFF", radiusEm: 0.41, padXEm: 0.56, padYEm: 0.38, block: "yes" };
		const read = readLook(withValue("plain", "subtitle.fx", { linePlate: plate }));
		expect(read?.subtitle.fx).toEqual({
			linePlate: { color: "#FFFFFF", radiusEm: 0.41, padXEm: 0.56, padYEm: 0.38 },
		});
	});

	it("cuts the punctuation a line keeps to 8 characters", () => {
		const kept = readLook(withValue("filmareto", "lines.keepPunctuation", "?!;.,:…xx"));
		expect(kept?.lines.keepPunctuation).toBe("?!;.,:…x");
		expect(readLook(copyOf("filmareto"))?.lines.keepPunctuation).toBe("?!;");
	});

	it("cuts it between characters, never through one", () => {
		const kept = readLook(withValue("filmareto", "lines.keepPunctuation", "????????😀😀"));
		expect(kept?.lines.keepPunctuation).toBe("????????");
		const emoji = readLook(withValue("filmareto", "lines.keepPunctuation", "???????😀😀"));
		expect(emoji?.lines.keepPunctuation).toBe("???????😀");
	});
});

describe("clampLook", () => {
	it("returns a look that equals a good one and is a new object all the way down", () => {
		for (const id of ["filmareto", "plain", "editorial", "neon", "tutorial"]) {
			const look = copyOf(id);
			const clamped = clampLook(look);
			expect(clamped).toEqual(look);
			expect(clamped).not.toBe(look);
			expect(clamped.subtitle).not.toBe(look.subtitle);
			expect(clamped.positions.portrait).not.toBe(look.positions.portrait);
			expect(clamped.emphasis.kinds).not.toBe(look.emphasis.kinds);
			expect(clamped.emphasis.box.padPx).not.toBe(look.emphasis.box.padPx);
			expect(clamped.motion.frames.card).not.toBe(look.motion.frames.card);
		}
		const plain = copyOf("plain");
		expect(clampLook(plain).subtitle.fx).not.toBe(plain.subtitle.fx);
		expect(clampLook(plain).subtitle.fx).toEqual(plain.subtitle.fx);
	});

	it("does not touch the look it is given", () => {
		const look = withValue("filmareto", "positions.portrait.columnPct", 500);
		clampLook(look);
		expect(look.positions.portrait.columnPct).toBe(500);
	});

	it("reads a number that is not finite as the lowest the field allows", () => {
		const look = withValue("filmareto", "subtitle.fontSize", Number.NaN);
		expect(clampLook(look).subtitle.fontSize).toBe(12);
	});
});

describe("the strings of a look are bounded (a hand-edited project or looks.json)", () => {
	const HUGE = 100_000;
	/** A look that went through JSON with the value at `path` replaced, read back. */
	function readWith(path: string, value: unknown): Look {
		const read = readLook(JSON.parse(JSON.stringify(withValue("neon", path, value))));
		if (!read) throw new Error("the look was refused");
		return read;
	}
	/** The code points of a string: what a cap that must not cut through an emoji counts. */
	const points = (text: unknown): number => Array.from(String(text)).length;

	it("cuts the name to 40 code points, never through an emoji", () => {
		const read = readWith("name", "😀".repeat(HUGE));
		expect(points(read.name)).toBe(LOOK_TEXT_LIMITS.name);
		expect(read.name).toBe("😀".repeat(40));
		expect(readWith("name", "é".repeat(HUGE)).name).toBe("é".repeat(40));
	});

	it("cuts the id to 64 characters", () => {
		expect(readWith("id", "a".repeat(HUGE)).id).toBe("a".repeat(64));
	});

	it.each([
		"subtitle.fontFamily",
		"subtitle.fontFallback",
		"emphasis.fonts.big.family",
		"emphasis.fonts.big.fallback",
		"emphasis.fonts.serif.family",
		"emphasis.fonts.wide.fallback",
		"graphics.titleFont.family",
		"graphics.titleFont.fallback",
	])("cuts %s to 80 characters", (path) => {
		expect(valueAt(readWith(path, "F".repeat(HUGE)), path)).toBe("F".repeat(80));
	});

	it.each([
		"subtitle.color",
		"subtitle.backgroundColor",
		"subtitle.strokeColor",
		"subtitle.activeWordColor",
		"subtitle.activeWordPill",
		"subtitle.activeWordGlow",
		"subtitle.pastWordColor",
		"subtitle.futureWordColor",
		"emphasis.color",
		"emphasis.box.fill",
		"emphasis.box.text",
		"graphics.fill",
		"graphics.text",
	])("cuts the colour %s to 40 characters", (path) => {
		expect(valueAt(readWith(path, "#".repeat(HUGE)), path)).toBe("#".repeat(40));
	});

	it("cuts the colour of the graphics stroke, and keeps a missing one missing", () => {
		const stroke = { color: "c".repeat(HUGE), widthPx: 2 };
		expect(readWith("graphics.stroke", stroke).graphics.stroke).toEqual({
			color: "c".repeat(40),
			widthPx: 2,
		});
		expect(readWith("graphics.stroke", null).graphics.stroke).toBeNull();
		expect(readWith("subtitle.activeWordColor", null).subtitle.activeWordColor).toBeNull();
	});

	it("cuts the colours inside the fx too: the plate, the glow, the shine, the shadow, the fill", () => {
		const long = "r".repeat(HUGE);
		const fx = {
			linePlate: { color: long, radiusEm: 0.4, padXEm: 0.5, padYEm: 0.3 },
			glow: { colors: [long, "#fff"], em: 1, strength: 1 },
			shine: { color: long, periodMs: 1000, sweepMs: 100, em: 1, angle: 20, strength: 1 },
			hardShadow: { color: long, xEm: 0.1, yEm: 0.1 },
			fill: { kind: "gradient", palettes: [[long, "#000"]], angle: 90 },
		};
		const read = readWith("subtitle.fx", fx).subtitle.fx;
		const cut = "r".repeat(40);
		expect(read?.linePlate?.color).toBe(cut);
		expect(read?.glow?.colors).toEqual([cut, "#fff"]);
		expect(read?.shine?.color).toBe(cut);
		expect(read?.hardShadow?.color).toBe(cut);
		expect(read?.fill?.palettes).toEqual([[cut, "#000"]]);
	});

	it("keeps at most 16 emphasis kinds, each at most 32 characters", () => {
		const kinds = Array.from({ length: 1000 }, (_, i) => `kind-${i}`);
		expect(readWith("emphasis.kinds", kinds).emphasis.kinds).toEqual(kinds.slice(0, 16));
		const read = readWith("emphasis.kinds", ["wide", "k".repeat(HUGE)]);
		expect(read.emphasis.kinds).toEqual(["wide", "k".repeat(32)]);
		// The kinds it knows still read, whatever else is in the list.
		expect(emphasisKindsOf(read)).toEqual(["wide"]);
	});

	it("leaves a string exactly at its cap as it is", () => {
		const read = readWith("name", "n".repeat(40));
		expect(read.name).toBe("n".repeat(40));
		expect(readWith("id", "i".repeat(64)).id).toBe("i".repeat(64));
		expect(readWith("subtitle.fontFamily", "f".repeat(80)).subtitle.fontFamily).toBe(
			"f".repeat(80),
		);
		expect(readWith("subtitle.color", "c".repeat(40)).subtitle.color).toBe("c".repeat(40));
		const kinds = Array.from({ length: 16 }, () => "k".repeat(32));
		expect(readWith("emphasis.kinds", kinds).emphasis.kinds).toEqual(kinds);
	});

	it("never throws for a value that is not a string: it is passed on for the reader to refuse", () => {
		const bad = withValue("neon", "name", 5);
		expect(() => clampLook(bad)).not.toThrow();
		expect(readLook(JSON.parse(JSON.stringify(bad)))).toBeNull();
	});

	it("reads the five built-in looks back unchanged: no string of theirs reaches a cap", () => {
		const longest = Math.max(
			...BUILT_IN_LOOKS.flatMap((look) =>
				[look.name, look.id, look.subtitle.fontFamily, look.subtitle.color].map((v) => v.length),
			),
		);
		expect(longest).toBeLessThanOrEqual(LOOK_TEXT_LIMITS.font);
		for (const look of BUILT_IN_LOOKS) expect(readLook(look)).toEqual(look);
	});
});

/** A copy of Plain with `fx` replaced, read back the way a stored look is: through JSON. */
function fxRead(fx: unknown): unknown {
	const look = JSON.parse(JSON.stringify(withValue("plain", "subtitle.fx", fx)));
	return readLook(look)?.subtitle.fx;
}

describe("the fx of a look (an own look in looks.json can be edited by hand)", () => {
	// Rust reads `fx` into a typed struct and drops the whole of it when one piece fails, so every
	// piece is rebuilt here from the keys this build knows: a number is clamped, a piece that is not
	// what it should be is dropped, and nothing else gets through.
	const NUMBERS: Array<[string, unknown, unknown]> = [
		["trackingEm", 1e6, 0.5],
		["trackingEm", -1e6, -0.05],
		["trackingEm", 0.1, 0.1],
		["leading", 1e6, 2],
		["leading", -3, 0],
		["leading", 0.84, 0.84],
		["bevel", 9, 1],
		["bevel", -9, 0],
		["bevel", 0.5, 0.5],
	];

	it.each(NUMBERS)("%s given %s reads %s", (key, given, expected) => {
		expect(fxRead({ [key]: given })).toEqual({ [key]: expected });
	});

	it("keeps trackingEm small enough that a letter never has no width", () => {
		const [min] = LOOK_BOUNDS.fx.trackingEm;
		const [letterMin] = LOOK_BOUNDS.letterEm;
		expect(letterMin + min).toBeGreaterThan(0);
	});

	it("bounds the glow", () => {
		const glow = { colors: ["#fff"], em: 1e9, strength: 1e9, night: 1e9 };
		expect(fxRead({ glow })).toEqual({ glow: { colors: ["#fff"], em: 2, strength: 2, night: 1 } });
		expect(fxRead({ glow: { ...glow, em: -5, strength: -5, night: -5 } })).toEqual({
			glow: { colors: ["#fff"], em: 0, strength: 0, night: 0 },
		});
	});

	it("keeps a glow without a night as it is", () => {
		const glow = { colors: ["#19f0ff"], em: 0.5, strength: 1 };
		expect(fxRead({ glow })).toEqual({ glow });
	});

	it("keeps at most 8 glow colours", () => {
		const colors = Array.from({ length: 50 }, (_, i) => `#00000${i % 10}`);
		const read = fxRead({ glow: { colors, em: 1, strength: 1 } }) as { glow: { colors: string[] } };
		expect(read.glow.colors).toEqual(colors.slice(0, 8));
	});

	it("bounds the shine, and never lets a period or a sweep be 0 (the compositor divides by them)", () => {
		const shine = { color: "#fff", periodMs: 0, sweepMs: 0, em: 1e9, angle: 90, strength: 1e9 };
		expect(fxRead({ shine })).toEqual({
			shine: { color: "#fff", periodMs: 100, sweepMs: 1, em: 2, angle: 80, strength: 2 },
		});
		expect(
			fxRead({ shine: { ...shine, periodMs: 1e12, sweepMs: 1e12, angle: -90, em: -1 } }),
		).toEqual({
			shine: { color: "#fff", periodMs: 60000, sweepMs: 60000, em: 0, angle: -80, strength: 2 },
		});
	});

	it("bounds the hard shadow, which costs a pass over the picture for every pixel it reaches", () => {
		const hardShadow = { color: "#000", xEm: 1e9, yEm: -1e9 };
		expect(fxRead({ hardShadow })).toEqual({ hardShadow: { color: "#000", xEm: 1, yEm: -1 } });
	});

	it("bounds the fill and keeps its ramps small", () => {
		const palettes = Array.from({ length: 20 }, () =>
			Array.from({ length: 40 }, (_, i) => `#0000${(i % 10).toString()}0`),
		);
		const fill = { kind: "plasma", palettes, angle: 1e9, flow: -1e9, scale: 0, core: 9 };
		const read = fxRead({ fill }) as { fill: Record<string, unknown> };
		expect(read.fill).toMatchObject({ kind: "plasma", angle: 360, flow: -10, scale: 0.1, core: 1 });
		const ramps = read.fill.palettes as string[][];
		expect(ramps).toHaveLength(8);
		expect(ramps.every((ramp) => ramp.length === 16)).toBe(true);
	});

	it("keeps a fill's optional numbers absent when they are", () => {
		const fill = { kind: "gradient", palettes: [["#fff", "#000"]], angle: 90 };
		expect(fxRead({ fill })).toEqual({ fill });
		expect(fxRead({ fill: { kind: "none", palettes: [] } })).toEqual({
			fill: { kind: "none", palettes: [] },
		});
	});

	it("keeps the two entrances it knows and drops the rest", () => {
		expect(fxRead({ enter: "blur" })).toEqual({ enter: "blur" });
		expect(fxRead({ enter: "wipe" })).toEqual({ enter: "wipe" });
		expect(fxRead({ enter: "spin" })).toEqual({});
		expect(fxRead({ enter: 3 })).toEqual({});
	});

	it("drops a piece that is not what it should be and keeps the others", () => {
		const plate = { color: "#FFFFFF", radiusEm: 0.41, padXEm: 0.56, padYEm: 0.38 };
		const glow = { colors: ["#40D9FF"], em: 0.3, strength: 1 };
		const broken: Array<[string, unknown]> = [
			["trackingEm", "wide"],
			["trackingEm", null],
			["trackingEm", [1]],
			["leading", "tight"],
			["bevel", true],
			["glow", { colors: ["#fff"], em: 1 }],
			["glow", { colors: "#fff", em: 1, strength: 1 }],
			["glow", { colors: [7], em: 1, strength: 1 }],
			["glow", { colors: ["#fff"], em: "1", strength: 1 }],
			["glow", "bright"],
			["glow", null],
			["shine", { color: "#fff", periodMs: 2600, sweepMs: 900, em: 0.5, angle: 18 }],
			["shine", { periodMs: 2600, sweepMs: 900, em: 0.5, angle: 18, strength: 1 }],
			["hardShadow", { xEm: 0.05, yEm: 0.09 }],
			["hardShadow", { color: "#000", xEm: "a", yEm: 0.09 }],
			["fill", { kind: "rainbow", palettes: [["#fff"]] }],
			["fill", { palettes: [["#fff"]] }],
			["fill", { kind: "gradient", palettes: "#fff" }],
			["fill", { kind: "gradient", palettes: ["#fff"] }],
			["fill", { kind: "gradient", palettes: [[7]] }],
			["fill", 5],
		];
		for (const [key, value] of broken) {
			const others = key === "glow" ? {} : { glow };
			expect(
				fxRead({ [key]: value, linePlate: plate, ...others }),
				`${key}: ${JSON.stringify(value)}`,
			).toEqual({ linePlate: plate, ...others });
		}
	});

	it("drops a glow's night that is not a number, and keeps the glow", () => {
		const glow = { colors: ["#fff"], em: 1, strength: 1 };
		expect(fxRead({ glow: { ...glow, night: "dark" } })).toEqual({ glow });
	});

	it("drops a fill's optional number that is not one, and keeps the fill", () => {
		const fill = { kind: "gradient", palettes: [["#fff"]], angle: "up", flow: null, core: 0.5 };
		expect(fxRead({ fill })).toEqual({
			fill: { kind: "gradient", palettes: [["#fff"]], core: 0.5 },
		});
	});

	it("drops a key it does not know", () => {
		const glow = { colors: ["#40D9FF"], em: 0.3, strength: 1 };
		expect(fxRead({ glow, sparkle: { em: 1e9 }, extra: 1 })).toEqual({ glow });
	});

	it("drops a number that is NaN or infinite, in a look that never went through JSON", () => {
		for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
			const look = withValue("plain", "subtitle.fx", {
				trackingEm: bad,
				leading: bad,
				bevel: bad,
				glow: { colors: ["#fff"], em: bad, strength: 1 },
				hardShadow: { color: "#000", xEm: 0.05, yEm: bad },
			});
			expect(clampLook(look).subtitle.fx).toEqual({});
			expect(readLook(look)?.subtitle.fx).toEqual({});
		}
	});

	it("shares nothing with the fx it was given", () => {
		const glow = { colors: ["#40D9FF"], em: 0.3, strength: 1 };
		const look = withValue("filmareto", "subtitle.fx", { glow });
		const read = clampLook(look);
		expect(read.subtitle.fx?.glow).not.toBe(glow);
		expect(read.subtitle.fx?.glow?.colors).not.toBe(glow.colors);
	});

	it("reads every fx of the old caption styles unchanged, so a copied style keeps its look", () => {
		const withFx = Object.entries(CAPTION_STYLES).filter(([, style]) => style.fx);
		expect(withFx.length).toBeGreaterThan(10);
		for (const [id, style] of withFx) {
			const look = withValue("plain", "subtitle.fx", style.fx);
			expect(readLook(look)?.subtitle.fx, id).toEqual(style.fx);
		}
	});
});

describe("the readers of the strings that may grow", () => {
	it("drops the emphasis kinds it does not know, in the look's order", () => {
		const look = withValue("filmareto", "emphasis.kinds", ["wide", "sparkle", "counter"]);
		expect(emphasisKindsOf(look)).toEqual(["wide", "counter"]);
	});

	it("knows the seven kinds", () => {
		const all = ["wide", "capitals", "serif-word", "box", "key-word", "counter", "invert"];
		expect(emphasisKindsOf(withValue("filmareto", "emphasis.kinds", all))).toEqual(all);
	});

	it("reads a keycap theme it does not know as dark", () => {
		expect(keycapThemeOf(withValue("filmareto", "graphics.keycaps", "neon"))).toBe("dark");
		expect(keycapThemeOf(withValue("filmareto", "graphics.keycaps", "light"))).toBe("light");
		expect(keycapThemeOf(withValue("filmareto", "graphics.keycaps", "dark"))).toBe("dark");
	});

	it("reads a subtitle motion it does not know as cut", () => {
		expect(subtitleMotionOf(withValue("filmareto", "motion.subtitle", undefined))).toBe("cut");
		expect(subtitleMotionOf(withValue("filmareto", "motion.subtitle", "bounce"))).toBe("cut");
		expect(subtitleMotionOf(withValue("filmareto", "motion.subtitle", "ease"))).toBe("ease");
	});
});

describe("PORTRAIT_FRAME", () => {
	it("is the spec's 9:16 safe frame", () => {
		expect(PORTRAIT_FRAME.width).toBe(1080);
		expect(PORTRAIT_FRAME.height).toBe(1920);
		expect(PORTRAIT_FRAME.safe).toEqual({ x: [65, 930], y: [270, 1440] });
		expect(PORTRAIT_FRAME.centreX).toBe(540);
		expect(PORTRAIT_FRAME.maxHalfWidth).toBe(390);
		expect(PORTRAIT_FRAME.subtitleCentreY).toBe(1150);
		expect(PORTRAIT_FRAME.pillY).toEqual([1310, 1420]);
		expect(PORTRAIT_FRAME.pipBottomY).toBe(814);
	});
});
