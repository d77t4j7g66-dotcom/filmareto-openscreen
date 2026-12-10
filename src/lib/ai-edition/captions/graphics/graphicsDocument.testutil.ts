// A 9:16 document with a look and sixteen Greek words, for the tests of speech graphics. Test-only.

import { type AxcutDocument, documentSchema } from "../../schema";
import { emphasisDocument } from "../emphasis/emphasisDocument.testutil";
import type { GraphicEntry, GraphicRow } from "./model";

/** A graphic entry (`fields` empty unless given; `rows` only when given). */
export function graphic(
	id: string,
	from: string,
	to: string,
	kind: string,
	fields: Record<string, string> = {},
	rows?: GraphicRow[],
): GraphicEntry {
	return {
		id,
		fromWordId: from,
		toWordId: to,
		kind,
		fields,
		...(rows ? { rows } : {}),
	};
}

export interface GraphicsDocumentOptions {
	/** A built-in look id (default `"filmareto"`); `null` leaves the project with no look. */
	look?: string | null;
	/** Written raw into `transcripts[0].graphics` and the primary `transcript`. */
	graphics?: readonly unknown[];
	/** Written raw into `transcripts[0].emphasis` and the primary `transcript`. */
	entries?: readonly unknown[];
	extra?: (doc: AxcutDocument) => AxcutDocument;
}

export function graphicsDocument(options: GraphicsDocumentOptions = {}): AxcutDocument {
	const { look, graphics, entries, extra } = options;
	const base = emphasisDocument({
		...(look !== undefined ? { look } : {}),
		...(entries ? { entries } : {}),
	});
	const transcript = {
		...base.transcripts[0],
		...(graphics ? { graphics: [...graphics] } : {}),
	};
	const doc = documentSchema.parse({ ...base, transcript, transcripts: [transcript] });
	return extra ? extra(doc) : doc;
}
