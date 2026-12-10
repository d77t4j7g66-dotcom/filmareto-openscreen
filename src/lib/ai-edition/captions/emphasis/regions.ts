// The lockups of a video as caption regions: one region per element of the stack (the small line
// above, the big lines, the small line below), placed from the block's bottom edge up. A Counter
// is the stepped regions of one number. Pure; the geometry is `lockup.ts`.

import type { Look } from "../../looks/model";
import type { CaptionTextRegion } from "../cues";
import type { CaptionPlace } from "../faceSafe";
import { upCaptionSettings } from "../graphics/places";
import type { CaptionSettings } from "../settings";
import type { EmphasisPiece } from "./blocks";
import { limitUnits } from "./fit";
import { PX_PER_UNIT } from "./kinds";
import { type Lockup, type LockupElement, layOutLockup } from "./lockup";

/** Above the subtitle's own regions (`CAPTION_Z_INDEX_BASE`). */
export const EMPHASIS_Z_INDEX_BASE = 150_000;

export interface EmphasisMotion {
	big: { inMs: number; outMs: number };
	small: { inMs: number; outMs: number };
}

const round1 = (value: number): number => Math.round(value * 10) / 10;

/** How long the big lines and the small ones take to come in and to go out, in milliseconds. */
export function emphasisMotion(look: Look): EmphasisMotion {
	const { fps, exitRatio, frames } = look.motion;
	const of = (frameCount: number) => {
		const inMs = (frameCount / fps) * 1000;
		return { inMs: round1(inMs), outMs: round1(inMs * exitRatio) };
	};
	return { big: of(frames.big[0]), small: of(frames.label[0]) };
}

export interface CounterStep {
	startMs: number;
	endMs: number;
	value: number;
}

/**
 * The values a counter shows, one frame each, easing out (cubic) from `from` to `to`. Equal values
 * merge, the last holds until `endMs`. A span too short for the frames squeezes them, so `to` is
 * always reached.
 */
export function counterSteps(args: {
	to: number;
	from: number;
	startMs: number;
	endMs: number;
	durationMs: number;
	fps: number;
}): CounterStep[] {
	const { to, from, startMs, endMs, durationMs, fps } = args;
	if (!(endMs > startMs)) return [];
	if (to <= from) return [{ startMs, endMs, value: to }];
	// At most 30 steps, whatever the fps: a 120 fps look must not make 120 regions per counter.
	const n = Math.min(COUNTER_MAX_STEPS, Math.max(1, Math.round((durationMs * fps) / 1000)));
	const frameMs = Math.min(round1(1000 / fps), (endMs - startMs) / n);
	const steps: CounterStep[] = [];
	for (let k = 1; k <= n; k++) {
		const value = Math.round(from + (to - from) * (1 - (1 - k / n) ** 3));
		const last = steps[steps.length - 1];
		if (last && last.value === value) continue;
		const at = k === 1 ? startMs : round1(startMs + (k - 1) * frameMs);
		if (last) last.endMs = at;
		steps.push({ startMs: at, endMs, value });
	}
	return steps;
}

/** The value with the thousands separator the source word used (`1.250`), if it used one. */
function groupedLike(value: number, word: string | undefined): string {
	const separator = word ? /\d{1,3}([.,])\d{3}/.exec(word)?.[1] : undefined;
	const plain = String(value);
	if (!separator || plain.length <= 3) return plain;
	return plain.replace(/\B(?=(\d{3})+$)/g, separator);
}

const COUNTER_MAX_STEPS = 30;
const COUNTER_FROM_WITHIN_MS = 3000;
const COUNTER_MIN_MS = 400;
const COUNTER_MAX_MS = 1000;

/**
 * Units the whole lockup sits above its bottom edge (6 px of the 1080 by 1920 reference): the ink
 * box ends at the cap line, but a plate edge, a stroke and a shadow's blur are drawn a few pixels
 * past it, and the safe frame's floor holds for what is drawn.
 */
export const BOTTOM_MARGIN_UNITS = 6 * PX_PER_UNIT;

type Place = (startMs: number, endMs: number, insetY: number, blockPct: number) => CaptionPlace;

export interface PlacedLockup {
	piece: EmphasisPiece;
	/** At the scale the guard allowed. */
	lockup: Lockup;
	place: CaptionPlace;
	/** % of the frame's height: where the block's bottom edge is. */
	bottomEdgePct: number;
}

