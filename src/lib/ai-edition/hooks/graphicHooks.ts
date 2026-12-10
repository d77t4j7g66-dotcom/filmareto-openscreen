// The Filmareto hooks (Podcast, Ads, Pill): one line of speech drawn by the Filmareto Hook graphic
// (`electron/graphics/templates/filmareto-hook`). The graphic splits the line into rows around one
// big key word, sizes them against each other and brings each row in as its words are said. Here is
// only what the app decides: which line, which word is the key, when each word is said, and the
// region that carries the render. Pure; the render itself is the caller's (it is async).

import type { GraphicData } from "@/components/video-editor/types";
import { type GraphicRenderResult, graphicRegion } from "../annotations/graphics";
import type { CaptionCue } from "../captions/cues";
import { type FaceInFrame, faceInFrame } from "../captions/faceSafe";
import type { AxcutAnnotationRegion, AxcutDocument } from "../schema";
import type { GraphicHookFamily } from "./model";

export const FILMARETO_HOOK_TEMPLATE_ID = "builtin:filmareto-hook";

/** A hook shorter than this plays its way in too fast to read: following lines join it. */
export const MIN_HOOK_MS = 2000;
/** Past this the lockup stops reading as one hook. */
export const MAX_HOOK_WORDS = 12;
/** A pause longer than this between two lines ends the sentence. */
const JOIN_GAP_MS = 400;

export interface HookLine {
	text: string;
	startMs: number;
	endMs: number;
	/** Each word and when it is said, on the ruler; empty when the cues carry no word times. */
	words: { text: string; startMs: number }[];
	/** Index of the word the captions mark as a key word, if one is. */
	keyIndex?: number;
}

const wordsOf = (cue: CaptionCue) =>
	cue.words && cue.words.length > 0
		? cue.words
		: cue.text
				.split(/\s+/)
				.filter(Boolean)
				.map((text) => ({ text, startMs: cue.startMs, endMs: cue.endMs, key: false }));

/**
 * The line a hook at `atMs` takes: the caption line there (or the next one), joined by the lines
 * that follow it without a pause until the hook lasts {@link MIN_HOOK_MS}, never past
 * {@link MAX_HOOK_WORDS}. Null when there is no line.
 */
export function hookLineAt(cues: readonly CaptionCue[], atMs: number): HookLine | null {
	const at = cues.findIndex((c) => c.startMs <= atMs && atMs < c.endMs);
	const first = at >= 0 ? at : cues.findIndex((c) => c.startMs > atMs);
	if (first < 0 || !cues[first].text.trim()) return null;
	const taken = [cues[first]];
	let words = wordsOf(cues[first]).length;
	for (let i = first + 1; i < cues.length; i++) {
		const last = taken[taken.length - 1];
		if (last.endMs - taken[0].startMs >= MIN_HOOK_MS) break;
		const next = cues[i];
		const count = wordsOf(next).length;
		if (next.startMs - last.endMs > JOIN_GAP_MS || words + count > MAX_HOOK_WORDS) break;
		taken.push(next);
		words += count;
	}
	const all = taken.flatMap(wordsOf);
	const keyIndex = all.findIndex((w) => w.key);
	const startMs = taken[0].startMs;
	return {
		text: all.map((w) => w.text).join(" "),
		startMs,
		// Even a lone short line keeps the lockup up long enough to be read.
		endMs: Math.max(taken[taken.length - 1].endMs, startMs + MIN_HOOK_MS),
		words: taken.some((c) => c.words && c.words.length > 0)
			? all.map((w) => ({ text: w.text, startMs: w.startMs }))
			: [],
		...(keyIndex >= 0 ? { keyIndex } : {}),
	};
}

/**
 * The graphic's fields for a line: its words with the key word marked `*…*` (the graphic picks one
 * itself when none is), and each word's time from the hook's start, so the rows land on the voice.
 */
export function hookVariables(
	line: HookLine,
	family: GraphicHookFamily,
	accent?: string,
	face?: FaceInFrame | null,
): Record<string, string> {
	const words = line.text.split(/\s+/).filter(Boolean);
	const text =
		line.keyIndex !== undefined && line.keyIndex < words.length
			? words.map((w, i) => (i === line.keyIndex ? `*${w.replace(/\*/g, "")}*` : w)).join(" ")
			: words.join(" ");
	const beats =
		line.words.length === words.length
			? line.words.map((w) => (Math.max(0, w.startMs - line.startMs) / 1000).toFixed(2)).join(",")
			: "";
	return {
		style: family,
		layout: "auto",
		text,
		accent: accent ?? "",
		place: "chest",
		beats,
		face: faceField(face),
	};
}

/** The graphic's `face` field: the top of the head, the eyes, the mouth and the chin, in % of the
 *  frame's height; empty when no face is known (the hook then sits on the chest). */
export function faceField(face: FaceInFrame | null | undefined): string {
	return face
		? [face.top, face.eyes, face.mouth, face.chin].map((v) => v.toFixed(1)).join(",")
		: "";
}

/** Where the face is while a hook plays, for its `face` field. */
export function hookFace(
	doc: AxcutDocument,
	frameAspect: number,
	startMs: number,
	endMs: number,
): FaceInFrame | null {
	return faceInFrame(doc, frameAspect, startMs, endMs);
}

/** Anything already on the frame with words in it: a hook, a title, a graphic with words. */
function showsWords(region: AxcutAnnotationRegion): boolean {
	if (region.hook) return true;
	if (region.type === "text" && region.annotationSource !== "auto-caption") return true;
	const fields = (region as { graphicData?: { fields?: { value: string }[] } }).graphicData?.fields;
	return fields?.some((field) => field.value.trim().length > 0) ?? false;
}

/**
 * One message at a time: the span a hook may take from `startMs` to `endMs` without anything else
 * with words on the frame. It stops where the next such thing starts; null when something is
 * already there at the start, or when what is left is too short to read.
 */
export function freeHookSpan(
	doc: AxcutDocument,
	startMs: number,
	endMs: number,
): { startMs: number; endMs: number } | null {
	const busy = doc.annotations.filter(showsWords);
	if (busy.some((a) => a.startMs <= startMs && startMs < a.endMs)) return null;
	const next = Math.min(endMs, ...busy.filter((a) => a.startMs > startMs).map((a) => a.startMs));
	return next - startMs >= MIN_READ_MS ? { startMs, endMs: next } : null;
}

/** The shortest a hook cut short by the next graphic may be. */
const MIN_READ_MS = 1500;

/**
 * The region of a Filmareto hook: the rendered graphic over the whole frame, as long as its line
 * (a longer line holds the lockup's last frame), marked as that hook. On the ruler, not anchored.
 */
export function graphicHookRegion(options: {
	hookId: string;
	family: GraphicHookFamily;
	startMs: number;
	endMs: number;
	template: { id: string; name: string; variables: { id: string; label: string }[] };
	variables: Record<string, string>;
	rendered: GraphicRenderResult;
	zIndex: number;
	makeId: () => string;
}): AxcutAnnotationRegion {
	const fields: GraphicData["fields"] = options.template.variables.map((v) => ({
		id: v.id,
		label: v.label,
		value: options.variables[v.id] ?? "",
	}));
	const region = graphicRegion({
		id: options.makeId(),
		graphicId: options.makeId(),
		template: options.template,
		fields,
		rendered: options.rendered,
		startMs: options.startMs,
		zIndex: options.zIndex,
	});
	return {
		...region,
		endMs: Math.max(options.endMs, options.startMs + 1),
		hook: { id: options.hookId, family: options.family },
	} as unknown as AxcutAnnotationRegion;
}
