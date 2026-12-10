// The i18n key of an emphasis kind, for the lists and menus that name it.

const KEYS: ReadonlyMap<string, string> = new Map([
	["wide", "wide"],
	["capitals", "capitals"],
	["serif-word", "serifWord"],
	["box", "box"],
	["key-word", "keyWord"],
	["counter", "counter"],
	["invert", "invert"],
]);

/** The key under `captions.emphasis.kinds` for a kind id; null for a kind this build does not know. */
export function emphasisKindKey(kind: string): string | null {
	return KEYS.get(kind) ?? null;
}
