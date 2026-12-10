// The Emphasis block of the Captions pane: what the look draws big or marked in a line, and the
// suggestions Claude's rules make for it.
//
//   - `EmphasisSection` sits under the looks. It asks for suggestions, then keeps or clears them
//     (each one undo step, through `applyEdit`, the queue every caption write goes through);
//   - `EmphasisCustomize` sits in Customize: a pack (Calm, Strong, All kinds), one switch per kind
//     and the emphasis color. They change the LOOK of the project, never the entries: a kind turned
//     off leaves its entries in the transcript, and they show as off in the list.
//
// One order: the look's (or the pack's) own order is kept. A switch on appends the kind and a switch
// off removes it; nothing reorders (`applyLookEmphasisPatch`).

import { Plus, Sparkles, X } from "lucide-react";
import { useRef, useState } from "react";
import { useScopedT } from "@/contexts/I18nContext";
import { EMPHASIS_PACKS } from "@/lib/ai-edition/captions/emphasis/kinds";
import { readEmphasis } from "@/lib/ai-edition/captions/emphasis/model";
import {
	clearCaptionSuggestions,
	keepCaptionEmphasis,
	suggestCaptionEmphasis,
} from "@/lib/ai-edition/captions/emphasis/ops";
import { EMPHASIS_KINDS, type EmphasisKind, emphasisKindsOf } from "@/lib/ai-edition/looks/model";
import { withLookEmphasis } from "@/lib/ai-edition/looks/project";
import { readProjectLook } from "@/lib/ai-edition/looks/read";
import { useProjectStore } from "@/lib/ai-edition/store/projectStore";
import shell from "../NewEditorShell.module.css";
import { Toggle } from "../RightPanes";
import { TextColorField } from "../TextColorField";
import { applyEdit } from "./captionEdits";
import styles from "./EmphasisSection.module.css";

/** The key of each kind's name in `captions.emphasis.kinds`. */
const KIND_KEY: Record<EmphasisKind, string> = {
	wide: "wide",
	capitals: "capitals",
	"serif-word": "serifWord",
	box: "box",
	"key-word": "keyWord",
	counter: "counter",
	invert: "invert",
};

/** The look's kinds are this pack: the same kinds in the same order. */
const samePack = (kinds: readonly string[], pack: readonly string[]): boolean =>
	kinds.length === pack.length && kinds.every((kind, i) => kind === pack[i]);

export function EmphasisSection() {
	const t = useScopedT("settings");
	const document = useProjectStore((s) => s.document);
	if (!document) return null;
	const look = readProjectLook(document);
	const suggestions = document.transcripts.reduce(
		(sum, transcript) => sum + readEmphasis(transcript).filter((entry) => entry.suggested).length,
		0,
	);

	return (
		<>
			<div className={shell.sectionLabel}>{t("captions.emphasis.title")}</div>
			<div className={styles.section}>
				{look === null ? (
					<p className={styles.note}>{t("captions.emphasis.needsLook")}</p>
				) : emphasisKindsOf(look).length === 0 ? (
					<p className={styles.note}>{t("captions.emphasis.noKinds")}</p>
				) : (
					<>
						<div className={styles.actions}>
							<button
								type="button"
								className={`${shell.btn} ${shell.btnSecondary}`}
								onClick={() => void applyEdit(suggestCaptionEmphasis)}
							>
								<Sparkles size={14} aria-hidden="true" />
								{t("captions.emphasis.suggest")}
							</button>
						</div>
						{suggestions > 0 ? (
							<>
								<div className={styles.suggested}>
									<span className={styles.count} role="status">
										{t(
											suggestions === 1
												? "captions.emphasis.suggestedOne"
												: "captions.emphasis.suggestedMany",
											{ count: suggestions },
										)}
									</span>
								</div>
								<div className={styles.actions}>
									<button
										type="button"
										className={`${shell.btn} ${shell.btnSecondary}`}
										onClick={() => void applyEdit((doc) => keepCaptionEmphasis(doc, null))}
									>
										<Plus size={14} aria-hidden="true" />
										{t("captions.emphasis.keepAll")}
									</button>
									<button
										type="button"
										className={`${shell.btn} ${shell.btnSecondary}`}
										onClick={() => void applyEdit((doc) => clearCaptionSuggestions(doc, null))}
									>
										<X size={14} aria-hidden="true" />
										{t("captions.emphasis.clear")}
									</button>
								</div>
							</>
						) : null}
					</>
				)}
			</div>
		</>
	);
}

export function EmphasisCustomize() {
	const t = useScopedT("settings");
	const document = useProjectStore((s) => s.document);
	const look = document ? readProjectLook(document) : null;
	// The color being picked: shown at once, written once when the choice is committed.
	const [live, setLive] = useState<string | null>(null);
	const latest = useRef<string | null>(null);
	if (!look) return null;

	const kinds = emphasisKindsOf(look);
	const writeKinds = (next: readonly EmphasisKind[]) =>
		void applyEdit((doc) => withLookEmphasis(doc, { kinds: next }));

	return (
		<>
			<div className={shell.sectionLabel}>{t("captions.emphasis.kindsTitle")}</div>
			<div className={styles.packs} role="group" aria-label={t("captions.emphasis.kindsTitle")}>
				{(["calm", "strong", "all"] as const).map((pack) => (
					<button
						key={pack}
						type="button"
						className={`${shell.btn} ${shell.btnSecondary} ${styles.pack}`}
						aria-pressed={samePack(kinds, EMPHASIS_PACKS[pack])}
						onClick={() => writeKinds(EMPHASIS_PACKS[pack])}
					>
						{t(`captions.emphasis.packs.${pack}`)}
					</button>
				))}
			</div>
			{EMPHASIS_KINDS.map((kind) => {
				const name = t(`captions.emphasis.kinds.${KIND_KEY[kind]}`);
				const on = kinds.includes(kind);
				return (
					<div key={kind} className={shell.paneRow}>
						<span className={shell.label}>{name}</span>
						<Toggle
							checked={on}
							ariaLabel={name}
							onChange={(next) =>
								writeKinds(next ? [...kinds, kind] : kinds.filter((other) => other !== kind))
							}
						/>
					</div>
				);
			})}
			<div className={shell.paneRow}>
				<span className={shell.label}>{t("captions.emphasis.color")}</span>
				<TextColorField
					label={t("captions.emphasis.color")}
					value={live ?? look.emphasis.color}
					plate="transparent"
					onChange={(color) => {
						latest.current = color;
						setLive(color);
					}}
					onCommit={() => {
						const color = latest.current;
						latest.current = null;
						setLive(null);
						if (color) void applyEdit((doc) => withLookEmphasis(doc, { color }));
					}}
				/>
			</div>
		</>
	);
}
