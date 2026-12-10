// The caption line list: one row per line that plays, with its time and its words, and the
// edits that belong on a line: fix a word, cut or join a line, keep words together, hide them.
//
// A PURE VIEW of `captionRows`. It holds no document and saves nothing: every edit goes out as
// ONE `onEdit(next)`, where `next` maps the current document to the next one, so the owner saves
// it once and a single Ctrl+Z takes it back. The owner should also skip the save when
// `next(doc) === doc` (an edit that changes nothing returns the very same document).
//
// What the user can do on a row (unless it is read-only: the row itself says so, or its asset
// is being transcribed):
//   - click the time: seek there;
//   - click a word: it becomes a text field. Enter or blur saves, Esc cancels, and a field left
//     as it was saves nothing. An empty field hides the word (that is what `fixCaptionWords` does).
//     A word that ends a sentence keeps its mark when the new text has none (`keepEndMarks`, which
//     the script match uses too);
//   - click the narrow gap between two words: cut the line there, or join it where it was cut;
//     the gap after the last word joins the line to the next one;
//   - drag from one word to another, or Shift+click: select a range of the row, and a small menu
//     offers keeping the range on one line or hiding it;
//   - click a hidden word (struck through): a menu offers to show it again;
//   - emphasis, when the look has kinds (`emphasisKinds`): a star at the end of the words opens a menu
//     of the look's kinds for the whole line, the menu of a range offers them for its words, and a
//     right-click on a word opens the menu of the entry it is in (or of that word). A kind the words
//     cannot take is greyed, and says why (`title`, and text a screen reader reads).

