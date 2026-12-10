// The script and key words box: a collapsed row under the caption line list. The text of the field
// is written to the project (`project.captionScript`) when the field LOSES FOCUS, never per
// keystroke (every save is an undo step, and the match behind the doubts reads it), and "Match the
// script" spells the transcripts of the timeline from it, in one save. Both writes go through the
// pane's one edit queue (`captionEdits`), the one the line list's edits use, so that none of them
// starts from a document an earlier one has already replaced.

import { ChevronRight } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useI18n, useScopedT } from "@/contexts/I18nContext";
import { captionLanePlacements } from "@/lib/ai-edition/captions/cues";
import {
	CAPTION_SCRIPT_MAX,
	planScriptMatch,
	scriptTextOf,
} from "@/lib/ai-edition/captions/scriptMatch";
import { getCaptionSettings } from "@/lib/ai-edition/captions/settings";
import { withCaptionScript, withScriptMatched } from "@/lib/ai-edition/captions/wordEdits";
import type { AxcutDocument } from "@/lib/ai-edition/schema";
import { useProjectStore } from "@/lib/ai-edition/store/projectStore";
import shell from "../NewEditorShell.module.css";
import { applyEdit } from "./captionEdits";
import styles from "./ScriptBox.module.css";

/**
 * The assets "Match the script" works on: those the captions are read from, on the lane they are
 * read from (a voiceover-only project has no clip with words), that have a transcript.
 */
function assetsToMatch(document: AxcutDocument): string[] {
	const withTranscript = new Set(document.transcripts.map((t) => t.assetId));
	const { placements } = captionLanePlacements(document, getCaptionSettings(document));
	return [...new Set(placements.map((placement) => placement.assetId))].filter((assetId) =>
		withTranscript.has(assetId),
	);
}

/**
 * The catalog key for the count of corrected words, by the plural category of the language (the
 * repo's One/Many convention, see `pluralKey` in `RightPanes`): French counts 0 as one, Russian 21.
 * Any category a catalog has no form for takes the Many one.
 */
export function scriptMatchedKey(locale: string, count: number): string {
	return new Intl.PluralRules(locale).select(count) === "one"
		? "captions.script.matchedOne"
		: "captions.script.matchedMany";
}

export function ScriptBox() {
	const t = useScopedT("settings");
	const { locale } = useI18n();
	const document = useProjectStore((state) => state.document);
	const bodyId = useId();
	const storedScript = document?.project.captionScript ?? "";

	const [open, setOpen] = useState(false);
	const [draft, setDraft] = useState(storedScript);
	// The note is about the document the match left: it goes with the first change of it (an undo,
	// any write after it), and is not tied to the script text alone, which an undo of the match leaves
	// as it was.
	const [note, setNote] = useState<{ text: string; document: AxcutDocument | null } | null>(null);
	const shownNote = note && note.document === document ? note.text : null;
	const [matching, setMatching] = useState(false);

	// What the field was last made to say, by the user or by the project. When the project's text
	// becomes another (an undo, another project) the field follows it; when it becomes what this box
	// just wrote, it does not, or typing that went on meanwhile would be overwritten.
	const settled = useRef(storedScript);
	useEffect(() => {
		if (storedScript === settled.current) return;
		settled.current = storedScript;
		setDraft(storedScript);
		setNote(null);
	}, [storedScript]);

	// Whether there is something to match, counting the text in the field: a script that was just
	// pasted can be matched without leaving the field first.
	const canMatch = useMemo(() => {
		if (!document) return false;
		const effective = withCaptionScript(document, draft) ?? document;
		return scriptTextOf(effective) !== "" && assetsToMatch(effective).length > 0;
	}, [document, draft]);

	const commit = () => {
		const current = useProjectStore.getState().document;
		if (!current) return;
		const written = withCaptionScript(current, draft);
		if (!written) return;
		settled.current = written.project.captionScript ?? "";
		// On the latest document when its turn comes: a line edit still being saved goes first, and
		// "Match the script", pressed right after the field was left, comes after this and reads it.
		// A save that does not land takes the text off the project again, and the field keeps what was
		// typed: it is told the project's text is the old one, so it does not follow it back.
		let before = "";
		void applyEdit(
			(doc) => {
				before = doc.project.captionScript ?? "";
				return withCaptionScript(doc, draft) ?? doc;
			},
			{
				onRollback: () => {
					settled.current = before;
				},
			},
		);
	};

	const match = async () => {
		setMatching(true);
		try {
			// How many words the match rewrites, counted on the document the edit is handed (the
			// text of the field has been written by then). `null`: there was nothing to match.
			const outcome: { corrected: number | null } = { corrected: null };
			const landed = await applyEdit((current) => {
				outcome.corrected = null;
				const script = scriptTextOf(current);
				const assetIds = assetsToMatch(current);
				if (script === "" || assetIds.length === 0) return current;
				// The words the match rewrites, not the ones it leaves out of the captions (an edit with
				// no text), counted before they are written.
				let corrected = 0;
				let next = current;
				for (const assetId of assetIds) {
					const transcript = current.transcripts.find((candidate) => candidate.assetId === assetId);
					if (transcript) {
						corrected += planScriptMatch(transcript.words, script).edits.filter(
							(edit) => edit.text !== "",
						).length;
					}
					next = withScriptMatched(next, assetId);
				}
				outcome.corrected = corrected;
				// One save for all the assets: one Ctrl+Z, and none at all when nothing changed.
				return next;
			});
			if (!landed || outcome.corrected === null) return;
			setNote({
				text: t(scriptMatchedKey(locale, outcome.corrected), { count: outcome.corrected }),
				document: useProjectStore.getState().document,
			});
		} finally {
			setMatching(false);
		}
	};

	return (
		<div>
			<button
				type="button"
				className={styles.disclosure}
				aria-expanded={open}
				aria-controls={bodyId}
				onClick={() => setOpen((was) => !was)}
			>
				<ChevronRight size={14} className={styles.chevron} aria-hidden="true" />
				{t("captions.script.title")}
			</button>
			{open ? (
				<div id={bodyId} className={styles.body}>
					<textarea
						className={styles.field}
						value={draft}
						rows={5}
						maxLength={CAPTION_SCRIPT_MAX}
						spellCheck={false}
						aria-label={t("captions.script.title")}
						placeholder={t("captions.script.placeholder")}
						onChange={(event) => {
							setDraft(event.target.value);
							setNote(null);
						}}
						onBlur={commit}
					/>
					<p className={styles.hint}>{t("captions.script.hint")}</p>
					<div className={styles.actions}>
						<button
							type="button"
							className={`${shell.btn} ${shell.btnSecondary}`}
							disabled={!canMatch || matching}
							onClick={() => void match()}
						>
							{t("captions.script.match")}
						</button>
						{shownNote ? (
							<p className={styles.note} role="status">
								{shownNote}
							</p>
						) : null}
					</div>
				</div>
			) : null}
		</div>
	);
}
