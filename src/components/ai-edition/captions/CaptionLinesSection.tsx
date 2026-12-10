// The top of the captions pane: the caption line list, and the script box under it.
//
// It is a section of its own, not part of `CaptionsPane`, for one reason: the playhead. The line
// list marks the row that is playing, so this section reads `currentTimeSec`, which is rewritten
// every animation frame during playback. Read in the pane, it would re-render the whole pane (a
// thousand lines of controls) once per frame; here it re-renders the list, whose rows are memoised
// and which redraws only the two that change. `TranscriptPane` does the same for its cue word.
//
// What it owns:
//   - the data: the doubts (`useCaptionDoubts`), the rows (`captionRows`, memoised on the document,
//     the settings and the doubts, since it rebuilds every line on each call) and the set of
//     assets whose transcript is being rewritten;
//   - the saving: every edit the list offers arrives as `next(doc)` and goes through ONE queue,
//     the pane's (`captionEdits`, which the script box writes through too), so it is built on the
//     latest document, shown at once and saved once;
//   - the scroll: while the film plays, the list keeps the current row in view.

import { useCallback, useEffect, useMemo, useRef } from "react";
import { useScopedT } from "@/contexts/I18nContext";
import { limitUnits } from "@/lib/ai-edition/captions/emphasis/fit";
import { captionRows } from "@/lib/ai-edition/captions/rows";
import type { CaptionSettings } from "@/lib/ai-edition/captions/settings";
import { resolveAspectRatioValue } from "@/lib/ai-edition/document/outputFormat";
import { type EmphasisKind, emphasisKindsOf } from "@/lib/ai-edition/looks/model";
import { readProjectLook } from "@/lib/ai-edition/looks/read";
import { getEditorSettings } from "@/lib/ai-edition/store/editorSettings";
import { useProjectStore } from "@/lib/ai-edition/store/projectStore";
import { CaptionLinesList } from "./CaptionLinesList";
import styles from "./CaptionLinesSection.module.css";
import { applyEdit, type CaptionEdit } from "./captionEdits";
import { ScriptBox } from "./ScriptBox";
import { useCaptionDoubts } from "./useCaptionDoubts";

/** The list's edits go into the pane's one queue (`captionEdits`); nobody here waits for the outcome. */
const onEdit = (next: CaptionEdit): void => {
	void applyEdit(next);
};

const NO_ASSETS: readonly string[] = [];
const NO_KINDS: readonly EmphasisKind[] = [];

/** What the transcript says for a word (all of it, when a fix made it several words). */
function wordText(assetId: string, wordId: string): string | undefined {
	return useProjectStore
		.getState()
		.document?.transcripts.find((transcript) => transcript.assetId === assetId)
		?.words.find((word) => word.id === wordId)?.text;
}

export function CaptionLinesSection({
	settings,
	hasTranscript,
	busyAssetIds = NO_ASSETS,
	onSeek,
}: {
	/** The pane's settings: stable between renders while the document does not change. */
	settings: CaptionSettings;
	/** There is a transcript to caption: without one the list has nothing to say, and says nothing. */
	hasTranscript: boolean;
	/** Assets whose transcript is being rewritten: their rows are plain text. */
	busyAssetIds?: readonly string[];
	/** Takes seconds on the ruler. */
	onSeek?: (sec: number) => void;
}) {
	const t = useScopedT("settings");
	const document = useProjectStore((state) => state.document);
	const currentTimeSec = useProjectStore((state) => state.currentTimeSec);
	const playing = useProjectStore((state) => state.playing);

	// A translation's lines are not the transcript's words: no rows while one is showing.
	const translated = settings.language !== null;
	const listed = hasTranscript && !translated;

	// Only asked while the list is shown: the spell check goes out to the dictionary.
	const doubts = useCaptionDoubts(listed ? document : null);
	const rows = useMemo(
		() => (document && listed ? captionRows(document, settings, doubts) : []),
		[document, listed, settings, doubts],
	);
	// The look decides what the emphasis menus offer; none (or a look with no kinds) offers nothing.
	const look = useMemo(() => (document ? readProjectLook(document) : null), [document]);
	const emphasisKinds = useMemo(() => (look ? emphasisKindsOf(look) : NO_KINDS), [look]);
	const aspect = document
		? resolveAspectRatioValue(document, getEditorSettings(document).aspectRatio)
		: null;
	const emphasisFit = useMemo(
		() => (look && aspect !== null ? { look, limit: limitUnits(look, aspect) } : undefined),
		[look, aspect],
	);
	const readOnlyAssets = useMemo(() => new Set(busyAssetIds), [busyAssetIds]);
	const seek = useCallback((sec: number) => onSeek?.(sec), [onSeek]);
	const currentMs = Math.round(currentTimeSec * 1000);

	// While the film plays, the current row stays in view. The list's own scroll area is moved, not
	// the page: `scrollIntoView` would also scroll the pane under it, away from what the user is
	// working on. A row already in view is left where it is.
	const area = useRef<HTMLDivElement>(null);
	const scrolledTo = useRef<Element | null>(null);
	// biome-ignore lint/correctness/useExhaustiveDependencies: the playhead is the trigger; the current row is read off the page.
	useEffect(() => {
		if (!playing) {
			scrolledTo.current = null;
			return;
		}
		const list = area.current?.querySelector("ul");
		const current = list?.querySelector('[aria-current="true"]');
		if (!list || !current || current === scrolledTo.current) return;
		scrolledTo.current = current;
		const above = current.getBoundingClientRect().top - list.getBoundingClientRect().top;
		const below = current.getBoundingClientRect().bottom - list.getBoundingClientRect().top;
		if (above < 0) list.scrollTop += above;
		else if (below > list.clientHeight) list.scrollTop += below - list.clientHeight;
	}, [playing, currentMs]);

	return (
		<>
			{translated ? (
				<p className={styles.note}>{t("captions.lines.translationShown")}</p>
			) : listed ? (
				<div ref={area} className={styles.area}>
					<CaptionLinesList
						rows={rows}
						currentMs={currentMs}
						readOnlyAssets={readOnlyAssets}
						wordText={wordText}
						onSeek={seek}
						onEdit={onEdit}
						emphasisKinds={emphasisKinds}
						emphasisFit={emphasisFit}
						graphicsOn={Boolean(look)}
					/>
				</div>
			) : null}
			<ScriptBox />
		</>
	);
}