import { Check, ChevronRight, ChevronUp, Star, X } from "lucide-react";
import {
	Fragment,
	type MouseEvent,
	memo,
	type ReactNode,
	useEffect,
	useId,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { toast } from "sonner";
import { useScopedT } from "@/contexts/I18nContext";
import { CaptionsUpError, setCaptionsUp } from "@/lib/ai-edition/captions/captionsUp";
import {
	type EmphasisChoice,
	type EmphasisFit,
	rangeEmphasisChoices,
	rowEmphasisChoices,
} from "@/lib/ai-edition/captions/emphasis/choices";
import { emphasisKindKey } from "@/lib/ai-edition/captions/emphasis/labels";
import {
	changeCaptionEmphasisKind,
	EmphasisError,
	keepCaptionEmphasis,
	removeCaptionEmphasis,
	setCaptionEmphasis,
} from "@/lib/ai-edition/captions/emphasis/ops";
import type { PickWord } from "@/lib/ai-edition/captions/emphasis/pick";
import { keepEndMarks } from "@/lib/ai-edition/captions/endMarks";
import {
	type GraphicChoice,
	graphicChoices,
	graphicIcon,
} from "@/lib/ai-edition/captions/graphics/choices";
import { graphicLabelKey } from "@/lib/ai-edition/captions/graphics/kinds";
import { type GraphicKind } from "@/lib/ai-edition/captions/graphics/model";
import {
	changeSpeechGraphicKind,
	GraphicError,
	removeSpeechGraphic,
	removeStepsRow,
	setSpeechGraphic,
} from "@/lib/ai-edition/captions/graphics/ops";
import type { CaptionRow, CaptionRowWord } from "@/lib/ai-edition/captions/rows";
import {
	cutCaptionLineAfter,
	fixCaptionWords,
	joinCaptionGap,
	keepCaptionWordsOnOneLine,
	setCaptionWordsHidden,
} from "@/lib/ai-edition/captions/wordEdits";
import type { EmphasisKind } from "@/lib/ai-edition/looks/model";
import type { AxcutDocument } from "@/lib/ai-edition/schema";
import styles from "./CaptionLinesList.module.css";

export interface CaptionLinesListProps {
	rows: CaptionRow[];
	/** The playhead on the ruler, in ms. */
	currentMs: number;
	/** Assets whose transcript is being rewritten: their rows show as plain text. */
	readOnlyAssets: ReadonlySet<string>;
	/** What the transcript says for a word (all of it, when a fix made it several words). */
	wordText: (assetId: string, wordId: string) => string | undefined;
	onSeek(sec: number): void;
	onEdit(next: (doc: AxcutDocument) => AxcutDocument): void;
	/**
	 * The emphasis kinds of the look, in its order. Empty (the default: no look, or a look with no
	 * kinds) means no emphasis UI at all: no star, and no kinds in the menus.
	 */
	emphasisKinds?: readonly EmphasisKind[];
	/** The look and the width a lockup may have, so a kind the words would not fit is greyed. */
	emphasisFit?: EmphasisFit;
	/**
	 * The project has a look, so speech graphics and "Captions up here" can be chosen: the menus gain
	 * them, and the words and rows that carry one are marked. Off (the default) leaves part 3 as it was.
	 */
	graphicsOn?: boolean;
}

const NO_KINDS: readonly EmphasisKind[] = [];

/** A row stays "the current one" this long after its end, as a cue stays up through a breath. */
const CURRENT_REACH_MS = 500;

/** The key the star button goes by among the row's focusable parts (no word has one like it). */
const STAR_KEY = "star";

/** A button that goes up this far (px) from where it went down is a click, not a drag. */
const DRAG_PX = 4;

/** The field is never narrower than this (px), whatever the word it replaces measured. */
const MIN_FIELD_PX = 24;

/** A word of a row as the list shows it: a shown word, or one he hid. */
interface Item {
	/** Unique in its row (the pieces of one transcript word share a `wordId`). */
	key: string;
	word: CaptionRowWord;
	hidden: boolean;
}

/**
 * The words of a row in time order, the hidden ones in among the shown ones. A hidden word goes
 * before the first shown word that starts after it, so on a tie the shown word comes first.
 */
function itemsOf(row: CaptionRow): Item[] {
	const seen = new Map<string, number>();
	const make = (word: CaptionRowWord, hidden: boolean): Item => {
		const n = seen.get(word.wordId) ?? 0;
		seen.set(word.wordId, n + 1);
		return { key: `${word.wordId}/${n}`, word, hidden };
	};
	const items: Item[] = [];
	let next = 0;
	for (const word of row.words) {
		while (next < row.hiddenWords.length && row.hiddenWords[next].startMs < word.startMs) {
			items.push(make(row.hiddenWords[next++], true));
		}
		items.push(make(word, false));
	}
	while (next < row.hiddenWords.length) items.push(make(row.hiddenWords[next++], true));
	return items;
}

const isEditable = (row: CaptionRow, readOnlyAssets: ReadonlySet<string>): boolean =>
	!row.readOnly && !readOnlyAssets.has(row.assetId);

/** The data attributes a shown word carries for its emphasis entry; none for a word without one. */
function emphasisAttrs(item: Item): Record<string, string> | undefined {
	const emphasis = item.hidden ? undefined : item.word.emphasis;
	if (!emphasis) return undefined;
	return {
		"data-emphasis": emphasis.kind,
		...(emphasis.first ? { "data-emphasis-first": "true" } : {}),
		...(emphasis.last ? { "data-emphasis-last": "true" } : {}),
		...(emphasis.suggested ? { "data-emphasis-suggested": "true" } : {}),
		...(emphasis.off ? { "data-emphasis-off": emphasis.off } : {}),
	};
}

/** The data attribute a shown word carries for its speech graphic (the first one that marks it). */
function graphicAttrs(item: Item, on: boolean): Record<string, string> | undefined {
	const graphic = on && !item.hidden ? item.word.graphic : undefined;
	return graphic ? { "data-graphic": graphic.kind } : undefined;
}

/** `m:ss`: minutes are not limited to two digits. */
export function formatTime(ms: number): string {
	const total = Math.max(0, Math.floor(ms / 1000));
	return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

/** The last row that has started, while the playhead is still within its reach. */
function currentRowOf(rows: readonly CaptionRow[], currentMs: number): number {
	let found = -1;
	rows.forEach((row, index) => {
		if (row.startMs <= currentMs && currentMs < row.endMs + CURRENT_REACH_MS) found = index;
	});
	return found;
}

/** How wide (px) the button of this word is on the page now, or 0 if it is not there. */
function widthOfWord(list: HTMLElement | null, rowId: string, key: string): number {
	const row = Array.from(list?.querySelectorAll<HTMLElement>("[data-row-id]") ?? []).find(
		(el) => el.dataset.rowId === rowId,
	);
	const word = Array.from(row?.querySelectorAll<HTMLElement>("[data-item-key]") ?? []).find(
		(el) => el.dataset.itemKey === key,
	);
	return word?.getBoundingClientRect().width ?? 0;
}

const sameText = (a: string, b: string): boolean =>
	a.split(/\s+/).filter(Boolean).join(" ") === b.split(/\s+/).filter(Boolean).join(" ");

// ─── state shared by the rows ───────────────────────────────────────────────

interface Editing {
	rowId: string;
	/** The `Item.key` of the word. */
	key: string;
	assetId: string;
	wordId: string;
	/** What the field opened with. */
	initial: string;
	/** How wide the word it replaces was (px; 0 when it could not be measured), and how long. */
	width: number;
	textLength: number;
}

interface Selection {
	rowId: string;
	/** Where the range started and where it ended, as `Item.key`s (either order). */
	from: string;
	to: string;
	/** Where the menu sits, in the row's word area. */
	left: number;
	top: number;
	/**
	 * What the menu is for: a range of words (the default), the whole line (the star), or one word
	 * (a right-click, with the entry it is in when it is in one).
	 */
	mode?: "range" | "star" | "context";
	entryId?: string;
}

interface Press {
	rowId: string;
	key: string;
	/** Where the button went down. */
	x: number;
	y: number;
	el: HTMLElement;
	/** What a click on that word does (Shift held or not), for a release that landed elsewhere. */
	run: (shiftKey: boolean) => void;
}

/** Whether a release is within a click's distance of where its press went down. */
const isClick = (press: Press, release: { clientX: number; clientY: number }): boolean =>
	Math.hypot(release.clientX - press.x, release.clientY - press.y) <= DRAG_PX;

interface Pointer {
	/**
	 * The word the mouse went down on. A press that went down on a word is a click on THAT word when
	 * it comes up within `DRAG_PX`, wherever the release landed: the press can blur an open field,
	 * and the words beside it then move under a pointer that has not.
	 */
	press: Press | null;
	/** The word last clicked: Shift+click selects from it. */
	anchor: { rowId: string; key: string } | null;
}

/** The items of the range, or null when either end is no longer in the row. */
function rangeOf(items: readonly Item[], from: string, to: string): Item[] | null {
	const a = items.findIndex((item) => item.key === from);
	const b = items.findIndex((item) => item.key === to);
	if (a < 0 || b < 0) return null;
	return items.slice(Math.min(a, b), Math.max(a, b) + 1);
}

// ─── a word being fixed ─────────────────────────────────────────────────────

function WordEditor(props: {
	initial: string;
	/** The width of the word the field replaces (px, 0 if unknown) and the length of its text. */
	width: number;
	textLength: number;
	label: string;
	onCommit: (typed: string) => void;
	onCancel: () => void;
}) {
	const { initial, width, textLength, label, onCommit, onCancel } = props;
	const [value, setValue] = useState(initial);
	const input = useRef<HTMLInputElement>(null);
	// One way out per field: Enter or Esc, then the blur that may follow as the field leaves the
	// page, must not say it twice. A field taken away by the list (its row went read-only, its
	// word is gone) is settled without saving, whatever blur a browser fires as it goes.
	const settled = useRef(false);
	useLayoutEffect(() => {
		settled.current = false;
		return () => {
			settled.current = true;
		};
	}, []);
	useEffect(() => {
		input.current?.focus();
		input.current?.select();
	}, []);
	const finish = (save: boolean) => {
		if (settled.current) return;
		settled.current = true;
		if (save) onCommit(value);
		else onCancel();
	};
	// As wide as the word it replaced, so that the words beside it do not move when the field opens or
	// closes; it grows only when the text typed outgrows that word.
	const fixed = width > 0 ? Math.max(Math.round(width), MIN_FIELD_PX) : 0;
	const style =
		fixed > 0
			? {
					minWidth: `${fixed}px`,
					width: value.length > textLength ? `${value.length + 2}ch` : `${fixed}px`,
				}
			: { width: `${Math.max(value.length, 2) + 1}ch` };
	return (
		<input
			ref={input}
			className={styles.editor}
			data-word-editor=""
			type="text"
			value={value}
			aria-label={label}
			spellCheck={false}
			autoComplete="off"
			style={style}
			onChange={(event) => setValue(event.target.value)}
			onBlur={() => finish(true)}
			onKeyDown={(event) => {
				// Nothing typed here is the page's: not an Enter, not an Esc.
				if (event.key === "Enter") {
					event.stopPropagation();
					// The Enter that confirms an IME composition is the composition's, not the field's.
					if (event.nativeEvent.isComposing) return;
					event.preventDefault();
					finish(true);
				} else if (event.key === "Escape") {
					event.preventDefault();
					event.stopPropagation();
					finish(false);
				}
			}}
		/>
	);
}

// ─── the menu over a selection ──────────────────────────────────────────────

interface MenuEntry {
	label: string;
	onSelect: () => void;
	/** Why the entry cannot be chosen. It stays on the keyboard's path, so the reason can be read. */
	disabled?: string;
	/** A title over a group of entries: not an item, never focused, not chosen. */
	heading?: true;
}

function SelectionMenu(props: {
	entries: MenuEntry[];
	left: number;
	top: number;
	onClose: () => void;
}) {
	const { entries, left, top, onClose } = props;
	const menu = useRef<HTMLDivElement>(null);
	const reasonId = useId();
	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (event.key !== "Escape") return;
			event.stopPropagation();
			onClose();
		};
		// `mousedown`, not `click`: the click that opened the menu is still travelling up the page
		// when this effect runs, and would close it again at once.
		const onDown = (event: globalThis.MouseEvent) => {
			if (menu.current && event.target instanceof Node && menu.current.contains(event.target)) {
				return;
			}
			onClose();
		};
		document.addEventListener("keydown", onKey);
		document.addEventListener("mousedown", onDown);
		return () => {
			document.removeEventListener("keydown", onKey);
			document.removeEventListener("mousedown", onDown);
		};
	}, [onClose]);
	useEffect(() => {
		menu.current?.querySelector<HTMLElement>("[role='menuitem']")?.focus();
	}, []);
	// Held inside the row's word area: near the right edge the menu would be cut off by the list.
	useLayoutEffect(() => {
		const el = menu.current;
		const area = el?.offsetParent;
		if (!el || !(area instanceof HTMLElement)) return;
		el.style.left = `${Math.max(0, Math.min(left, area.clientWidth - el.offsetWidth))}px`;
	}, [left]);
	const move = (step: number) => {
		const items = Array.from(
			menu.current?.querySelectorAll<HTMLElement>("[role='menuitem']") ?? [],
		);
		const at = items.indexOf(document.activeElement as HTMLElement);
		items[(at + step + items.length) % items.length]?.focus();
	};
	return (
		<div
			ref={menu}
			role="menu"
			className={styles.menu}
			style={{ left, top }}
			onKeyDown={(event) => {
				if (event.key === "ArrowDown") {
					event.preventDefault();
					move(1);
				} else if (event.key === "ArrowUp") {
					event.preventDefault();
					move(-1);
				}
			}}
		>
			{entries.map((entry, index) => (
				<Fragment key={entry.label}>
					{entry.heading ? (
						// A named divider: it titles the entries after it, and is not an item.
						<div role="separator" aria-label={entry.label} className={styles.menuHeading}>
							{entry.label}
						</div>
					) : (
						<button
							type="button"
							role="menuitem"
							className={styles.menuItem}
							aria-disabled={entry.disabled ? "true" : undefined}
							aria-describedby={entry.disabled ? `${reasonId}-${index}` : undefined}
							title={entry.disabled}
							onClick={entry.disabled ? undefined : entry.onSelect}
						>
							{entry.label}
						</button>
					)}
					{/* Outside the button, so the reason is its description and not part of its name. */}
					{entry.disabled ? (
						<span id={`${reasonId}-${index}`} className={styles.srOnly}>
							{entry.disabled}
						</span>
					) : null}
				</Fragment>
			))}
		</div>
	);
}

