// What the agent and the MCP server know of looks: the runtime that reaches the owner's own looks,
// and the pure helpers the caption tools use. The tools themselves are in `caption-tools.ts`
// (getCaptions, setCaptionSettings, saveCaptionLook); the file the own looks live in is the app's
// (`electron/looks/looksStore.ts`), reached here only through `LooksRuntime`. No IPC, no fs.

import { BUILT_IN_LOOKS, builtInLook } from "../../src/lib/ai-edition/looks/catalog";
import { cleanLookName, myLookFrom } from "../../src/lib/ai-edition/looks/mine";
import type { Look, LookSource } from "../../src/lib/ai-edition/looks/model";
import { readProjectLook } from "../../src/lib/ai-edition/looks/read";
import type { AxcutDocument } from "../../src/lib/ai-edition/schema";

/**
 * The owner's own looks, as a tool can reach them. `LooksStore` is one. A runtime that has none
 * (a test, a headless run with no app data folder) leaves it out, and a tool that needs it says so.
 */
export interface LooksRuntime {
	/** The own looks. Rejects on a failure of the disk, never on what the file holds. */
	list(): Promise<Look[]>;
	/** Adds or replaces an own look, and answers the list as it stands after. */
	save(look: Look): Promise<Look[]>;
}

/** A look as a caller picks one: by `id`, with `name` and `source` to tell them apart. */
export interface LookChoice {
	id: string;
	name: string;
	source: LookSource;
}

/** The five that ship, then the owner's, in the file's order. */
export function lookChoices(myLooks: readonly Look[]): LookChoice[] {
	return [...BUILT_IN_LOOKS, ...myLooks].map((look) => ({
		id: look.id,
		name: look.name,
		source: look.source,
	}));
}

/** The look with this id: one that ships first (an own look never takes its id), then an own one. */
export function findLook(id: string, myLooks: readonly Look[]): Look | null {
	return builtInLook(id) ?? myLooks.find((look) => look.id === id) ?? null;
}

/**
 * The project's look as an own look under `name`, or the refusal that says why not. The name goes
 * through `myLookFrom`: cleaned, a name a look that ships has gets a number, and a name an own
 * look already has (any case) reuses that look's id, so saving it again replaces it. `replaced` says
 * which of the two it is.
 */
export function lookToSave(
	document: AxcutDocument,
	name: string,
	myLooks: readonly Look[],
): { look: Look; replaced: boolean } | { refusal: string } {
	const look = readProjectLook(document);
	if (!look) {
		return {
			refusal:
				"Choose a look first (setCaptionSettings with look): this project has none to save, and an old style is not a look.",
		};
	}
	if (cleanLookName(name) === "") {
		return { refusal: "A look needs a name: pass name with some letters in it." };
	}
	const saved = myLookFrom(look, name, myLooks);
	return { look: saved, replaced: myLooks.some((other) => other.id === saved.id) };
}

/**
 * Why a call to the own looks failed, in words a model may read: the refusal of the store as it
 * says it, a failure of the disk by its code. The message of a disk error carries the path of the
 * file, which holds the user's name, so it is never passed on.
 */
export function looksFailureMessage(error: unknown): string {
	if (error instanceof Error && error.name === "LooksStoreError") return error.message;
	const code = (error as NodeJS.ErrnoException | null)?.code;
	return typeof code === "string" ? `disk error ${code}` : "an unexpected error";
}
