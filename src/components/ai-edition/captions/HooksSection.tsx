// The Hooks track, made from the Captions pane: pick a family, then turn the caption line at the
// playhead into a hook. The line's words, time and place become a big lockup on its own row of
// the timeline, and the subtitle steps aside while it plays. Each write is one undo step
// through `applyEdit`.

import { Trash2, Zap } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { useScopedT } from "@/contexts/I18nContext";
import { graphicFrameSize } from "@/lib/ai-edition/annotations/graphics";
import { fitTextInFrame, measureTextBlock } from "@/lib/ai-edition/annotations/placement";
import { deriveCaptionCues } from "@/lib/ai-edition/captions/cues";
import { captionBoxRect, getCaptionSettings } from "@/lib/ai-edition/captions/settings";
import { getCaptionTranslations } from "@/lib/ai-edition/captions/translations";
import { createId } from "@/lib/ai-edition/document/ids";
import { resolveAspectRatioValue } from "@/lib/ai-edition/document/outputFormat";
import {
	FILMARETO_HOOK_TEMPLATE_ID,
	freeHookSpan,
	graphicHookRegion,
	type HookLine,
	hookFace,
	hookLineAt,
	hookVariables,
} from "@/lib/ai-edition/hooks/graphicHooks";
import {
	type GraphicHookFamily,
	HOOK_FAMILIES,
	type HookFamily,
	type HookSummary,
	hookAt,
	hookRegions,
	isGraphicHookFamily,
	listHooks,
	type TextHookFamily,
	withHook,
	withHookFamily,
	withoutHook,
} from "@/lib/ai-edition/hooks/model";
import { readProjectLook } from "@/lib/ai-edition/looks/read";
import type { AxcutDocument } from "@/lib/ai-edition/schema";
import { getEditorSettings } from "@/lib/ai-edition/store/editorSettings";
import { useProjectStore } from "@/lib/ai-edition/store/projectStore";
import shell from "../NewEditorShell.module.css";
import { applyEdit } from "./captionEdits";
import styles from "./MotionSection.module.css";

const FAMILY_KEY: Record<HookFamily, string> = {
	podcast: "podcast",
	ads: "ads",
	pill: "pill",
	shine: "shine",
	inverted: "inverted",
	"stop-motion": "stopMotion",
	box: "box",
};

const clock = (ms: number) => {
	const s = Math.max(0, ms) / 1000;
	return `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, "0")}`;
};

/**
 * The hook for the caption line at `atMs` (or the next one), or null when there is no line. A
 * pure function of the document, so the button and the tests make the same hook.
 */
const aspectOf = (doc: AxcutDocument) =>
	resolveAspectRatioValue(doc, getEditorSettings(doc).aspectRatio);

/** The caption lines as they would be with the captions on, each word with its time. */
function spokenCues(doc: AxcutDocument) {
	const settings = getCaptionSettings(doc, aspectOf(doc));
	// Any word-by-word colour makes the lines carry their words' times; nothing is drawn from it.
	const withWords = {
		...settings,
		enabled: true,
		activeWordColor: settings.activeWordColor || "#ffffff",
	};
	return deriveCaptionCues(doc, withWords, getCaptionTranslations(doc));
}

/** The line a Filmareto hook at `atMs` takes, or null when there is none or a hook is already there. */
export function hookLineAtPlayhead(doc: AxcutDocument, atMs: number): HookLine | null {
	if (hookAt(doc, atMs)) return null;
	return hookLineAt(spokenCues(doc), atMs);
}