// ─── one row ────────────────────────────────────────────────────────────────

interface RowHandlers {
	onSeek: (ms: number) => void;
	onBeginEdit: (row: CaptionRow, item: Item) => void;
	onCommitEdit: (editing: Editing, typed: string) => void;
	onCancelEdit: () => void;
	onSelect: (selection: Selection) => void;
	onCloseMenu: () => void;
	onGap: (row: CaptionRow, wordId: string, join: boolean) => void;
	onEmphasis: (row: CaptionRow, entryId: string, action: "keep" | "remove") => void;
	/** An emphasis edit from a menu: closes it, and keeps the document as it was if it is refused. */
	onEmphasisEdit: (
		row: CaptionRow,
		edit: (doc: AxcutDocument, assetId: string) => AxcutDocument,
	) => void;
	/**
	 * A graphic or "captions up here" edit from a menu: closes it, and keeps the document as it was
	 * when the op refuses (the toast says why).
	 */
	onGraphicEdit: (
		row: CaptionRow,
		edit: (doc: AxcutDocument, assetId: string) => AxcutDocument,
	) => void;
	/** How many rows the Steps list `entryId` holds (its anchor words, over every row of the asset). */
	stepsRows: (assetId: string, entryId: string) => number;
	/** How many shown words the graphic `entryId` marks, over every row of the asset. */
	graphicWordCount: (assetId: string, entryId: string) => number;
	/** The words of a row as the picker takes them (the transcript's own text). */
	rowWords: (row: CaptionRow, wordIds?: readonly string[]) => PickWord[];
	/** The words of a WHOLE entry, across the rows it spans (what `changeCaptionEmphasisKind` checks). */
	entryWords: (assetId: string, entryId: string) => PickWord[];
	fit: () => EmphasisFit | undefined;
	onMenuAction: (
		row: CaptionRow,
		action: "keep" | "hide" | "show",
		wordIds: readonly string[],
	) => void;
	pointer: Pointer;
}

interface RowViewProps {
	row: CaptionRow;
	isCurrent: boolean;
	editable: boolean;
	/** The asset is being transcribed: say so next to the time. */
	transcribing: boolean;
	/** A later row of this asset exists, so the end of this one can be joined to it. */
	joinsNext: boolean;
	editing: Editing | null;
	selection: Selection | null;
	kinds: readonly EmphasisKind[];
	graphicsOn: boolean;
	handlers: RowHandlers;
}

