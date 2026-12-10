/**
 * Whether the compositor can draw a font on this machine, for the Captions pane: the Customize
 * font picker and the missing-font note beside the look tiles. The hook only supplies the answer;
 * where it is shown is the pane's business.
 *
 * Fails open, on purpose. A name reads as installed until the machine says it is not, and stays
 * installed when the machine does not answer (no addon, a failed probe, a browser tab). The
 * pane's note says a look's font is missing: claiming that wrongly is the damage, while a missing
 * note on a machine that cannot tell costs nothing. What the machine answers is "can the
 * compositor draw it": on Windows and Linux a family that does not ship is missing, because the
 * export draws the fallback for it in a look's text, which carries one for the five looks and for
 * every look the app writes (not for a hand-edited `looks.json` entry with `fontFallback: ""`).
 *
 * A family the app ships (`TEXT_FONT_FAMILIES`) is installed by definition: the compositor loads
 * it from its own file, whatever the machine has. The machine says so too, so skipping the
 * question only saves an IPC call.
 *
 * The answers live in one module-level cache and every mounted consumer is told when one lands,
 * the way `useSegmentationSupport` memoises its probe, but here a consumer must re-render, and
 * the pane mounts the hook in more than one place.
 */

import { useSyncExternalStore } from "react";
import { TEXT_FONT_FAMILIES } from "@/lib/textFonts";
import { queryFontsInstalled } from "../compositorViewClient";

export interface InstalledFonts {
	/** `true` for a shipped family and for any name the machine has not said is missing. */
	isInstalled(name: string): boolean;
	/** Asks the machine about `name`, once per session; the hook re-renders if it says missing.
	 *  Call it from an effect or an event handler, not while rendering. */
	ask(name: string): void;
}

const SHIPPED: ReadonlySet<string> = new Set(TEXT_FONT_FAMILIES);

/** The names the machine said are not installed. A Set, not an object: names are typed by the
 *  user, and "__proto__" must be a name like any other. */
const missing = new Set<string>();
/** Every name asked about, answered or not: a failed probe is not asked again on every render. */
const asked = new Set<string>();
const listeners = new Set<() => void>();
/** Bumped by a reset, so an answer that was in flight across it is dropped. */
let generation = 0;

function isInstalled(name: string): boolean {
	return SHIPPED.has(name) || !missing.has(name);
}

function ask(name: string): void {
	if (typeof name !== "string" || name === "" || SHIPPED.has(name) || asked.has(name)) {
		return;
	}
	asked.add(name);
	const asking = generation;
	queryFontsInstalled([name])
		// The client never rejects; a rejection would still be a probe that broke, not a verdict.
		.catch((): Record<string, boolean> => ({}))
		.then((installed) => {
			if (asking !== generation || installed?.[name] !== false) {
				return;
			}
			missing.add(name);
			publish();
		});
}

/** What `useSyncExternalStore` compares: a new object each time the cache changes, so every
 *  consumer renders again, and the same object (so the same `ask`) while it does not. */
let snapshot: InstalledFonts = { isInstalled: (name) => isInstalled(name), ask };

function publish(): void {
	snapshot = { isInstalled: (name) => isInstalled(name), ask };
	for (const listener of [...listeners]) {
		listener();
	}
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

function getSnapshot(): InstalledFonts {
	return snapshot;
}

/** Test seam: empties the cache, and drops any answer still on its way, so each test observes its
 *  own mock. Every test that uses the hook calls it in `beforeEach`. */
export function resetInstalledFontsForTests(): void {
	generation += 1;
	missing.clear();
	asked.clear();
	publish();
}

export function useInstalledFonts(): InstalledFonts {
	return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
