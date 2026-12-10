// Hooks: the big opening line (or any line) drawn as a lockup on its own track, in one of four
// families, with the subtitle stepping aside while it plays. A hook is one or more text
// annotations sharing `region.hook.id`; nothing new is drawn, the compositor already plays every
// effect used here (`text_fx.rs`, `text_anim.rs`). Pure; nothing here touches the store.

import type { AsideSpan } from "../captions/graphics/aside";
import type { Look } from "../looks/model";
import type { AxcutAnnotationRegion, AxcutDocument } from "../schema";
import { anchorRegionsWithDerivedMs, hasCompleteClipAnchor } from "../timeline/timelineMap";

/** The text families: drawn by the compositor as a title. */
export const TEXT_HOOK_FAMILIES = ["shine", "inverted", "stop-motion", "box"] as const;
/** The Filmareto families: drawn by the Filmareto Hook graphic (`graphicHooks.ts`), rows of words
 *  around one big key word that come in on the voice. */
export const GRAPHIC_HOOK_FAMILIES = ["podcast", "ads", "pill"] as const;
export const HOOK_FAMILIES = [...GRAPHIC_HOOK_FAMILIES, ...TEXT_HOOK_FAMILIES] as const;
export type TextHookFamily = (typeof TEXT_HOOK_FAMILIES)[number];
export type GraphicHookFamily = (typeof GRAPHIC_HOOK_FAMILIES)[number];
export type HookFamily = TextHookFamily | GraphicHookFamily;

export function isGraphicHookFamily(family: HookFamily): family is GraphicHookFamily {
	return (GRAPHIC_HOOK_FAMILIES as readonly string[]).includes(family);
}

const GEOLOGICA_BLACK = "Geologica Black";
/** Filmareto orange: the box of a project with no look. */
const DEFAULT_ACCENT = "#FF6B1A";
/** A hook's size, in the annotation's own units (a title is 40). */
export const HOOK_FONT_SIZE = 64;

const GLINT = {
	color: "#ffffff",
	periodMs: 2600,
	sweepMs: 900,
	em: 0.5,
	angle: 18,
	strength: 0.95,
};

type Style = AxcutAnnotationRegion["style"];

/** The family of a hook region; an unknown family reads as `box`, null for a region that is no hook. */
export function hookFamilyOf(region: Pick<AxcutAnnotationRegion, "hook">): HookFamily | null {
	const family = region.hook?.family;
	if (family === undefined) return null;
	const known: readonly string[] = HOOK_FAMILIES;
	return known.includes(family) ? (family as HookFamily) : "box";
}

export const isHook = (region: Pick<AxcutAnnotationRegion, "hook">): boolean =>
	region.hook !== undefined;

/**
 * Hook text in capitals, the way Greek is set in capitals: no tonos (Ά → Α), the dialytika kept.
 * Other scripts are upper-cased as they are.
 */
export function hookCase(text: string): string {
	return text
		.trim()
		.replace(/\s+/g, " ")
		.toUpperCase()
		.replace(/[ΆΈ-Ώΐΰ]/g, (c) => c.normalize("NFD").replace("́", ""))
		.normalize("NFC");
}

/** The face and colours of one family, from the project's look when it has one. */
export function hookStyle(
	family: TextHookFamily,
	look: Look | null,
): { style: Style; fontFallback?: string } {
	const big = look?.emphasis.fonts.big ?? { family: GEOLOGICA_BLACK, fallback: GEOLOGICA_BLACK };
	const accent = look?.emphasis.color ?? DEFAULT_ACCENT;
	const base: Style = {
		color: "#ffffff",
		backgroundColor: "transparent",
		fontSize: HOOK_FONT_SIZE,
		fontFamily: big.family,
		fontWeight: "normal",
		fontStyle: "normal",
		textDecoration: "none",
		textAlign: "center",
		textAnimation: "pop",
	};
	const plate = (color: string) => ({
		linePlate: { color, radiusEm: 0.16, padXEm: 0.32, padYEm: 0.12, block: true },
	});
	const byFamily: Record<TextHookFamily, Partial<Style>> = {
		shine: {
			fx: { shine: GLINT, glow: { colors: [accent], em: 0.35, strength: 0.55 } },
			shadow: true,
		},
		inverted: { color: "#111111", textAnimation: "rise", fx: plate("#ffffff") },
		// Each step is a hard cut: the words arrive one by one with a nudge, no tween.
		"stop-motion": {
			textAnimation: "none",
			fx: { hardShadow: { color: "#000000", xEm: 0.06, yEm: 0.06 } },
		},
		box: { fx: plate(accent) },
	};
	return {
		style: { ...base, ...byFamily[family] },
		...(big.fallback && big.fallback !== big.family ? { fontFallback: big.fallback } : {}),
	};
}