const RowView = memo(function RowView(props: RowViewProps) {
	const {
		row,
		isCurrent,
		editable,
		transcribing,
		joinsNext,
		editing,
		selection,
		kinds,
		graphicsOn,
		handlers,
	} = props;
	const t = useScopedT("settings");
	const items = useMemo(() => itemsOf(row), [row]);
	const wordEls = useRef(new Map<string, HTMLElement>());

	const range = selection ? rangeOf(items, selection.from, selection.to) : null;
	const selectedKeys = useMemo(
		() => new Set(selection?.mode && selection.mode !== "range" ? [] : range?.map((i) => i.key)),
		[range, selection],
	);

	// When the field or the menu closes and the page has no focus left, give it back to the word
	// (or to the star, when the star opened it).
	const active = editing?.key ?? (selection?.mode === "star" ? STAR_KEY : selection?.to) ?? null;
	const lastActive = useRef<string | null>(null);
	useEffect(() => {
		if (active === null && lastActive.current !== null) {
			const el = wordEls.current.get(lastActive.current);
			const focused = document.activeElement;
			if (el && (focused === null || focused === document.body)) el.focus();
		}
		lastActive.current = active;
	}, [active]);

	const open = (
		from: string,
		to: string,
		near: HTMLElement,
		more: Pick<Selection, "mode" | "entryId"> = {},
	) =>
		handlers.onSelect({
			rowId: row.id,
			from,
			to,
			left: near.offsetLeft,
			top: near.offsetTop + near.offsetHeight + 4,
			...more,
		});

	/** The shown words of the row, once each, as the picker takes them. */
	const shownItems = items.filter((item) => !item.hidden);
	const openStar = (el: HTMLElement) => {
		if (selection?.mode === "star") {
			handlers.onCloseMenu();
			return;
		}
		if (shownItems.length === 0) return;
		open(shownItems[0].key, shownItems[shownItems.length - 1].key, el, { mode: "star" });
	};

	/** What a click on a word does: the range from the anchor with Shift, else fix it (or show it). */
	const activate = (item: Item, el: HTMLElement, shiftKey: boolean) => {
		const pointer = handlers.pointer;
		const anchor = pointer.anchor;
		pointer.press = null;
		if (
			shiftKey &&
			anchor?.rowId === row.id &&
			anchor.key !== item.key &&
			items.some((other) => other.key === anchor.key)
		) {
			open(anchor.key, item.key, el);
			return;
		}
		pointer.anchor = { rowId: row.id, key: item.key };
		if (item.hidden) open(item.key, item.key, el);
		else handlers.onBeginEdit(row, item);
	};

	const pressWord = (item: Item, event: MouseEvent<HTMLElement>) => {
		// Only the primary button presses a word: the others open the browser's menu or scroll.
		if (event.button !== 0) return;
		const el = event.currentTarget;
		handlers.pointer.press = {
			rowId: row.id,
			key: item.key,
			x: event.clientX,
			y: event.clientY,
			el,
			run: (shiftKey) => activate(item, el, shiftKey),
		};
	};

	const releaseWord = (item: Item, event: MouseEvent<HTMLElement>) => {
		if (event.button !== 0) return;
		const pointer = handlers.pointer;
		const press = pointer.press;
		if (!press) return;
		// Up on the word it went down on: the click that follows does the rest.
		if (press.rowId === row.id && press.key === item.key) return;
		pointer.press = null;
		// Up within a click's distance on ANOTHER word: the words moved under the pointer (the press
		// closed a field, which was wider than the word) and no click will come, as the browser sends
		// it to the common ancestor. It is a click on the word that was pressed.
		if (isClick(press, event)) {
			press.run(event.shiftKey);
			return;
		}
		if (press.rowId !== row.id) return;
		pointer.anchor = { rowId: press.rowId, key: press.key };
		open(press.key, item.key, event.currentTarget);
	};

	const kindLabel = (kind: string): string => {
		const key = emphasisKindKey(kind);
		return key ? t(`captions.emphasis.kinds.${key}`) : kind;
	};
	const reasonText = (disabled: NonNullable<EmphasisChoice["disabled"]>): string => {
		if (disabled.reason === "number") return t("captions.emphasis.needsNumber");
		if (disabled.reason === "fit") return t("captions.emphasis.tooLong");
		return disabled.min === 1 && disabled.max === 1
			? t("captions.emphasis.needsWordsOne")
			: t("captions.emphasis.needsWordsRange", { min: disabled.min, max: disabled.max });
	};
	/** One entry per choice; a choice that is not available says why, and does nothing. */
	const choiceEntries = (
		choices: readonly EmphasisChoice[],
		apply: (kind: EmphasisKind | "auto", range: { fromWordId: string; toWordId: string }) => void,
	): MenuEntry[] =>
		choices.map((choice) => ({
			label: choice.kind === "auto" ? t("captions.emphasis.auto") : kindLabel(choice.kind),
			disabled: choice.disabled ? reasonText(choice.disabled) : undefined,
			onSelect: () => {
				if (choice.range) apply(choice.kind, choice.range);
			},
		}));
	const setEntry =
		(kind: EmphasisKind | "auto", range: { fromWordId: string; toWordId: string }) => () =>
			handlers.onEmphasisEdit(row, (doc, assetId) =>
				setCaptionEmphasis(doc, { assetId, ...range }, kind),
			);
	const removeEntries = (entryIds: readonly string[]): MenuEntry => ({
		label: t("captions.emphasis.remove"),
		onSelect: () =>
			handlers.onEmphasisEdit(row, (doc, assetId) =>
				entryIds.reduce((next, entryId) => removeCaptionEmphasis(next, assetId, entryId), doc),
			),
	});
	const keepEntries = (entryIds: readonly string[]): MenuEntry => ({
		label: t("captions.emphasis.keep"),
		onSelect: () =>
			handlers.onEmphasisEdit(row, (doc, assetId) => keepCaptionEmphasis(doc, assetId, entryIds)),
	});

	const graphicKindLabel = (kind: string): string => {
		const key = graphicLabelKey(kind);
		return key ? t(`captions.graphics.kinds.${key}`) : kind;
	};
	const graphicReason = (disabled: NonNullable<GraphicChoice["disabled"]>): string =>
		disabled.reason === "rows"
			? t("captions.graphics.tooManyRows", { max: disabled.max })
			: t("captions.graphics.needsWordsRange", { min: disabled.min, max: disabled.max });
	/** The heading, the five kinds and "Captions up here" of a range of shown words. */
	const graphicRangeEntries = (shown: readonly Item[]): MenuEntry[] => {
		const first = shown[0]?.word.wordId;
		const last = shown[shown.length - 1]?.word.wordId;
		if (first === undefined || last === undefined) return [];
		const steps = new Set(
			row.graphics?.filter((g) => g.kind === "steps").map((g) => g.entryId) ?? [],
		);
		// A list this selection would join is full when one that touches the row holds the most rows.
		const full = Math.max(0, ...[...steps].map((id) => handlers.stepsRows(row.assetId, id)));
		const choices = graphicChoices(
			shown.map((item) => ({ text: item.word.text })),
			full,
		);
		// Whole rows: a line moves by its first shown word, so the flag goes on all of its words.
		const rowFirst = row.words[0]?.wordId;
		const rowLast = row.words[row.words.length - 1]?.wordId;
		return [
			{ label: t("captions.graphics.menu"), onSelect: () => undefined, heading: true },
			...choices.map(
				(choice): MenuEntry => ({
					label: graphicKindLabel(choice.kind),
					disabled: choice.disabled ? graphicReason(choice.disabled) : undefined,
					onSelect: () =>
						handlers.onGraphicEdit(row, (doc, assetId) =>
							setSpeechGraphic(doc, { assetId, fromWordId: first, toWordId: last }, choice.kind),
						),
				}),
			),
			...(rowFirst !== undefined && rowLast !== undefined
				? [
						{
							label: row.up ? t("captions.up.clear") : t("captions.up.set"),
							onSelect: () =>
								handlers.onGraphicEdit(row, (doc, assetId) =>
									setCaptionsUp(doc, assetId, rowFirst, rowLast, !row.up),
								),
						},
					]
				: []),
		];
	};
	/** The menu of a word that carries a graphic: other kinds, remove it (or a Steps row, or the list). */
	const graphicContextEntries = (graphic: { entryId: string; kind: string }, wordId: string) => {
		const { entryId, kind } = graphic;
		const removeGraphic: MenuEntry = {
			label: t("captions.graphics.remove"),
			onSelect: () =>
				handlers.onGraphicEdit(row, (doc, assetId) => removeSpeechGraphic(doc, assetId, entryId)),
		};
		if (kind === "steps") {
			return [
				{
					label: t("captions.graphics.removeRow"),
					onSelect: () =>
						handlers.onGraphicEdit(row, (doc, assetId) =>
							removeStepsRow(doc, assetId, entryId, wordId),
						),
				},
				removeGraphic,
			];
		}
		const count = handlers.graphicWordCount(row.assetId, entryId);
		const others = graphicChoices(
			Array.from({ length: count }, () => ({ text: "." })),
			0,
		).filter((choice) => choice.kind !== kind && choice.kind !== "steps");
		return [
			...others.map(
				(choice): MenuEntry => ({
					label: graphicKindLabel(choice.kind),
					disabled: choice.disabled ? graphicReason(choice.disabled) : undefined,
					onSelect: () =>
						handlers.onGraphicEdit(row, (doc, assetId) =>
							changeSpeechGraphicKind(
								doc,
								assetId,
								entryId,
								choice.kind as Exclude<GraphicKind, "steps">,
							),
						),
				}),
			),
			removeGraphic,
		];
	};

	const menuEntries = (): MenuEntry[] => {
		if (!range) return [];
		const fit = handlers.fit();
		if (selection?.mode === "star") {
			const touched = row.emphasis?.map((entry) => entry.entryId) ?? [];
			return [
				...choiceEntries(rowEmphasisChoices(handlers.rowWords(row), kinds, fit), (kind, at) =>
					setEntry(kind, at)(),
				),
				...(touched.length > 0 ? [removeEntries(touched)] : []),
			];
		}
		if (selection?.mode === "context") {
			const graphic = graphicsOn ? range[0].word.graphic : undefined;
			if (graphic) return graphicContextEntries(graphic, range[0].word.wordId);
			const entryId = selection.entryId;
			if (entryId === undefined) {
				const word = range[0].word;
				return choiceEntries(
					rangeEmphasisChoices(handlers.rowWords(row, [word.wordId]), kinds, fit),
					(kind, at) => setEntry(kind, at)(),
				);
			}
			// The kind of the WHOLE entry changes, and `changeCaptionEmphasisKind` checks the whole
			// entry: so the availability is computed on all of its words, whichever row they are in.
			const choices = rangeEmphasisChoices(handlers.entryWords(row.assetId, entryId), kinds, fit);
			const suggested = range[0].word.emphasis?.suggested === true;
			return [
				...choiceEntries(
					choices.filter((choice) => choice.kind !== "auto"),
					(kind) =>
						handlers.onEmphasisEdit(row, (doc, assetId) =>
							changeCaptionEmphasisKind(doc, assetId, entryId, kind as EmphasisKind),
						),
				),
				...(suggested ? [keepEntries([entryId])] : []),
				removeEntries([entryId]),
			];
		}
		const wordIds = [...new Set(range.map((item) => item.word.wordId))];
		const act = (action: "keep" | "hide" | "show") => () =>
			handlers.onMenuAction(row, action, wordIds);
		if (range.every((item) => item.hidden)) {
			return [{ label: t("captions.lines.show"), onSelect: act("show") }];
		}
		const shown = range.filter((item) => !item.hidden);
		const touching = new Map<string, boolean>();
		for (const item of shown) {
			const emphasis = item.word.emphasis;
			if (emphasis) touching.set(emphasis.entryId, emphasis.suggested);
		}
		const suggestedIds = [...touching].filter(([, suggested]) => suggested).map(([id]) => id);
		return [
			...(graphicsOn ? graphicRangeEntries(shown) : []),
			...(kinds.length > 0
				? choiceEntries(
						rangeEmphasisChoices(
							handlers.rowWords(row, [...new Set(shown.map((item) => item.word.wordId))]),
							kinds,
							fit,
						),
						(kind, at) => setEntry(kind, at)(),
					)
				: []),
			...(touching.size > 0 ? [removeEntries([...touching.keys()])] : []),
			...(suggestedIds.length > 0 ? [keepEntries(suggestedIds)] : []),
			{ label: t("captions.lines.keepOnOneLine"), onSelect: act("keep") },
			{ label: t("captions.lines.hide"), onSelect: act("hide") },
		];
	};

	/** A right-click on a word: the menu of its emphasis entry, or of the word alone. */
	const contextWord = (item: Item, event: MouseEvent<HTMLElement>) => {
		if (item.hidden) return;
		// A look with no emphasis kinds (Plain) still gets graphics: a word that carries one has a menu.
		if (kinds.length === 0 && !(graphicsOn && item.word.graphic)) return;
		event.preventDefault();
		open(item.key, item.key, event.currentTarget, {
			mode: "context",
			entryId: item.word.emphasis?.entryId,
		});
	};

	const cells: ReactNode[] = [];
	items.forEach((item, index) => {
		const { word } = item;
		if (!editable) {
			cells.push(
				<span
					key={item.key}
					className={styles.plain}
					data-word-id={word.wordId}
					data-hidden={item.hidden ? "true" : undefined}
					{...emphasisAttrs(item)}
					{...graphicAttrs(item, graphicsOn)}
				>
					{word.text}
				</span>,
			);
		} else if (editing?.key === item.key) {
			cells.push(
				<WordEditor
					key={item.key}
					initial={editing.initial}
					width={editing.width}
					textLength={editing.textLength}
					label={t("captions.lines.editWord")}
					onCommit={(typed) => handlers.onCommitEdit(editing, typed)}
					onCancel={handlers.onCancelEdit}
				/>,
			);
		} else {
			cells.push(
				<button
					key={item.key}
					type="button"
					className={styles.word}
					data-word-id={word.wordId}
					data-hidden={item.hidden ? "true" : undefined}
					data-doubt={!item.hidden && word.doubt ? "true" : undefined}
					data-selected={selectedKeys.has(item.key) ? "true" : undefined}
					{...emphasisAttrs(item)}
					{...graphicAttrs(item, graphicsOn)}
					ref={(el) => {
						if (el) wordEls.current.set(item.key, el);
						else wordEls.current.delete(item.key);
					}}
					data-item-key={item.key}
					onMouseDown={(event) => pressWord(item, event)}
					onMouseUp={(event) => releaseWord(item, event)}
					onClick={(event) => activate(item, event.currentTarget, event.shiftKey)}
					onContextMenu={(event) => contextWord(item, event)}
				>
					{word.text}
				</button>,
			);
		}
		// The gap after a shown word: inside the row, or at its end where the next line of the asset
		// takes over. Two pieces of one transcript word have none between them.
		let gap: ReactNode = null;
		if (editable && !item.hidden) {
			const nextShown = items.slice(index + 1).find((other) => !other.hidden);
			const last = nextShown === undefined;
			const join = word.endsLineByHisCut || (last && joinsNext);
			if (nextShown?.word.wordId !== word.wordId && (!last || join)) {
				gap = (
					<button
						key={`gap:${item.key}`}
						type="button"
						className={styles.gap}
						data-join={join ? "true" : undefined}
						data-end={last ? "true" : undefined}
						aria-label={join ? t("captions.lines.joinHere") : t("captions.lines.cutHere")}
						onClick={() => handlers.onGap(row, word.wordId, join)}
					/>
				);
			}
		}
		// Words with no gap between them still need the space a gap makes.
		if (gap) cells.push(gap);
		else if (index < items.length - 1) cells.push(" ");
	});

	return (
		<li className={styles.row} data-row-id={row.id} aria-current={isCurrent ? "true" : undefined}>
			<button type="button" className={styles.time} onClick={() => handlers.onSeek(row.startMs)}>
				{formatTime(row.startMs)}
			</button>
			<div className={styles.content}>
				{transcribing ? <span className={styles.note}>{t("captions.lines.readOnly")}</span> : null}
				<div className={styles.words}>
					{cells}
					{graphicsOn && (row.graphics?.length || row.up) ? (
						<span className={styles.marks}>
							{row.graphics?.map((graphic) => {
								const Icon = graphicIcon(graphic.kind);
								return Icon ? <Icon key={graphic.entryId} size={12} aria-hidden="true" /> : null;
							})}
							{row.up ? <ChevronUp size={12} role="img" aria-label={t("captions.up.row")} /> : null}
						</span>
					) : null}
					{editable && kinds.length > 0 && shownItems.length > 0 ? (
						<button
							type="button"
							className={styles.star}
							aria-label={t("captions.emphasis.row")}
							aria-haspopup="menu"
							aria-expanded={selection?.mode === "star"}
							data-active={selection?.mode === "star" || row.emphasis?.length ? "true" : undefined}
							ref={(el) => {
								if (el) wordEls.current.set(STAR_KEY, el);
								else wordEls.current.delete(STAR_KEY);
							}}
							// The menu closes on any press outside it: this press is the one that toggles it.
							onMouseDown={(event) => event.stopPropagation()}
							onClick={(event) => openStar(event.currentTarget)}
						>
							<Star size={12} aria-hidden="true" />
						</button>
					) : null}
					{editable && selection && range ? (
						<SelectionMenu
							entries={menuEntries()}
							left={selection.left}
							top={selection.top}
							onClose={handlers.onCloseMenu}
						/>
					) : null}
				</div>
				{row.emphasis?.length ? (
					<div className={styles.tags}>
						{row.emphasis.map((entry) => {
							const key = emphasisKindKey(entry.kind);
							const label = key ? t(`captions.emphasis.kinds.${key}`) : entry.kind;
							const title =
								entry.off === "look"
									? t("captions.emphasis.offLook")
									: entry.off === "covered"
										? t("captions.emphasis.offCovered")
										: undefined;
							return (
								<span
									key={entry.entryId}
									className={styles.tag}
									data-suggested={entry.suggested ? "true" : undefined}
									data-off={entry.off || undefined}
									title={title}
								>
									{label}
									{entry.suggested && editable ? (
										<>
											<button
												type="button"
												className={styles.tagButton}
												aria-label={t("captions.emphasis.keepKind", { kind: label })}
												onClick={() => handlers.onEmphasis(row, entry.entryId, "keep")}
											>
												<Check size={12} aria-hidden="true" />
											</button>
											<button
												type="button"
												className={styles.tagButton}
												aria-label={t("captions.emphasis.removeKind", { kind: label })}
												onClick={() => handlers.onEmphasis(row, entry.entryId, "remove")}
											>
												<X size={12} aria-hidden="true" />
											</button>
										</>
									) : null}
								</span>
							);
						})}
					</div>
				) : null}
			</div>
		</li>
	);
});