/** A Filmareto hook's region for a line: the graphic rendered for the project's frame. */
async function renderGraphicHook(
	doc: AxcutDocument,
	line: HookLine,
	family: GraphicHookFamily,
	hookId: string,
) {
	const template = (await window.electronAPI.graphics.list()).find(
		(candidate) => candidate.id === FILMARETO_HOOK_TEMPLATE_ID,
	);
	if (!template) throw new Error(`Graphic not found: ${FILMARETO_HOOK_TEMPLATE_ID}`);
	// Never on the face: the graphic goes under the chin, or above the head, where the face is.
	const face = hookFace(doc, aspectOf(doc), line.startMs, line.endMs);
	const variables = hookVariables(line, family, undefined, face);
	const rendered = await window.electronAPI.graphics.render({
		templateId: template.id,
		variables,
		...graphicFrameSize(aspectOf(doc)),
	});
	return graphicHookRegion({
		hookId,
		family,
		startMs: line.startMs,
		endMs: line.endMs,
		template,
		variables,
		rendered,
		zIndex: doc.annotations.length + 1,
		makeId: () => createId("ann"),
	});
}

/**
 * A hook in another family. Between two title families the regions are redrawn on the spot;
 * a Filmareto family renders its graphic first, from the line as it is said (the hook taken off,
 * so its caption line is back), keeping the hook's span.
 */
async function switchFamily(hook: HookSummary, family: HookFamily): Promise<void> {
	const before = useProjectStore.getState().document;
	if (!before || hook.family === family) return;
	if (!isGraphicHookFamily(family)) {
		const settings = getCaptionSettings(before, aspectOf(before));
		const box = captionBoxRect(settings, aspectOf(before));
		await applyEdit((doc) =>
			withHookFamily(doc, hook.id, family, {
				look: readProjectLook(doc),
				fit: (region) => fitTextInFrame(region, aspectOf(doc), measureTextBlock),
				makeId: () => createId("ann"),
				centre: { x: 50, y: box.y + box.height / 2 },
			}),
		);
		return;
	}
	const spoken = hookLineAt(spokenCues(withoutHook(before, hook.id)), hook.startMs);
	const line: HookLine =
		spoken && Math.abs(spoken.startMs - hook.startMs) < 50
			? { ...spoken, endMs: hook.endMs }
			: { text: hook.text, startMs: hook.startMs, endMs: hook.endMs, words: [] };
	const region = await renderGraphicHook(before, line, family, hook.id);
	await applyEdit((doc) =>
		listHooks(doc).some((h) => h.id === hook.id)
			? withHook(withoutHook(doc, hook.id), [region], () => createId("ann"))
			: doc,
	);
}

export function hookAtPlayhead(
	doc: AxcutDocument,
	atMs: number,
	family: TextHookFamily,
): AxcutDocument | null {
	// The line under a hook has stepped aside: looking for it would take the next line instead.
	if (hookAt(doc, atMs)) return null;
	const aspect = resolveAspectRatioValue(doc, getEditorSettings(doc).aspectRatio);
	const settings = getCaptionSettings(doc, aspect);
	// The lines as they would be with the captions on, even when they are off.
	const cues = deriveCaptionCues(doc, { ...settings, enabled: true }, getCaptionTranslations(doc));
	const cue =
		cues.find((c) => c.startMs <= atMs && atMs < c.endMs) ?? cues.find((c) => c.startMs > atMs);
	if (!cue || !cue.text.trim()) return null;
	const box = captionBoxRect(settings, aspect);
	const regions = hookRegions({
		hookId: createId("hook"),
		text: cue.text,
		startMs: cue.startMs,
		endMs: cue.endMs,
		family,
		look: readProjectLook(doc),
		centre: { x: 50, y: box.y + box.height / 2 },
		zIndex: doc.annotations.length + 1,
		makeId: () => createId("ann"),
		fit: (region) => fitTextInFrame(region, aspect, measureTextBlock),
	});
	return withHook(doc, regions, () => createId("ann"));
}

