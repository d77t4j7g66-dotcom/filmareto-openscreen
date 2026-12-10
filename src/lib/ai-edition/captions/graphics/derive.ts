// One derivation of the speech graphics of a project, from the lines and placements the caller
// passes in (`cues.ts` imports this module, so it cannot import `cues.ts`): the blocks in source
// seconds, their pieces on the ruler, and the stretches the subtitle steps aside for.
//
// Never gated on `settings.enabled`: a graphic plays whether or not the subtitle layer is on.

import type { AxcutDocument } from "../../schema";
import type { TranscriptPlacement } from "../../timeline/aggregated-transcript";
import type { CaptionLine } from "../lines";
import { type CaptionSettings, captionUsesLineEngine } from "../settings";
import type { AsideSpan } from "./aside";
import { STEP_ASIDE_KINDS } from "./kinds";
import { drawnGraphics } from "./resolve";
import { type GraphicBlock, type GraphicPiece, graphicPieces, planGraphics } from "./timing";

export interface SpeechGraphics {
	/** Source seconds. */
	blocks: GraphicBlock[];
	/** On the ruler. */
	pieces: GraphicPiece[];
	/** Asset -> source-second spans: a Title's and a Follow's are its own words', a Lower third's its block. */
	aside: Map<string, AsideSpan[]>;
}

const empty = (): SpeechGraphics => ({ blocks: [], pieces: [], aside: new Map() });

function asideOf(block: GraphicBlock): AsideSpan | null {
	if (!STEP_ASIDE_KINDS.includes(block.kind)) return null;
	if (block.kind === "lower-third") return { startSec: block.startSec, endSec: block.endSec };
	if (block.words.length === 0) return null;
	return {
		startSec: block.words[0].startSec,
		endSec: Math.max(...block.words.map((word) => word.endSec)),
	};
}

export function deriveSpeechGraphics(
	document: AxcutDocument,
	settings: CaptionSettings,
	args: {
		placements: readonly TranscriptPlacement[];
		lines: ReadonlyMap<string, readonly CaptionLine[]>;
		/** Only the stretches the subtitle steps aside for are wanted: the pieces are not built. */
		asideOnly?: boolean;
	},
): SpeechGraphics {
	const drawn = drawnGraphics(document);
	if (drawn.size === 0) return empty();
	const transcripts = new Map(document.transcripts.map((t) => [t.assetId, t]));
	// The cues ignore `up` on translated lines, so the graphics do not follow a flag nothing obeys.
	const useUp = captionUsesLineEngine(settings);
	const blocks: GraphicBlock[] = [];
	for (const [assetId, entries] of drawn) {
		const transcript = transcripts.get(assetId);
		const lines = args.lines.get(assetId);
		// An asset with no lines is not on the lane: nothing of it plays.
		if (!transcript || !lines) continue;
		blocks.push(...planGraphics({ transcript, entries, lines, useUp }));
	}
	const aside = new Map<string, AsideSpan[]>();
	for (const block of blocks) {
		const span = asideOf(block);
		if (!span) continue;
		const list = aside.get(block.assetId);
		if (list) list.push(span);
		else aside.set(block.assetId, [span]);
	}
	return { blocks, pieces: args.asideOnly ? [] : graphicPieces(blocks, args.placements), aside };
}