/** Where each lockup piece sits: its layout at the scale the guard allows and its bottom edge. */
export function placeLockups(args: {
	pieces: readonly EmphasisPiece[];
	settings: CaptionSettings;
	look: Look;
	aspectValue: number;
	guard?: Place | null;
}): PlacedLockup[] {
	const { pieces, look, aspectValue, guard } = args;
	const limit = limitUnits(look, aspectValue);
	const placed: PlacedLockup[] = [];
	for (const piece of pieces) {
		const { block } = piece;
		// "Captions up here": a top caption at the up inset, and no face guard (see `upCaptionSettings`).
		const settings = block.up ? upCaptionSettings(args.settings, aspectValue) : args.settings;
		const input = {
			kind: block.kind,
			before: block.before.map((word) => word.shown).join(" "),
			core: block.core.map((word) => word.text),
			after: block.after.map((word) => word.shown).join(" "),
			...(block.text !== undefined ? { text: block.text } : {}),
		};
		const base = { look, limit, settings };
		const first = layOutLockup(input, base);
		const blockPct = ((first.heightUnits + BOTTOM_MARGIN_UNITS) / 1080) * 100;
		const place: CaptionPlace =
			guard && !block.up && settings.anchorV !== "top"
				? guard(piece.startMs, piece.endMs, settings.insetY, blockPct)
				: { insetY: settings.insetY, scale: 1 };
		const lockup = place.scale === 1 ? first : layOutLockup(input, { ...base, scale: place.scale });
		// A bottom caption puts the block's bottom edge `insetY` up from the frame's bottom (the face
		// guard only moves those). A top caption puts the block's top edge `insetY` down from the
		// top, kept above the safe frame's floor. Horizontally a lockup is always centred in its
		// column, whatever `anchorH` and `insetX` say: a stacked, centred block is the design.
		// An up lockup is kept whole inside the safe frame: the boxes carry a little padding above
		// the lettering, so the block counts as tall as its highest box, and the top edge of that
		// box (not the lettering) is what sits `insetY` down from the top.
		const tallestUnits = block.up
			? Math.max(
					lockup.heightUnits,
					...lockup.elements.map((element) => element.centre + element.boxHeight / 2),
				)
			: lockup.heightUnits;
		const blockHeightPct = (tallestUnits / 1080) * 100;
		const bottomEdgePct =
			settings.anchorV === "top"
				? Math.min(
						Math.max(place.insetY, 0) + blockHeightPct + (BOTTOM_MARGIN_UNITS / 1080) * 100,
						100 - (settings.safe?.floorInsetY ?? 0),
					)
				: 100 - place.insetY;
		placed.push({ piece, lockup, place, bottomEdgePct });
	}
	return placed;
}

/**
 * The regions of every lockup piece, in the order of the pieces. A small line with no words is not
 * drawn, and neither is a line that would start at or after the piece's end. Ids are
 * `emph-${assetId}-${entryId}-${role}-${index}` (`index`: the piece's place within its block, from
 * 0); the regions of a counter all share the `count` id.
 */
