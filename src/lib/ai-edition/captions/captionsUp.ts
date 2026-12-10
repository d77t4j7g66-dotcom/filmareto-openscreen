// "Captions up here": the subtitle, the emphasis and the speech graphics of a stretch of speech
// go to the top of the frame (Decision 6). It is a word flag (`word.caption.up`), set from the
// caption list, not a timeline lane.
//
// A line is up when its FIRST shown word carries the flag; the whole line moves, so a line that
// starts before the stretch and ends inside it stays down. Pure `(document, ...) => document`,
// written through `withTranscript` so the legacy mirror cannot drift. It does not touch
// `lineRules`: a project with a look already reads the plugin rules. Where an up caption sits
// is `upCaptionSettings` in `graphics/places.ts`.

import { withTranscript } from "../document/transcript";
import { readProjectLook } from "../looks/read";
import type { AxcutDocument } from "../schema";
import { isGeneratedAssetId } from "../timeline/clip-parts";
import { withFlags } from "./wordEdits";

export const CAPTIONS_UP_FLAG = "up";

export class CaptionsUpError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "CaptionsUpError";
	}
}

/** Set (`true`) or clear (`false`) "captions up here" on the shown words from one word to another. */
export function setCaptionsUp(
	document: AxcutDocument,
	assetId: string,
	fromWordId: string,
	toWordId: string,
	up: boolean,
): AxcutDocument {
	if (!readProjectLook(document)) {
		throw new CaptionsUpError("Choose a look first (look): captions up here needs one.");
	}
	if (isGeneratedAssetId(assetId)) {
		throw new CaptionsUpError(
			`Cannot move the captions of "${assetId}" up: it is generated media, and this goes on recorded speech.`,
		);
	}
	const transcript = document.transcripts.find((t) => t.assetId === assetId);
	if (!transcript) {
		throw new CaptionsUpError(
			`Cannot move the captions of asset "${assetId}" up: it has no transcript.`,
		);
	}
	const at = (wordId: string): number => {
		const position = transcript.words.findIndex((word) => word.id === wordId);
		if (position < 0) {
			throw new CaptionsUpError(`Unknown word "${wordId}" of asset "${assetId}".`);
		}
		return position;
	};
	const a = at(fromWordId);
	const b = at(toWordId);
	const from = Math.min(a, b);
	const to = Math.max(a, b);
	const words = transcript.words.map((word, position) =>
		position >= from && position <= to && word.caption?.hidden !== true
			? withFlags(word, { up })
			: word,
	);
	if (words.every((word, position) => word === transcript.words[position])) return document;
	return withTranscript(document, { ...transcript, words });
}
