/**
 * The four HyperFrames templates that came with the app. Speech graphics replaced them, so the
 * Graphics tab no longer lists them. Their folders stay: a project that already has one still
 * renders it by its id (`locate`, `renderGraphic` and `previewGraphic` look at every template).
 * No Electron import here, so it can be tested.
 */
export const RETIRED_TEMPLATE_IDS: ReadonlySet<string> = new Set([
	"builtin:hook",
	"builtin:lower-third",
	"builtin:word-pill",
	"builtin:cta-follow",
]);

/** What the Graphics tab lists: your own templates, and any built-in that is not retired. */
export function visibleTemplates<T extends { id: string }>(list: readonly T[]): T[] {
	return list.filter((template) => !RETIRED_TEMPLATE_IDS.has(template.id));
}

/** The built-ins the Graphics tab shows: the Filmareto Hook, which the Hooks track draws with. */
export const SHOWN_BUILTIN_TEMPLATE_IDS: ReadonlySet<string> = new Set(["builtin:filmareto-hook"]);
