// Choosing a look: the one write that puts a look on a project. Imports `captions/settings.ts`
// for what counts as the stored blob; `settings.ts` never imports this file.

import {
	captionStyleOf,
	getCaptionSettings,
	legacyBlob,
	storedCaptions,
} from "../captions/settings";
import type { AxcutDocument } from "../schema";
import { builtInLook, DEFAULT_LOOK_ID } from "./catalog";
import { clampLook, type Look, type SubtitleEntrance } from "./model";
import { applyLookEmphasisPatch } from "./patch";
import { readProjectLook } from "./read";

/**
 * The document with this look chosen: a deep copy of the look in `project.look`, and the two keys
 * of the stored caption blob that a look decides, `lineRules: "plugin"` (the line engine) and
 * `language: null` (the transcript's own words, so a translation the project showed is not
 * drawn). Every other key of the blob stays as it is, and so do the transcripts and every line
 * cut, join and hidden word on them: nothing is materialised, nothing is copied from the look into
 * the blob, so a later Customize or a second look is never shadowed by a stale value.
 *
 * There is no aspect: the look carries a place for each shape of frame, and the reader picks one.
 * Returns a new document; the one given is not changed.
 */
export function withLook(doc: AxcutDocument, look: Look): AxcutDocument {
	return {
		...doc,
		project: { ...doc.project, look: JSON.parse(JSON.stringify(look)) as Look },
		legacyEditor: {
			...(legacyBlob(doc) ?? {}),
			captions: { ...(storedCaptions(doc) ?? {}), lineRules: "plugin", language: null },
		},
	};
}

/**
 * What an edit that turns the captions on does about the look (the talking-head edit): a project with
 * no look whose caption style is still the default one, `classic`, gets the default look, chosen as
 * `withLook` chooses one. A project that has a look, or an old style the user picked, comes back
 * as it is (the same object): an edit never replaces a style someone chose.
 */
export function withDefaultLookForEdit(doc: AxcutDocument, aspectValue: number): AxcutDocument {
	if (readProjectLook(doc)) return doc;
	if (captionStyleOf(getCaptionSettings(doc, aspectValue)) !== "classic") return doc;
	const look = builtInLook(DEFAULT_LOOK_ID);
	return look ? withLook(doc, look) : doc;
}

/**
 * The document with the look's emphasis kinds and color changed (`applyLookEmphasisPatch`). The same
 * document when the project has no look or nothing comes out different.
 */
export function withLookEmphasis(
	doc: AxcutDocument,
	patch: { kinds?: readonly string[]; color?: string },
): AxcutDocument {
	const look = readProjectLook(doc);
	if (!look) return doc;
	const next = applyLookEmphasisPatch(look, patch);
	if (JSON.stringify(next) === JSON.stringify(look)) return doc;
	return { ...doc, project: { ...doc.project, look: next } };
}

/**
 * The document with how the subtitle moves changed: its entrance, and whether it builds word by
 * word (`subtitle.build`) or shows the whole line. `subtitle` is kept in step with the entrance
 * (`"cut"` for none, otherwise `"ease"`), so a build that does not know `entrance` still cuts or
 * fades as near as it can. The same document when the project has no look or nothing changes.
 */
export function withLookMotion(
	doc: AxcutDocument,
	patch: { entrance?: SubtitleEntrance; build?: boolean },
): AxcutDocument {
	const look = readProjectLook(doc);
	if (!look) return doc;
	const motion =
		patch.entrance === undefined
			? look.motion
			: {
					...look.motion,
					entrance: patch.entrance,
					subtitle: patch.entrance === "none" ? "cut" : "ease",
				};
	const subtitle =
		patch.build === undefined ? look.subtitle : { ...look.subtitle, build: patch.build };
	const next = clampLook({ ...look, motion, subtitle });
	if (JSON.stringify(next) === JSON.stringify(look)) return doc;
	return { ...doc, project: { ...doc.project, look: next } };
}