/** Stop Motion's nudge per step, in % of the frame: small enough to read as a hand-made jitter. */
const JITTER: ReadonlyArray<[number, number]> = [
	[0, 0],
	[0.6, -0.4],
	[-0.5, 0.3],
	[0.4, 0.5],
	[-0.6, -0.3],
];

export interface HookDraft {
	hookId: string;
	text: string;
	startMs: number;
	endMs: number;
	family: TextHookFamily;
	look: Look | null;
	/** Centre of the lockup, in % of the frame. */
	centre: { x: number; y: number };
	zIndex: number;
	makeId: () => string;
	/** Sizes the text box on the frame (`fitTextInFrame`, bound to its measure). */
	fit: (region: AxcutAnnotationRegion) => AxcutAnnotationRegion;
}

/**
 * The regions of one hook, on the ruler (not yet anchored). Every family but Stop Motion is one
 * region. Stop Motion is one region per word, each showing the line up to that word, cut in at
 * even steps and nudged a little: the words build on hard cuts.
 */
export function hookRegions(draft: HookDraft): AxcutAnnotationRegion[] {
	const text = hookCase(draft.text);
	const { style, fontFallback } = hookStyle(draft.family, draft.look);
	const region = (
		content: string,
		startMs: number,
		endMs: number,
		nudge: [number, number],
	): AxcutAnnotationRegion =>
		draft.fit({
			id: draft.makeId(),
			startMs,
			endMs,
			type: "text",
			content,
			textContent: content,
			space: "frame",
			position: { x: draft.centre.x + nudge[0], y: draft.centre.y + nudge[1] },
			size: { width: 0, height: 0 },
			style: { ...style },
			...(fontFallback ? { fontFallback } : {}),
			zIndex: draft.zIndex,
			hook: { id: draft.hookId, family: draft.family },
		} as AxcutAnnotationRegion);

	if (draft.family !== "stop-motion") {
		return [region(text, draft.startMs, draft.endMs, [0, 0])];
	}
	const words = text.split(" ").filter(Boolean);
	const span = draft.endMs - draft.startMs;
	// The last word holds at least half the hook, so the whole line is read.
	const step = words.length > 1 ? Math.floor(span / 2 / (words.length - 1)) : span;
	return words.map((_, i) => {
		const start = draft.startMs + i * step;
		const end = i === words.length - 1 ? draft.endMs : start + step;
		return region(words.slice(0, i + 1).join(" "), start, end, JITTER[i % JITTER.length]);
	});
}

/** The document with a hook added, its regions anchored to the clips they cover. */
export function withHook(
	doc: AxcutDocument,
	regions: AxcutAnnotationRegion[],
	makeId: () => string,
): AxcutDocument {
	const anchored = anchorRegionsWithDerivedMs(regions, doc.timeline.clips, makeId);
	return {
		...doc,
		annotations: [...doc.annotations, ...anchored] as AxcutDocument["annotations"],
	};
}

/** The document without that hook; the same document when it has none. */
export function withoutHook(doc: AxcutDocument, hookId: string): AxcutDocument {
	const annotations = doc.annotations.filter((a) => a.hook?.id !== hookId);
	return annotations.length === doc.annotations.length ? doc : { ...doc, annotations };
}

/**
 * The document with that hook redrawn in another family: its regions are made again from the
 * hook's whole line and span (Stop Motion is one region per word, the others one region), around
 * the centre of its first region. The same document when the hook is gone or already that family.
 */
