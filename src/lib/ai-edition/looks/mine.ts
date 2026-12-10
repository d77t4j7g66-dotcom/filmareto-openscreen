// The owner's own looks: how one is named, made and checked. Pure, and shared by the pane, the
// store in the main process (`electron/looks/looksStore.ts`), the browser shim and the agent tool,
// so all of them agree on what a name and an id of an own look are. Imports the look modules by file
// path, never the `./index` barrel.

import { BUILT_IN_LOOKS } from "./catalog";
import { LOOK_TEXT_LIMITS, type Look, readLook } from "./model";

/** The longest name of an own look, in code points. */
export const LOOK_NAME_MAX = LOOK_TEXT_LIMITS.name;
/** The most own looks the file holds. */
export const MY_LOOKS_MAX = 200;
/** The longest id of an own look, in UTF-16 units. A made id is 13 long (`mine_` and 8 hex). */
export const LOOK_ID_MAX = LOOK_TEXT_LIMITS.id;

/**
 * A name as it is kept: in NFC, every run of whitespace (a line break and a tab included) one
 * space, the other control characters and any lone surrogate out, trimmed, and cut to
 * `LOOK_NAME_MAX` code points (never through a surrogate pair: an emoji stays whole or goes whole).
 * Greek, emoji and `/` or `:` stay as they are: a name is text, no file is ever named after it.
 * `""` when nothing is left.
 */
export function cleanLookName(raw: string): string {
	const text = (typeof raw === "string" ? raw : "")
		.normalize("NFC")
		.replace(/\s+/gu, " ")
		.replace(/[\p{Cc}\p{Cs}]/gu, "")
		.replace(/ {2,}/g, " ")
		.trim();
	return Array.from(text).slice(0, LOOK_NAME_MAX).join("").trim();
}

/** `mine_` and eight random hex characters. */
function randomMineId(): string {
	const bytes = new Uint8Array(4);
	globalThis.crypto.getRandomValues(bytes);
	return `mine_${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

/** Whether two names are one name for an own look: the cleaned names, case-insensitive. */
export const sameLookName = (a: string, b: string): boolean =>
	cleanLookName(a).toLowerCase() === cleanLookName(b).toLowerCase();

/**
 * `name` as an own look may be called: itself, unless it is the name of a look that ships with the
 * app (case-insensitive), where two tiles of one name could not be told apart. Then the first of
 * `name 2`, `name 3`, ... that no look that ships and none of `existing` has.
 */
function nameForMyLook(name: string, existing: readonly Look[]): string {
	if (!BUILT_IN_LOOKS.some((look) => sameLookName(look.name, name))) return name;
	for (let n = 2; ; n++) {
		const numbered = cleanLookName(`${name} ${n}`);
		const taken = [...BUILT_IN_LOOKS, ...existing].some((look) =>
			sameLookName(look.name, numbered),
		);
		if (!taken) return numbered;
	}
}

/**
 * A copy of `source` as an own look: a deep copy that shares nothing with it, `source: "mine"`, the
 * cleaned `name`, and the id of the look in `existing` that has the same name (case-insensitive), so
 * saving under a name that is taken replaces that look; otherwise a new id (`mine_` and 8 hex
 * characters that no look in `existing` has). The one name an own look never takes is that of a look
 * that ships: a number is added to it (`Filmareto 2`), to a free one, never replacing another look.
 * Throws when the cleaned name is empty.
 */
export function myLookFrom(
	source: Look,
	name: string,
	existing: readonly Look[],
	newId: () => string = randomMineId,
): Look {
	const typed = cleanLookName(name);
	if (typed === "") throw new Error("A look needs a name.");
	const cleaned = nameForMyLook(typed, existing);
	const same = existing.find((look) => sameLookName(look.name, cleaned));
	let id = same?.id;
	for (let attempt = 0; id === undefined; attempt++) {
		const candidate = newId();
		if (!existing.some((look) => look.id === candidate)) id = candidate;
		else if (attempt >= 16) throw new Error("No free id for the look.");
	}
	const copy = JSON.parse(JSON.stringify(source)) as Look;
	return { ...copy, id, name: cleaned, source: "mine" };
}

/** Whether `value` can be the id of an own look: 1 to `LOOK_ID_MAX` characters, no control character. */
export function isLookId(value: unknown): value is string {
	return (
		typeof value === "string" &&
		value.length >= 1 &&
		value.length <= LOOK_ID_MAX &&
		!/\p{Cc}/u.test(value)
	);
}

export type MyLookCheck = { ok: true; look: Look } | { ok: false; reason: string };

const BUILT_IN_IDS: ReadonlySet<string> = new Set(BUILT_IN_LOOKS.map((look) => look.id));

/**
 * What an own look is, from whatever was given (a payload, a line of `looks.json`): the look read
 * through `readLook` (so every number is clamped and a newer or broken look is refused), with
 * `source: "mine"` and a cleaned name. Refused, with the reason, when it is not a look, when its id
 * is not an id or belongs to a look that ships with the app, or when its name is empty.
 */
export function checkMyLook(value: unknown): MyLookCheck {
	const look = readLook(value);
	if (!look) return { ok: false, reason: "That is not a look this version can read." };
	// The id and the name as they were given: `readLook` cuts both to their caps (so a look read
	// anywhere else is bounded), which would let an id over the limit pass as a shorter one, and
	// would cut a name before its whitespace is cleaned, losing letters the cleaning would keep.
	// `readLook` having accepted `value`, it is an object with a string `id` and `name`.
	const given = value as Pick<Look, "id" | "name">;
	if (!isLookId(given.id)) return { ok: false, reason: "The id of the look is not valid." };
	if (BUILT_IN_IDS.has(given.id)) {
		return { ok: false, reason: "That id belongs to a look that ships with the app." };
	}
	const name = cleanLookName(given.name);
	if (name === "") return { ok: false, reason: "A look needs a name." };
	return { ok: true, look: { ...look, name, source: "mine" } };
}
