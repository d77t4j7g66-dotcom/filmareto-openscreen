// Which emphasis entries are drawn, and what the line engine must keep whole for them.
//
// An entry is drawn when the project has a look, the entry is kept (not Claude's suggestion), its
// kind is one this build knows and the look draws (`drawnKindsOf`), and its asset is not generated
// media. A project with none of that runs the line engine exactly as it always did.

import { isGeneratedAssetId } from "../../document/insertion";
import type { EmphasisKind } from "../../looks/model";
import { readProjectLook } from "../../looks/read";
import type { AxcutDocument, AxcutTranscript } from "../../schema";
import { drawnKindsOf } from "./kinds";
import { type EmphasisEntry, emphasisKindOf, entryWordIds, readEmphasis } from "./model";

export interface DrawnEntry {
	entryId: string;
	assetId: string;
	kind: EmphasisKind;
	fromWordId: string;
	toWordId: string;
	wordIds: string[];
	text?: string;
}

/** The kind of the entry when this build knows it and the look draws it, else `null`. */
export function drawnKindOf(
	entry: Pick<EmphasisEntry, "kind">,
	drawnKinds: readonly EmphasisKind[],
): EmphasisKind | null {
	const kind = emphasisKindOf(entry);
	return kind !== null && drawnKinds.includes(kind) ? kind : null;
}

/** The drawn entries of the project, by asset. Empty for a project with no look. */
export function drawnEmphasis(document: AxcutDocument): Map<string, DrawnEntry[]> {
	const drawn = new Map<string, DrawnEntry[]>();
	const look = readProjectLook(document);
	if (!look) return drawn;
	const kinds = drawnKindsOf(look);
	if (kinds.length === 0) return drawn;
	for (const transcript of document.transcripts) {
		if (isGeneratedAssetId(transcript.assetId)) continue;
		const entries: DrawnEntry[] = [];
		for (const entry of readEmphasis(transcript)) {
			if (entry.suggested) continue;
			const kind = drawnKindOf(entry, kinds);
			if (kind === null) continue;
			const wordIds = entryWordIds(transcript, entry);
			if (wordIds.length === 0) continue;
			entries.push({
				entryId: entry.id,
				assetId: transcript.assetId,
				kind,
				fromWordId: entry.fromWordId,
				toWordId: entry.toWordId,
				wordIds,
				...(entry.text !== undefined ? { text: entry.text } : {}),
			});
		}
		if (entries.length > 0) drawn.set(transcript.assetId, entries);
	}
	return drawn;
}

/**
 * The word ids the line engine must not break after: every word of an entry but its last VISIBLE
 * one. A hidden word, or one with no text, is not among the engine's words, so it is not counted.
 */
export function emphasisGlue(
	entries: readonly DrawnEntry[],
	transcript: Pick<AxcutTranscript, "words">,
): ReadonlySet<string> {
	const glue = new Set<string>();
	if (entries.length === 0) return glue;
	const visible = new Set<string>();
	for (const word of transcript.words) {
		if (word.caption?.hidden) continue;
		if (word.text.split(/\s+/).every((piece) => piece.length === 0)) continue;
		visible.add(word.id);
	}
	for (const entry of entries) {
		const shown = entry.wordIds.filter((id) => visible.has(id));
		for (const id of shown.slice(0, -1)) glue.add(id);
	}
	return glue;
}