export function HooksSection({ onSeek }: { onSeek?: (sec: number) => void }) {
	const t = useScopedT("settings");
	const document = useProjectStore((s) => s.document);
	const [family, setFamily] = useState<HookFamily>("podcast");
	const [busy, setBusy] = useState(false);
	if (!document) return null;
	const hooks = listHooks(document);
	const hasTranscript = document.transcripts.length > 0;

	const makeGraphic = async (atMs: number, graphicFamily: GraphicHookFamily) => {
		const before = useProjectStore.getState().document;
		if (!before) return;
		if (hookAt(before, atMs)) {
			toast.info(t("captions.hooks.already"));
			return;
		}
		const spoken = hookLineAtPlayhead(before, atMs);
		if (!spoken) {
			toast.info(t("captions.hooks.noLine"));
			return;
		}
		// One message at a time: it stops where the next thing with words starts.
		const span = freeHookSpan(before, spoken.startMs, spoken.endMs);
		if (!span) {
			toast.info(t("captions.hooks.already"));
			return;
		}
		const line = { ...spoken, ...span };
		setBusy(true);
		try {
			const region = await renderGraphicHook(before, line, graphicFamily, createId("hook"));
			let already = false;
			await applyEdit((doc) => {
				// Something was placed there while the graphic rendered.
				const free = freeHookSpan(doc, line.startMs, line.endMs);
				if (free?.endMs !== line.endMs) {
					already = true;
					return doc;
				}
				return withHook(doc, [region], () => createId("ann"));
			});
			if (already) toast.info(t("captions.hooks.already"));
		} catch (error) {
			toast.error(error instanceof Error ? error.message : String(error));
		} finally {
			setBusy(false);
		}
	};

	const make = () => {
		const atMs = Math.round(useProjectStore.getState().currentTimeSec * 1000);
		if (isGraphicHookFamily(family)) {
			void makeGraphic(atMs, family);
			return;
		}
		const textFamily = family;
		let missed: "noLine" | "already" | null = null;
		void applyEdit((doc) => {
			if (hookAt(doc, atMs)) {
				missed = "already";
				return doc;
			}
			const next = hookAtPlayhead(doc, atMs, textFamily);
			if (!next) missed = "noLine";
			return next ?? doc;
		}).then(() => {
			if (missed) toast.info(t(`captions.hooks.${missed}`));
		});
	};

	return (
		<>
			<div className={shell.sectionLabel}>{t("captions.hooks.title")}</div>
			<div className={styles.section}>
				<p className={styles.note}>{t("captions.hooks.hint")}</p>
				<div role="group" aria-label={t("captions.hooks.family")} className={styles.row2}>
					{HOOK_FAMILIES.map((id) => (
						<button
							key={id}
							type="button"
							className={`${shell.btn} ${shell.btnSecondary} ${styles.choice}`}
							aria-pressed={family === id}
							onClick={() => setFamily(id)}
						>
							{t(`captions.hooks.${FAMILY_KEY[id]}`)}
						</button>
					))}
				</div>
				<button
					type="button"
					className={`${shell.btn} ${shell.btnPrimary}`}
					disabled={!hasTranscript || busy}
					aria-busy={busy}
					onClick={make}
				>
					<Zap size={14} aria-hidden="true" />
					{t("captions.hooks.make")}
				</button>
				{hooks.length > 0 ? (
					<ul className={styles.list} aria-label={t("captions.hooks.title")}>
						{hooks.map((hook) => (
							<li key={hook.id} className={styles.item}>
								<button
									type="button"
									className={styles.itemText}
									onClick={() => onSeek?.(hook.startMs / 1000)}
								>
									<span className={styles.time}>{clock(hook.startMs)}</span>
									{hook.text}
								</button>
								<select
									className={styles.itemFamily}
									aria-label={t("captions.hooks.family")}
									value={hook.family}
									disabled={busy}
									onChange={(event) => {
										setBusy(true);
										switchFamily(hook, event.target.value as HookFamily)
											.catch((error) =>
												toast.error(error instanceof Error ? error.message : String(error)),
											)
											.finally(() => setBusy(false));
									}}
								>
									{HOOK_FAMILIES.map((id) => (
										<option key={id} value={id}>
											{t(`captions.hooks.${FAMILY_KEY[id]}`)}
										</option>
									))}
								</select>
								<button
									type="button"
									className={styles.itemDelete}
									aria-label={t("captions.hooks.remove", { text: hook.text })}
									onClick={() => void applyEdit((doc) => withoutHook(doc, hook.id))}
								>
									<Trash2 size={13} aria-hidden="true" />
								</button>
							</li>
						))}
					</ul>
				) : null}
			</div>
		</>
	);
}
