// Which speech graphics are drawn: the entries a look gives a graphic to, with their words.
//
// An entry is drawn when the project has a look, its kind is one this build knows, its asset is not
// generated media and it has what the kind shows (a Pill or Title its text, a Lower third or Follow
// its name; a Steps list its rows). Nothing here draws.

import { isGeneratedAssetId } from "../../document/insertion";
import { readProjectLook } from "../../looks/read";
import type { AxcutDocument } from "../../schema";
import {
	type GraphicEntry,
	type GraphicKind,
	type GraphicRow,
	graphicKindOf,
	graphicWordIds,
	readGraphics,
} from "./model";

export interface DrawnGraphic {
	entryId: string;
	assetId: string;
	kind: GraphicKind;
	fromWordId: string;
	toWordId: string;
	wordIds: string[];
	fields: Record<string, string>;
	rows: GraphicRow[];
}

function hasWhatItShows(kind: GraphicKind, entry: GraphicEntry): boolean {
	switch (kind) {
		case "pill":
		case "title":
			return (entry.fields.text ?? "").length > 0;
		case "lower-third":
		case "follow":
			return (entry.fields.name ?? "").length > 0;
		case "steps":
			return (entry.rows?.length ?? 0) > 0;
	}
}

/** The drawn graphics of the project, by asset. Empty for a project with no look. */
export function drawnGraphics(document: AxcutDocument): Map<string, DrawnGraphic[]> {
	const drawn = new Map<string, DrawnGraphic[]>();
	if (!readProjectLook(document)) return drawn;
	for (const transcript of document.transcripts) {
		if (isGeneratedAssetId(transcript.assetId)) continue;
		const graphics: DrawnGraphic[] = [];
		for (const entry of readGraphics(transcript)) {
			const kind = graphicKindOf(entry);
			if (kind === null || !hasWhatItShows(kind, entry)) continue;
			const wordIds = graphicWordIds(transcript, entry);
			if (wordIds.length === 0) continue;
			graphics.push({
				entryId: entry.id,
				assetId: transcript.assetId,
				kind,
				fromWordId: entry.fromWordId,
				toWordId: entry.toWordId,
				wordIds,
				fields: { ...entry.fields },
				rows: (entry.rows ?? []).map((row) => ({ ...row })),
			});
		}
		if (graphics.length > 0) drawn.set(transcript.assetId, graphics);
	}
	return drawn;
}