export function emphasisRegions(args: {
	pieces: readonly EmphasisPiece[];
	settings: CaptionSettings;
	look: Look;
	aspectValue: number;
	guard?: Place | null;
}): CaptionTextRegion[] {
	const { settings, look, aspectValue } = args;
	const limit = limitUnits(look, aspectValue);
	const motion = emphasisMotion(look);
	const widthPct = (limit / (aspectValue * 1080)) * 100;
	const regions: CaptionTextRegion[] = [];
	let n = 0;
	let lastCounter = null as { value: number; endMs: number; key: string } | null;

	for (const { piece, lockup, place, bottomEdgePct } of placeLockups(args)) {
		const { block } = piece;

		const startOf = (role: LockupElement["role"]): number =>
			role === "above"
				? piece.aboveStartMs
				: role === "below"
					? piece.belowStartMs
					: piece.bigStartMs;

		const make = (
			element: LockupElement,
			startMs: number,
			endMs: number,
			content: string,
			ease: { inMs: number; outMs: number },
			zIndex: number,
		): CaptionTextRegion => {
			const big = element.role === "big" || element.role === "big2";
			const idRole = element.counter ? "count" : big ? "big" : element.role;
			const heightPct = (element.boxHeight / 1080) * 100;
			const centrePct =
				bottomEdgePct - ((element.centre + BOTTOM_MARGIN_UNITS * place.scale) / 1080) * 100;
			const fades = ease.inMs > 0 || ease.outMs > 0;
			const fx = big
				? {
						trackingEm: element.trackingEm,
						...(element.plate ? { linePlate: element.plate } : {}),
					}
				: settings.fx;
			return {
				space: "frame",
				verticalAlign: "center",
				id: `emph-${block.assetId}-${block.entryId}-${idRole}-${piece.index}`,
				startMs,
				endMs,
				type: "text",
				content,
				position: { x: 50 - widthPct / 2, y: centrePct - heightPct / 2 },
				size: { width: widthPct, height: heightPct },
				style: {
					color: element.color,
					backgroundColor: "transparent",
					fontSize: element.fontSize,
					fontFamily: element.fontFamily,
					fontWeight: "normal",
					fontStyle: "normal",
					textDecoration: "none",
					textAlign: "center",
					textAnimation: fades ? "fade" : "none",
				},
				zIndex,
				...(element.effects !== "none" && settings.strokeEm > 0
					? { stroke: { color: settings.strokeColor, em: settings.strokeEm } }
					: {}),
				...(element.effects !== "none" && settings.shadow
					? { shadow: { color: "rgba(0, 0, 0, 0.85)", blurEm: 0.2, yEm: 0.05 } }
					: {}),
				...(fx ? { fx } : {}),
				...(element.blend ? { blend: element.blend } : {}),
				...(element.fontFallback ? { fontFallback: element.fontFallback } : {}),
				...(fades ? { animationMs: ease.inMs, animationOutMs: ease.outMs } : {}),
			};
		};

		for (const element of lockup.elements) {
			const big = element.role === "big" || element.role === "big2";
			const startMs = startOf(element.role);
			// A line that starts as the piece ends has nothing to show.
			if (startMs >= piece.endMs) continue;
			const small = motion.small;
			const sized = big ? motion.big : small;
			const ease = { inMs: piece.entrance ? sized.inMs : 0, outMs: piece.exit ? sized.outMs : 0 };
			const zIndex = EMPHASIS_Z_INDEX_BASE + n++;

			if (element.counter) {
				const to = element.counter.value;
				const numberWord = block.core[0];
				const durationMs = numberWord
					? Math.min(
							COUNTER_MAX_MS,
							Math.max(COUNTER_MIN_MS, (numberWord.endSec - numberWord.startSec) * 1000),
						)
					: COUNTER_MIN_MS;
				const previous = lastCounter;
				const from =
					previous &&
					piece.startMs - previous.endMs <= COUNTER_FROM_WITHIN_MS &&
					previous.value < to
						? previous.value
						: 0;
				const sourceWord = block.text !== undefined ? block.text.split(/\s+/)[0] : numberWord?.text;
				const show = (value: number) =>
					`${element.counter?.prefix}${groupedLike(value, sourceWord)}${element.counter?.suffix}`;
				const key = `${block.assetId}/${block.entryId}`;
				// The rest of a counter a trim or a seam cut in two: the number is already counted.
				if (!piece.entrance || previous?.key === key) {
					regions.push(
						make(
							element,
							startMs,
							piece.endMs,
							show(to),
							{ inMs: 0, outMs: piece.exit ? motion.big.outMs : 0 },
							zIndex,
						),
					);
					lastCounter = { value: to, endMs: piece.endMs, key };
					continue;
				}
				const steps = counterSteps({
					to,
					from,
					startMs,
					endMs: piece.endMs,
					durationMs,
					fps: look.motion.fps,
				});
				steps.forEach((step, i) => {
					const last = i === steps.length - 1;
					const content = show(step.value);
					regions.push(
						make(
							element,
							step.startMs,
							step.endMs,
							content,
							{ inMs: 0, outMs: last && piece.exit ? motion.big.outMs : 0 },
							zIndex,
						),
					);
				});
				lastCounter = { value: to, endMs: piece.endMs, key };
				continue;
			}
			regions.push(make(element, startMs, piece.endMs, element.text, ease, zIndex));
		}
	}
	return regions;
}