// ─── the list ───────────────────────────────────────────────────────────────

export function CaptionLinesList(props: CaptionLinesListProps) {
	const { rows, currentMs, readOnlyAssets, emphasisKinds = NO_KINDS, graphicsOn = false } = props;
	const t = useScopedT("settings");
	const [editing, setEditing] = useState<Editing | null>(null);
	const [selection, setSelection] = useState<Selection | null>(null);
	const pointer = useRef<Pointer>({ press: null, anchor: null });
	/** The doubt the button last went to. */
	const visited = useRef<{ rowId: string; key: string } | null>(null);

	// The callbacks below must keep one identity, so that a tick of the playhead re-renders only the
	// rows whose own props changed. They read the latest props from here.
	const latest = useRef(props);
	latest.current = props;
	const latestT = useRef(t);
	latestT.current = t;

	/** The list, to measure the word a field is about to replace. */
	const listEl = useRef<HTMLUListElement>(null);

	// A press that comes up anywhere but on a word. The word's own `mouseup` has run by the time this
	// one does, so a press still here was not used: up far from where it went down it is no click and
	// no drag (the mouse left the list, or went up on a field), and within a click's distance it is a
	// click on the word that was pressed, whatever the words moved under the pointer put there (a gap
	// button, the row). Up on the very word, its own click follows.
	useEffect(() => {
		const release = (event: globalThis.MouseEvent) => {
			// Another button going up does not end the press of the primary one.
			if (event.button !== 0) return;
			const press = pointer.current.press;
			pointer.current.press = null;
			if (!press || (event.target instanceof Node && press.el.contains(event.target))) return;
			if (isClick(press, event)) press.run(event.shiftKey);
		};
		document.addEventListener("mouseup", release);
		return () => document.removeEventListener("mouseup", release);
	}, []);

	// State is checked against the rows on EVERY render: the document changes under the list (an
	// undo, a transcription, a fix that was just saved), and a field or a menu must not outlive the
	// word or the row it was opened on, nor save into whatever is there now.
	const editingRow = editing ? rows.find((row) => row.id === editing.rowId) : undefined;
	const liveEditing =
		editing &&
		editingRow &&
		isEditable(editingRow, readOnlyAssets) &&
		itemsOf(editingRow).some((item) => item.key === editing.key && !item.hidden)
			? editing
			: null;
	const selectionRow = selection ? rows.find((row) => row.id === selection.rowId) : undefined;
	const liveSelection =
		selection &&
		selectionRow &&
		isEditable(selectionRow, readOnlyAssets) &&
		rangeOf(itemsOf(selectionRow), selection.from, selection.to)
			? selection
			: null;
	useEffect(() => {
		if (editing && !liveEditing) setEditing(null);
		if (selection && !liveSelection) setSelection(null);
	}, [editing, liveEditing, selection, liveSelection]);

	const handlers = useMemo<RowHandlers>(
		() => ({
			onSeek: (ms) => latest.current.onSeek(ms / 1000),
			onBeginEdit: (row, item) => {
				const { assetId } = row;
				const { wordId, text } = item.word;
				// A word the transcript says as several is fixed as a whole, whichever piece was hit.
				const whole = latest.current.wordText(assetId, wordId);
				const pieces = row.words.filter((word) => word.wordId === wordId);
				const several = pieces.length > 1 || (whole?.split(/\s+/).filter(Boolean).length ?? 0) > 1;
				const initial = several ? (whole ?? pieces.map((piece) => piece.text).join(" ")) : text;
				setSelection(null);
				setEditing({
					rowId: row.id,
					key: item.key,
					assetId,
					wordId,
					initial,
					width: widthOfWord(listEl.current, row.id, item.key),
					textLength: text.length,
				});
			},
			onCommitEdit: (target, typed) => {
				setEditing(null);
				const text = keepEndMarks(typed, target.initial);
				if (sameText(text, target.initial)) return;
				latest.current.onEdit((doc) => fixCaptionWords(doc, target.assetId, [target.wordId], text));
			},
			onCancelEdit: () => setEditing(null),
			onSelect: (next) => {
				setEditing(null);
				setSelection(next);
			},
			onCloseMenu: () => setSelection(null),
			onGap: (row, wordId, join) => {
				const { assetId } = row;
				latest.current.onEdit((doc) =>
					join ? joinCaptionGap(doc, assetId, wordId) : cutCaptionLineAfter(doc, assetId, wordId),
				);
			},
			onEmphasis: (row, entryId, action) => {
				const { assetId } = row;
				latest.current.onEdit((doc) =>
					action === "keep"
						? keepCaptionEmphasis(doc, assetId, [entryId])
						: removeCaptionEmphasis(doc, assetId, entryId),
				);
			},
			onEmphasisEdit: (row, edit) => {
				const { assetId } = row;
				setSelection(null);
				latest.current.onEdit((doc) => {
					try {
						return edit(doc, assetId);
					} catch (error) {
						// The menu greys what cannot be chosen: a refusal here means the document moved.
						if (error instanceof EmphasisError) {
							toast.error(latestT.current("captions.emphasis.notChanged"), {
								description: error.message,
							});
							return doc;
						}
						throw error;
					}
				});
			},
			onGraphicEdit: (row, edit) => {
				const { assetId } = row;
				setSelection(null);
				latest.current.onEdit((doc) => {
					try {
						return edit(doc, assetId);
					} catch (error) {
						// The menu greys what cannot be chosen: a refusal here means the document moved.
						if (error instanceof GraphicError || error instanceof CaptionsUpError) {
							toast.error(latestT.current("captions.graphics.notChanged"), {
								description: error.message,
							});
							return doc;
						}
						throw error;
					}
				});
			},
			stepsRows: (assetId, entryId) =>
				latest.current.rows
					.filter((row) => row.assetId === assetId)
					.reduce(
						(sum, row) =>
							sum +
							new Set(
								row.words
									.filter((w) => w.graphic?.entryId === entryId && w.graphic.kind === "steps")
									.map((w) => w.wordId),
							).size,
						0,
					),
			graphicWordCount: (assetId, entryId) => {
				const seen = new Set<string>();
				for (const row of latest.current.rows) {
					if (row.assetId !== assetId) continue;
					for (const w of row.words) if (w.graphic?.entryId === entryId) seen.add(w.wordId);
				}
				return seen.size;
			},
			rowWords: (row, wordIds) => {
				const only = wordIds ? new Set(wordIds) : null;
				const seen = new Set<string>();
				const words: PickWord[] = [];
				for (const word of row.words) {
					if (seen.has(word.wordId) || (only && !only.has(word.wordId))) continue;
					seen.add(word.wordId);
					words.push({
						wordId: word.wordId,
						text: latest.current.wordText(row.assetId, word.wordId) ?? word.text,
					});
				}
				return words;
			},
			entryWords: (assetId, entryId) => {
				const ofAsset = latest.current.rows.filter((row) => row.assetId === assetId);
				const shown = ofAsset.flatMap((row) =>
					row.words.filter((word) => word.emphasis?.entryId === entryId),
				);
				if (shown.length === 0) return [];
				const from = Math.min(...shown.map((word) => word.startMs));
				const to = Math.max(...shown.map((word) => word.startMs));
				// The words he hid inside the entry are still words of it for the transcript.
				const hidden = ofAsset.flatMap((row) =>
					row.hiddenWords.filter((word) => word.startMs >= from && word.startMs <= to),
				);
				const seen = new Set<string>();
				const words: PickWord[] = [];
				for (const word of [...shown, ...hidden].sort((a, b) => a.startMs - b.startMs)) {
					if (seen.has(word.wordId)) continue;
					seen.add(word.wordId);
					words.push({
						wordId: word.wordId,
						text: latest.current.wordText(assetId, word.wordId) ?? word.text,
					});
				}
				return words;
			},
			fit: () => latest.current.emphasisFit,
			onMenuAction: (row, action, wordIds) => {
				const { assetId } = row;
				setSelection(null);
				latest.current.onEdit((doc) =>
					action === "keep"
						? keepCaptionWordsOnOneLine(doc, assetId, wordIds)
						: setCaptionWordsHidden(doc, assetId, wordIds, action === "hide"),
				);
			},
			pointer: pointer.current,
		}),
		[],
	);

	// The doubts a user can act on: in rows that are not read-only, on words that show.
	const doubts = useMemo(() => {
		const found: Array<{ rowIndex: number; itemIndex: number; rowId: string; key: string }> = [];
		rows.forEach((row, rowIndex) => {
			if (!isEditable(row, readOnlyAssets)) return;
			itemsOf(row).forEach((item, itemIndex) => {
				if (!item.hidden && item.word.doubt) {
					found.push({ rowIndex, itemIndex, rowId: row.id, key: item.key });
				}
			});
		});
		return found;
	}, [rows, readOnlyAssets]);

	const currentIndex = currentRowOf(rows, currentMs);
	const currentId = currentIndex >= 0 ? rows[currentIndex].id : null;

	const goToNextDoubt = () => {
		if (doubts.length === 0) return;
		// Where the search starts. While the playhead is still in the row of the word last gone to
		// (a row can hold several doubts, and the word may be no doubt now: he fixed it), it starts
		// after THAT word. Otherwise after the current row, or after the last row that has started.
		const was = visited.current;
		const wasRow = was && was.rowId === currentId ? rows.findIndex((r) => r.id === was.rowId) : -1;
		const wasItem =
			was && wasRow >= 0 ? itemsOf(rows[wasRow]).findIndex((item) => item.key === was.key) : -1;
		let afterRow = wasRow;
		let afterItem = wasItem;
		if (wasItem < 0) {
			afterRow = currentIndex;
			if (afterRow < 0) {
				// The rows are in ruler order: the last one that has started.
				for (let at = 0; at < rows.length && rows[at].startMs <= currentMs; at += 1) afterRow = at;
			}
			afterItem = Number.POSITIVE_INFINITY;
		}
		let target = doubts.find(
			(doubt) =>
				doubt.rowIndex > afterRow || (doubt.rowIndex === afterRow && doubt.itemIndex > afterItem),
		);
		target ??= doubts[0];
		const row = rows[target.rowIndex];
		const item = itemsOf(row).find((candidate) => candidate.key === target.key);
		if (!item) return;
		visited.current = { rowId: target.rowId, key: target.key };
		props.onSeek(row.startMs / 1000);
		handlers.onBeginEdit(row, item);
	};

	if (rows.length === 0) {
		return <p className={styles.empty}>{t("captions.lines.empty")}</p>;
	}

	// A row's end joins to a later row of the same asset, wherever that one sits in the list.
	const lastRowOfAsset = new Map<string, number>();
	rows.forEach((row, index) => lastRowOfAsset.set(row.assetId, index));

	return (
		<div className={styles.root}>
			<div className={styles.head}>
				<span className={styles.title}>{t("captions.lines.title")}</span>
				{doubts.length > 0 ? (
					<button type="button" className={styles.nextDoubt} onClick={goToNextDoubt}>
						{t("captions.lines.nextDoubt")}
						<ChevronRight size={14} aria-hidden="true" />
					</button>
				) : (
					<span className={styles.note}>{t("captions.lines.noDoubts")}</span>
				)}
			</div>
			<ul ref={listEl} className={styles.list} role="list">
				{rows.map((row, index) => (
					<RowView
						key={row.id}
						row={row}
						isCurrent={row.id === currentId}
						editable={isEditable(row, readOnlyAssets)}
						transcribing={readOnlyAssets.has(row.assetId)}
						joinsNext={(lastRowOfAsset.get(row.assetId) ?? index) > index}
						editing={liveEditing?.rowId === row.id ? liveEditing : null}
						selection={liveSelection?.rowId === row.id ? liveSelection : null}
						kinds={emphasisKinds}
						graphicsOn={graphicsOn}
						handlers={handlers}
					/>
				))}
			</ul>
		</div>
	);
}
