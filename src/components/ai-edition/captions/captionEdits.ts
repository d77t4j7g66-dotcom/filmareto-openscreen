// The one queue every write of the captions pane goes through: the edits of the caption line list
// (a word fixed, a line cut or joined, words hidden) and the two writes of the script box (its text,
// "Match the script").
//
// The queue is the module's, not a component's: the list and the script box are two components, and
// two edits in quick succession (a field that saves on blur and the click that commits the script)
// must run one after the other, each on the document the one before it left. Two queues, one per
// component, would let them both start from the same document, the second undoing the first.

import type { MeasureText } from "@/lib/ai-edition/annotations/placement";
import {
	type ApplyLookCounts,
	dressGraphicsWithLook,
} from "@/lib/ai-edition/looks/applyToGraphics";
import { lookGraphicsStyle } from "@/lib/ai-edition/looks/graphicsStyle";
import type { Look } from "@/lib/ai-edition/looks/model";
import { readProjectLook } from "@/lib/ai-edition/looks/read";
import type { AxcutDocument } from "@/lib/ai-edition/schema";
import { useProjectStore } from "@/lib/ai-edition/store/projectStore";
import {
	ensureKeycapFont,
	type KeycapFont,
	renderKeycapImage,
} from "@/lib/ai-edition/timeline/keycapImage";

/** What an edit does: the document as it is now, to the document it should be. */
export type CaptionEdit = (doc: AxcutDocument) => AxcutDocument;

export interface CaptionEditOptions {
	/**
	 * Called when the save did not land, just BEFORE the edit is taken off the screen again. The
	 * script box uses it to say what the stored text is about to be, so that its field does not
	 * follow the store back to the old text and lose what was typed.
	 */
	onRollback?: () => void;
}

/**
 * What one edit does to the project: the latest document, on screen at once, and ONE save with ONE
 * undo step.
 *
 * The same optimistic pair the neighbouring panes use (`useCaptions.set`, `applyAgentDocumentIfCurrent`):
 *   - `setDocument(updated, { history: false })` puts the edit on screen now. The list is a view of
 *     the store's document, and without it a fixed word shows its old text until the save has come
 *     back from the main process (about a tenth of a second: a visible flicker);
 *   - `saveDocument(updated, { history: true, historyBase: previous })` is the edit, and the only
 *     write that records. `historyBase` is what makes that possible: by then the store holds
 *     `updated`, so its own idea of "previous" is the new document. It records only once the write
 *     has landed, so a save that fails leaves nothing on the undo stack.
 *
 * A save that does not land (`false`, or a throw) takes the edit off the screen again: the previous
 * document goes back through `setState`, around the recording writers, so the restore records
 * nothing, and only while the store still holds this edit's document. `false` also means "an undo
 * overtook this write", and there the store holds what the user asked to return to.
 *
 * Resolves `true` when the project holds the edit's result afterwards: it was saved, or it changed
 * nothing. `false` when it was not saved (and has been taken back). Never rejects.
 *
 * An edit asked for in one project does nothing in another: the queue can still be working when the
 * user switches, and an edit built for one document must not be written over the next.
 */
async function run(
	next: CaptionEdit,
	projectId: string | null,
	options: CaptionEditOptions,
): Promise<boolean> {
	try {
		// Read when the edit RUNS, not when it was asked for: the edit before it has landed by now, and
		// this one starts from what that left.
		const state = useProjectStore.getState();
		const { document: previous, dirty, setDocument, saveDocument } = state;
		if (!previous || state.projectId !== projectId) return false;
		const updated = next(previous);
		// An operation that changes nothing returns the very same document: no store write, no save,
		// and no undo step for a Ctrl+Z that would seem to do nothing.
		if (updated === previous) return true;
		setDocument(updated, { history: false });
		let failure: unknown;
		let saved = false;
		try {
			saved = await saveDocument(updated, { history: true, historyBase: previous });
		} catch (error) {
			failure = error;
		}
		if (saved) return true;
		// `saveDocument` has already told the user (a toast); the log is for the report that comes later.
		console.warn(
			"[captions] a caption edit was not saved",
			...(failure === undefined ? [] : [failure]),
		);
		if (useProjectStore.getState().document === updated) {
			options.onRollback?.();
			useProjectStore.setState({ document: previous, dirty });
		}
		return false;
	} catch (error) {
		console.warn("[captions] a caption edit failed:", error);
		return false;
	}
}