export function withHookFamily(
	doc: AxcutDocument,
	hookId: string,
	family: TextHookFamily,
	options: {
		look: Look | null;
		fit: (region: AxcutAnnotationRegion) => AxcutAnnotationRegion;
		makeId: () => string;
		/** Where the line goes when it was a Filmareto hook (the subtitle's place). */
		centre?: { x: number; y: number };
	},
): AxcutDocument {
	const summary = listHooks(doc).find((hook) => hook.id === hookId);
	const first = doc.annotations.find((a) => a.hook?.id === hookId);
	if (!summary || !first || summary.family === family) return doc;
	// A Filmareto hook is one graphic over the whole frame: its lockup sits where the line was.
	const fromGraphic = isGraphicHookFamily(summary.family);
	const regions = hookRegions({
		hookId,
		text: summary.text,
		startMs: summary.startMs,
		endMs: summary.endMs,
		family,
		look: options.look,
		centre: fromGraphic
			? (options.centre ?? { x: 50, y: 70 })
			: {
					x: first.position.x + first.size.width / 2,
					y: first.position.y + first.size.height / 2,
				},
		zIndex: first.zIndex,
		makeId: options.makeId,
		fit: options.fit,
	});
	return withHook(withoutHook(doc, hookId), regions, options.makeId);
}

/** The hook playing at `atMs` on the ruler, if any. */
export function hookAt(doc: AxcutDocument, atMs: number): HookSummary | undefined {
	return listHooks(doc).find((hook) => hook.startMs <= atMs && atMs < hook.endMs);
}

/** A hook region's words: a title's text, or a Filmareto hook's `text` field without its `*`. */
export function hookTextOf(region: AxcutAnnotationRegion): string {
	const fields = (region as { graphicData?: { fields?: { id: string; value: string }[] } })
		.graphicData?.fields;
	if (fields) return (fields.find((f) => f.id === "text")?.value ?? "").replace(/\*/g, "").trim();
	return region.textContent ?? region.content ?? "";
}

/** One entry per hook, in the order they play. */
export interface HookSummary {
	id: string;
	family: HookFamily;
	text: string;
	startMs: number;
	endMs: number;
}

export function listHooks(doc: AxcutDocument | null | undefined): HookSummary[] {
	if (!doc) return [];
	const byId = new Map<string, HookSummary>();
	for (const a of doc.annotations) {
		const family = hookFamilyOf(a);
		if (!a.hook || !family) continue;
		const text = hookTextOf(a);
		const seen = byId.get(a.hook.id);
		if (!seen) {
			byId.set(a.hook.id, { id: a.hook.id, family, text, startMs: a.startMs, endMs: a.endMs });
			continue;
		}
		seen.startMs = Math.min(seen.startMs, a.startMs);
		seen.endMs = Math.max(seen.endMs, a.endMs);
		// Stop Motion's last step holds the whole line.
		if (text.length > seen.text.length) seen.text = text;
	}
	return [...byId.values()].sort((a, b) => a.startMs - b.startMs);
}

/**
 * The stretches of source seconds the subtitle leaves to hooks and to motion graphics with words
 * (a graphic's own words replace the subtitle), by asset: the same aside a Title graphic gets. A
 * region that is not anchored to a clip is skipped (every one this app places is anchored).
 */
export function hookAside(doc: AxcutDocument): Map<string, AsideSpan[]> {
	const clips = new Map(doc.timeline.clips.map((c) => [c.id, c]));
	const out = new Map<string, AsideSpan[]>();
	for (const a of doc.annotations) {
		if (!(a.hook || hasWords(a)) || !hasCompleteClipAnchor(a)) continue;
		const clip = clips.get(a.clipId);
		if (!clip) continue;
		const list = out.get(clip.assetId) ?? [];
		list.push({ startSec: a.sourceStartSec, endSec: a.sourceEndSec });
		out.set(clip.assetId, list);
	}
	return out;
}

/** A motion graphic (`graphicData`) that shows words: a field with text in it. */
function hasWords(region: AxcutAnnotationRegion): boolean {
	const fields = (region as { graphicData?: { fields?: { value: string }[] } }).graphicData?.fields;
	return fields?.some((field) => field.value.trim().length > 0) ?? false;
}

/** Two aside maps as one. */
export function mergeAside(
	a: Map<string, AsideSpan[]>,
	b: Map<string, AsideSpan[]>,
): Map<string, AsideSpan[]> {
	if (b.size === 0) return a;
	const out = new Map(a);
	for (const [asset, spans] of b) out.set(asset, [...(out.get(asset) ?? []), ...spans]);
	return out;
}
