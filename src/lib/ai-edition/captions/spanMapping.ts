// Mapping a span of source seconds onto the ruler. A leaf module: the caption cues, the emphasis
// blocks and the speech graphics all read it, and none of them may import another for it.

import { placementRawSec, type TranscriptPlacement } from "../timeline/aggregated-transcript";

/**
 * Map a source-time span onto the ruler through the clips that play it.
 *
 * The inverse of `virtualSpanToSourceSpans` (region-ventilation): a line whose
 * source range is split across two clips — or played twice by a duplicated clip —
 * yields one timeline span per covering clip, so the caption appears wherever
 * its audio actually plays and nowhere else. A span no clip plays yields [].
 */
export function sourceSpanToTimelineSpans(
	assetId: string,
	startSec: number,
	endSec: number,
	/** Clips, or a voiceover lane's placements — this reads only `assetId`, the source
	 *  window and the ruler head, which both providers carry (issue #560). `AxcutClip`
	 *  stays structurally assignable, so every existing caller is unaffected. */
	clips: TranscriptPlacement[],
): Array<{ startSec: number; endSec: number }> {
	const out: Array<{ startSec: number; endSec: number }> = [];
	for (const clip of clips) {
		if (clip.assetId !== assetId) continue;
		const clipSourceEnd = clip.sourceEndSec ?? Number.POSITIVE_INFINITY;
		const s = Math.max(startSec, clip.sourceStartSec);
		const e = Math.min(endSec, clipSourceEnd);
		if (e <= s) continue;
		// Through `placementRawSec`, never the subtraction it used to write here: a clip
		// carrying an added word plays its media in pieces, and the seconds after the
		// insertion sit further along the ruler than their distance from the clip's start.
		// Writing the short version here is what put every caption after an insertion early.
		out.push({ startSec: placementRawSec(clip, s), endSec: placementRawSec(clip, e) });
	}
	// Onto the ruler the viewer actually sees. Expanding BOTH ends does the whole job:
	return out;
}

/**
 * Where a word starts on one stretch of the ruler (`span`, seconds), in ms: a word that plays
 * before the stretch starts at its start, one that plays on a later stretch at its end, one no clip
 * plays at the stretch's start. Shared by the emphasis blocks and the speech graphics.
 */
export function wordStartOnSpanMs(
	assetId: string,
	word: { startSec: number; endSec: number },
	span: { startSec: number; endSec: number },
	placements: TranscriptPlacement[],
): number {
	const startMs = Math.round(span.startSec * 1000);
	const endMs = Math.max(Math.round(span.endSec * 1000), startMs + 1);
	const mapped = sourceSpanToTimelineSpans(assetId, word.startSec, word.endSec, placements);
	const here =
		mapped.find((piece) => piece.startSec < span.endSec && piece.endSec > span.startSec) ??
		mapped[0];
	if (!here) return startMs;
	return Math.min(Math.max(Math.round(here.startSec * 1000), startMs), endMs);
}