/**
 * The edits, one after the other: a promise chain. `run` never rejects, so one failed edit does not
 * stop the next.
 */
let queue: Promise<unknown> = Promise.resolve();

/**
 * Queue an edit: it runs when the ones before it are done, on the document they left. Resolves with
 * the outcome (see `run`): `true` when the project holds its result, `false` when it was not saved.
 */
export function applyEdit(next: CaptionEdit, options: CaptionEditOptions = {}): Promise<boolean> {
	const projectId = useProjectStore.getState().projectId;
	const done = queue.then(() => run(next, projectId, options));
	queue = done;
	return done;
}

/** For tests: forget the edits still in the queue, so one that never settled blocks no later test. */
export function resetCaptionEditQueue(): void {
	queue = Promise.resolve();
}

/**
 * "Apply look to graphics": the titles, PiPs, arrows and keycaps already on the timeline take the
 * project's look, in ONE edit (one save, one undo step).
 *
 * The keycap pictures need a canvas and the look's font, so they are drawn first, outside the
 * queue. The edit itself is synchronous and runs inside the queue on the document the earlier edits
 * left, so what changed during the awaits (a title added, a line fixed) is kept. A failed render
 * skips that cap (counted in `keycapsLeft`), never the save.
 *
 * Resolves with the counts, or `null` when nothing was saved: no look, nothing to change, another
 * project by the time the awaits ended, or a save that did not land. `onNothing` is called when the
 * project has a look and there was nothing to change (no graphic, or all of them dressed already),
 * so the caller can say so: a press that does nothing silently looks like a broken button.
 */
export async function applyLookToProjectGraphics(options: {
	measure: MeasureText;
	renderKeycap?: (
		token: string,
		theme: "dark" | "light",
		font: KeycapFont,
	) => string | null | Promise<string | null>;
	/** Called when the project has a look and there was nothing to change. */
	onNothing?: () => void;
}): Promise<ApplyLookCounts | null> {
	const { projectId, document } = useProjectStore.getState();
	const look = readProjectLook(document);
	if (!document || !look) return null;
	const style = lookGraphicsStyle(look);
	const font: KeycapFont = {
		family: style.font.family,
		fallback: style.font.fallback,
		bold: style.font.bold,
	};
	const drawnIn = keycapDressOf(look);
	const render =
		options.renderKeycap ??
		((token: string, theme: "dark" | "light", f: KeycapFont) =>
			renderKeycapImage([token], theme, f)?.dataUrl ?? null);
	await ensureKeycapFont(font);
	const drawn = new Map<string, string | null>();
	const keycapImages = new Map<string, string>();
	for (const region of document.annotations) {
		const token = region.annotationSource === "keycap" ? region.keycapToken : undefined;
		if (!token) continue;
		if (!drawn.has(token)) {
			try {
				drawn.set(token, (await render(token, style.theme, font)) ?? null);
			} catch {
				drawn.set(token, null);
			}
		}
		const image = drawn.get(token);
		if (image) keycapImages.set(region.id, image);
	}
	if (useProjectStore.getState().projectId !== projectId) return null;
	let counts: ApplyLookCounts | null = null;
	let changed = false;
	let lookGone = false;
	const saved = await applyEdit((doc) => {
		// The look can change while the pictures are drawn (the font loads, the render awaits): a key
		// picture drawn in the old look is not put in the new one, it is left as it is and counted.
		const now = readProjectLook(doc);
		lookGone = !now;
		const stale = !now || keycapDressOf(now) !== drawnIn;
		const result = dressGraphicsWithLook(doc, {
			measure: options.measure,
			keycapImages: stale ? new Map() : keycapImages,
		});
		counts = result.counts;
		changed = result.document !== doc;
		return result.document;
	});
	if (saved && !changed && !lookGone) options.onNothing?.();
	return saved && changed ? counts : null;
}

/** What a keycap picture is drawn in: the theme and the font of the look. */
function keycapDressOf(look: Look): string {
	const { theme, font } = lookGraphicsStyle(look);
	return [theme, font.family, font.fallback ?? "", font.bold ? "bold" : "regular"].join("|");
}
