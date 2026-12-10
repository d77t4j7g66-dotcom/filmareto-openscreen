// The Captions facet of the floating inspector.
//
// Captions have nothing to do with annotations any more: there is no "generate"
// step that stamps text onto the timeline, because the caption layer IS the
// transcript, read through this panel's settings. So every control here changes
// how the transcript is *shown* — never what it says.
//
// There is no translation row any more: a project made before the looks may still hold a translation
// in its file, and it keeps drawing it until a look is chosen, but the pane neither offers nor
// switches one. Choosing a look goes back to the transcript's own words.

import { Captions as CaptionsIcon, Loader2, Trash2, X } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Tooltip, TooltipProvider } from "@/components/ui/tooltip";
import { useScopedT } from "@/contexts/I18nContext";
import { measureTextBlock } from "@/lib/ai-edition/annotations/placement";
import type { CaptionAnchorH, CaptionAnchorV, CaptionPlate } from "@/lib/ai-edition/captions";
import {
	CAPTION_FONT_SIZE_MAX,
	CAPTION_FONT_SIZE_MIN,
	CAPTION_INSET_X_MAX,
	CAPTION_INSET_Y_MAX,
	CAPTION_PLATE_OPACITY_MAX,
	CAPTION_PLATE_OPACITY_MIN,
	captionPlateOf,
	captionPlatePatch,
	captionStyleOf,
	captionTextPlate,
	DEFAULT_CAPTION_SETTINGS,
	insightKey,
	patchCaptionSettings,
	resolveCaptionLane,
	withCaptionInsights,
} from "@/lib/ai-edition/captions";
import { suggestCaptionEmphasis } from "@/lib/ai-edition/captions/emphasis/ops";
import { CAPTION_LANDSCAPE_ASPECT } from "@/lib/ai-edition/captions/limits";
import {
	CAPTION_MAX_CHARS_PER_LINE_MAX,
	CAPTION_MAX_CHARS_PER_LINE_MIN,
	captionUsesLineEngine,
} from "@/lib/ai-edition/captions/settings";
import {
	CAPTION_WORDS_PER_LINE_MAX,
	CAPTION_WORDS_PER_LINE_MIN,
} from "@/lib/ai-edition/captions/wordsPerLine";
import { resolveAspectRatioValue } from "@/lib/ai-edition/document/outputFormat";
import { setDocumentWordText } from "@/lib/ai-edition/document/transcript";
import { builtInLook } from "@/lib/ai-edition/looks/catalog";
import { LOOK_FONT_NAME_MAX, lookFontName } from "@/lib/ai-edition/looks/fontName";
import { greekFontFamilies, LOOK_BOUNDS } from "@/lib/ai-edition/looks/model";
import { lookKindForAspect, readProjectLook } from "@/lib/ai-edition/looks/read";
import { getEditorSettings } from "@/lib/ai-edition/store/editorSettings";
import { usePreviewGuides } from "@/lib/ai-edition/store/previewGuides";
import { useProjectStore } from "@/lib/ai-edition/store/projectStore";
import {
	useAssetTranscriptions,
	useTimelineTranscriptGate,
} from "@/lib/ai-edition/store/transcriptionStore";
import { useCaptions } from "@/lib/ai-edition/store/useCaptions";
import { lanePlacements } from "@/lib/ai-edition/timeline/aggregated-transcript";
import { removedRawSpans } from "@/lib/ai-edition/timeline/programme-time";
import { firstTimelineBusyView } from "@/lib/ai-edition/transcription/status";
import { TEXT_FONT_FAMILIES } from "@/lib/textFonts";
import { nativeBridgeClient } from "@/native";
import type { AiEditionCaptionReadResult } from "@/native/contracts";
import { CaptionLinesSection } from "./captions/CaptionLinesSection";
import { applyLookToProjectGraphics } from "./captions/captionEdits";
import { EmphasisCustomize, EmphasisSection } from "./captions/EmphasisSection";
import { GraphicsSection } from "./captions/GraphicsSection";
import { HooksSection } from "./captions/HooksSection";
import { LooksSection } from "./captions/LooksSection";
import { MotionSection } from "./captions/MotionSection";
import { TranscriptionModelToggle } from "./captions/TranscriptionModelToggle";
import styles from "./NewEditorShell.module.css";
import { ChoiceRow, SliderCell, Toggle } from "./RightPanes";
import { TextColorField } from "./TextColorField";
import { useTranscriptionLabel } from "./TranscriptionStatus";
import { transcriptionBusyLabel } from "./transcriptionBusyLabel";

const CAPTION_ANCHORS = (["top", "bottom"] as const).flatMap((v) =>
	(["left", "center", "right"] as const).map((h) => [v, h] as const),
);

const CAPTION_ANCHOR_KEYS: Record<string, string> = {
	"top-left": "layout.anchors.topLeft",
	"top-center": "layout.anchors.top",
	"top-right": "layout.anchors.topRight",
	"bottom-left": "layout.anchors.bottomLeft",
	"bottom-center": "layout.anchors.bottom",
	"bottom-right": "layout.anchors.bottomRight",
};

/** The frame with a caption line where this anchor puts it (same viewBox as the camera icons). */
function captionAnchorIcon(v: CaptionAnchorV, h: CaptionAnchorH) {
	const fx = h === "left" ? 0 : h === "center" ? 0.5 : 1;
	return (
		<svg
			viewBox="0 0 32 22"
			width={32}
			height={22}
			fill="none"
			stroke="currentColor"
			strokeWidth="1.75"
			aria-hidden="true"
		>
			<rect x="1.5" y="1.5" width="29" height="19" rx="3" />
			<rect
				x={5 + fx * 10}
				y={v === "top" ? 5 : 14}
				width="12"
				height="3"
				rx="1.5"
				fill="currentColor"
				stroke="none"
			/>
		</svg>
	);
}

export function CaptionsPane({
	onClose,
	onSeek,
	busyAssetIds,
}: {
	onClose?: () => void;
	/** Takes seconds on the ruler: a click on a line's time in the list goes there. */
	onSeek?: (sec: number) => void;
	/** Assets whose transcript is being rewritten: their lines show as plain text. */
	busyAssetIds?: readonly string[];
} = {}) {
	const t = useScopedT("settings");
	const te = useScopedT("editor");
	const tc = useScopedT("common");
	const { settings, cues, hasDocument, hasTranscript, set, setLive, commit, chooseLook } =
		useCaptions();
	const document = useProjectStore((s) => s.document);
	// "Apply look to graphics": one edit through the pane's queue; the toast says what it did.
	const applyingGraphics = useRef(false);
	const applyToGraphics = async () => {
		if (applyingGraphics.current) return;
		applyingGraphics.current = true;
		try {
			const counts = await applyLookToProjectGraphics({
				measure: measureTextBlock,
				// A press that changes nothing says so, instead of looking like a broken button.
				onNothing: () => toast.info(t("captions.looks.applyNothing")),
			});
			if (!counts) return;
			const dressed = counts.titles + counts.pips + counts.arrows + counts.keycapsRedrawn;
			toast.success(
				dressed === 1
					? t("captions.looks.appliedOne")
					: t("captions.looks.appliedMany", { count: dressed }),
				counts.keycapsLeft > 0
					? {
							description:
								counts.keycapsLeft === 1
									? t("captions.looks.keycapsLeftOne")
									: t("captions.looks.keycapsLeftMany", { count: counts.keycapsLeft }),
						}
					: undefined,
			);
		} finally {
			applyingGraphics.current = false;
		}
	};
	const saveDocument = useProjectStore((s) => s.saveDocument);
	// Captions are a view of the transcript, and the transcript arrives on its
	// own (transcriptionStore's background pass). The pane reads that state
	// straight from the store rather than being handed a busy flag: it is the
	// same answer everywhere, and this pane only ever reports on the pass —
	// starting one is the transcript tab's job.
	//
	// Resolved over the timeline's assets, not the primary one: `hasTranscript`
	// below is already timeline-scoped (useCaptions), and mixing the two scopes
	// is what let a silent primary asset dead-end this button for a project whose
	// actual footage had speech.
	const gate = useTimelineTranscriptGate();
	const transcriptions = useAssetTranscriptions();
	const transcriptionLabel = useTranscriptionLabel();
	const isTranscribing = gate.state === "pending";
	// Timeline-scoped on purpose: the gate below answers for the timeline's
	// assets, so the label must too — an off-timeline job must not relabel an
	// enabled button.
	const busyLabel = transcriptionBusyLabel(
		firstTimelineBusyView(document, transcriptions) ??
			(isTranscribing ? { assetId: "", status: "running", phase: "loading-model" } : undefined),
		transcriptionLabel,
	);
	const silentMedia = gate.state === "blocked" && gate.reason === "no-audio";
	const engineError = gate.state === "blocked" && gate.reason === "failed" ? gate.message : null;

	const safeFrame = usePreviewGuides((s) => s.safeFrame);
	const setSafeFrame = usePreviewGuides((s) => s.setSafeFrame);
	const [reading, setReading] = useState(false);
	const [readNote, setReadNote] = useState<string | null>(null);
	const [readFailed, setReadFailed] = useState(false);
	// Claude Code is signed out or its login expired: the note offers the sign-in, and goes away by
	// itself once the user is back from the browser signed in.
	const [signedOut, setSignedOut] = useState(false);
	useEffect(() => {
		if (!signedOut) return;
		const recheck = async () => {
			const status = await window.electronAPI.claudeStatus?.();
			if (status?.signedIn) {
				setSignedOut(false);
				setReadNote(null);
				setReadFailed(false);
			}
		};
		window.addEventListener("focus", recheck);
		return () => window.removeEventListener("focus", recheck);
	}, [signedOut]);
	const frameAspect = document
		? resolveAspectRatioValue(document, getEditorSettings(document).aspectRatio)
		: 16 / 9;
	// The look as the project stores it, and where it keeps the caption for this shape of frame. The
	// Position controls show THIS, not what `getCaptionSettings` hands the renderer: that one is
	// raised and narrowed to keep the caption inside the safe frame, and a slider that read it would
	// show 26.1 for a Position of 25 and write the raised value back on the first touch.
	const projectLook = useMemo(() => readProjectLook(document), [document]);
	const lookKind = lookKindForAspect(frameAspect);
	const place = projectLook?.positions[lookKind] ?? null;
	const anchorV = place?.anchorV ?? settings.anchorV;
	const anchorH = place?.anchorH ?? settings.anchorH;
	const insetY = place?.insetY ?? settings.insetY;
	const insetX = place?.insetX ?? settings.insetX;
	// A portrait Position never goes below y 1440 (25), a landscape one reaches the edge (0).
	const insetYMin = projectLook ? LOOK_BOUNDS.insetY[lookKind][0] : 0;
	// What a reset returns to on a project with a look: the catalog look of the same id, so a portrait
	// look is not dropped to the edge of the frame and a look of 39 px is not reset to the old 48. An
	// own look has no catalog look, so no reset button; a project with no look keeps the old defaults.
	const catalogLook = useMemo(
		() => (projectLook ? builtInLook(projectLook.id) : null),
		[projectLook],
	);
	const catalogPlace = catalogLook?.positions[lookKind];
	const insetYDefault = projectLook ? catalogPlace?.insetY : DEFAULT_CAPTION_SETTINGS.insetY;
	const insetXDefault = projectLook ? catalogPlace?.insetX : DEFAULT_CAPTION_SETTINGS.insetX;
	const fontSizeDefault = projectLook
		? catalogLook?.subtitle.fontSize
		: DEFAULT_CAPTION_SETTINGS.fontSize;
	const plateOpacityDefault = projectLook
		? catalogLook
			? Math.round(catalogLook.subtitle.backgroundOpacity * 100)
			: undefined
		: Math.round(DEFAULT_CAPTION_SETTINGS.backgroundOpacity * 100);
	const lettersDefault = projectLook
		? catalogLook?.lines.maxCharsPerLine
		: DEFAULT_CAPTION_SETTINGS.maxCharsPerLine;
	const maxWordsDefault = projectLook
		? catalogLook?.lines.maxWordsPerLine
		: DEFAULT_CAPTION_SETTINGS.maxWordsPerLine;
	// The families a look may name: the nineteen of an old project, less the four with no Greek.
	const fontFamilies = projectLook ? greekFontFamilies() : TEXT_FONT_FAMILIES;
	// A font from this Mac is a name the app does not ship; a look that names one that ships has none.
	const lookFont = projectLook?.subtitle.fontFamily;
	const macFont =
		lookFont && !(TEXT_FONT_FAMILIES as readonly string[]).includes(lookFont) ? lookFont : "";

	// Documents made by the old "generate captions" flow carry caption text as
	// real annotations. They'd now render *on top of* the derived layer, so the
	// pane offers to clear them — explicitly, since they are the user's data.
	const legacyCaptionAnnotations = useMemo(
		() => (document?.annotations ?? []).filter((a) => a.annotationSource === "auto-caption"),
		[document],
	);

	const disabled = !hasDocument;
	const plate = captionPlateOf(settings);

	/** One pass of Claude over the words as they were spoken: one undo step. */
	const handleClaudeRead = async () => {
		const asked = useProjectStore.getState().document;
		if (!asked) return;
		setReading(true);
		setReadNote(null);
		setReadFailed(false);
		setSignedOut(false);
		try {
			// The words the captions are read from, on either lane.
			const placements = lanePlacements(
				resolveCaptionLane(asked, settings),
				asked.timeline.clips,
				asked.audioTracks ?? [],
				removedRawSpans(asked.timeline.clips, asked.timeline.trimRanges),
			);
			const reads: Array<{ assetId: string; result: AiEditionCaptionReadResult }> = [];
			let failure: string | null = null;
			for (const assetId of new Set(placements.map((p) => p.assetId))) {
				const transcript = asked.transcripts.find((tr) => tr.assetId === assetId);
				const words = transcript?.words.filter((word) => word.text.trim()) ?? [];
				if (words.length === 0) continue;
				const result = await nativeBridgeClient.aiEdition.readCaptions(
					words.map((word) => ({ at: insightKey(word.startSec), text: word.text })),
				);
				if (!result.success) {
					failure = result.signedOut
						? t("captions.claudeSignedOut")
						: (result.error ?? t("captions.claudeReadFailed"));
					setSignedOut(result.signedOut === true);
					break;
				}
				reads.push({ assetId, result });
			}
			// Onto the document as it is now: the user may have gone on working while Claude read,
			// or opened another project, which these answers do not belong to.
			const current = useProjectStore.getState().document;
			if (!current || current.project.id !== asked.project.id) return;
			let next = current;
			const counts = { keys: 0, emoji: 0, fixes: 0 };
			for (const { assetId, result } of reads) {
				next = withCaptionInsights(next, assetId, { keys: result.keys, emoji: result.emoji });
				const words = next.transcripts.find((tr) => tr.assetId === assetId)?.words ?? [];
				for (const fix of result.fixes) {
					const word = words.find((candidate) => insightKey(candidate.startSec) === fix.at);
					if (word && word.text !== fix.text) {
						next = setDocumentWordText(next, assetId, word.id, fix.text);
						counts.fixes += 1;
					}
				}
				counts.keys += result.keys.length;
				counts.emoji += Object.keys(result.emoji).length;
			}
			if (reads.length > 0) {
				// What Claude marked as key feeds the emphasis suggestions of a project with a look, in the
				// same undo step. They are suggestions: nothing is drawn until the user keeps them.
				// Optional: a failure here must not lose what Claude read (keys, emoji, fixes).
				if (readProjectLook(next)) {
					try {
						next = suggestCaptionEmphasis(next);
					} catch (error) {
						console.warn("[captions] emphasis suggestions failed:", error);
					}
				}
				// Asked for and found: show them, in the same undo step.
				if (counts.emoji > 0) next = patchCaptionSettings(next, { emoji: true }, frameAspect);
				await saveDocument(next, { history: true });
			}
			setReadFailed(failure !== null);
			setReadNote(failure ?? t("captions.claudeReadDone", counts));
		} catch (error) {
			setReadFailed(true);
			setReadNote(error instanceof Error ? error.message : String(error));
		} finally {
			setReading(false);
		}
	};

	const clearLegacyCaptionAnnotations = async () => {
		const doc = useProjectStore.getState().document;
		if (!doc) return;
		await saveDocument(
			{
				...doc,
				annotations: doc.annotations.filter((a) => a.annotationSource !== "auto-caption"),
			},
			{ history: true },
		);
	};

	return (
		<div
			className={`${styles.pane} ${styles.isActive}`}
			style={{ minHeight: 0, display: "flex", flexDirection: "column" }}
		>
			<header
				className={styles.paneHead}
				style={{
					position: "relative",
					flexShrink: 0,
				}}
			>
				<span style={{ display: "inline-flex", alignItems: "center", color: "var(--muted)" }}>
					<CaptionsIcon size={14} />
				</span>
				<h2>{t("facets.captions")}</h2>
				{/* Its own provider, like `Toggle`: the pane renders without the app's root one in the
				    tests. */}
				{onClose ? (
					<TooltipProvider>
						<Tooltip content={tc("actions.close")}>
							<button
								type="button"
								className={styles.iconBtn}
								style={{ marginLeft: "auto" }}
								aria-label={tc("actions.close")}
								onClick={onClose}
							>
								<X size={14} />
							</button>
						</Tooltip>
					</TooltipProvider>
				) : null}
			</header>
			<div
				className={styles.paneBody}
				style={{
					padding: "8px 0 16px",
					minHeight: 0,
					flex: "1 1 auto",
					overflowY: "auto",
					overflowX: "hidden",
					scrollbarWidth: "thin",
					scrollbarColor: "var(--border) transparent",
				}}
			>
				{/* The lines first, then the script that spells them: what the captions SAY comes before
				    how they look. Its own section, so that the playhead it follows re-renders it and
				    not this pane. */}
				{hasDocument ? (
					<>
						<CaptionLinesSection
							settings={settings}
							hasTranscript={hasTranscript}
							busyAssetIds={busyAssetIds}
							onSeek={onSeek}
						/>
						{/* The larger Whisper model: its own row under the script box (not inside the
						    section, which re-renders with the playhead). */}
						<TranscriptionModelToggle />
					</>
				) : null}

				<div className={styles.paneRow}>
					<span className={styles.label}>{t("captions.show")}</span>
					<Toggle
						ariaLabel={t("captions.show")}
						checked={settings.enabled}
						disabled={disabled || !hasTranscript}
						onChange={(next) => void set({ enabled: next })}
					/>
				</div>

				{!hasTranscript ? (
					<div
						style={{
							margin: "0 var(--sp-4) 12px",
							padding: "14px",
							border: "1px dashed var(--border-hi)",
							borderRadius: 10,
							background: "var(--surface-2)",
							display: "flex",
							flexDirection: "column",
							gap: 10,
						}}
					>
						<p style={{ margin: 0, font: "400 12px/1.5 var(--font-body)", color: "var(--muted)" }}>
							{silentMedia ? te("mediaStage.noAudioTrackHint") : t("captions.noTranscript")}
						</p>
						{engineError ? (
							<p
								style={{
									margin: 0,
									font: "400 11.5px/1.5 var(--font-body)",
									color: "var(--danger)",
								}}
							>
								{engineError}
							</p>
						) : null}
						{/* No transcribe button here. This pane is reached from the transcript
						    tab, whose empty state carries the one gate — and two buttons for
						    one background pass is what made people believe captions were
						    transcribed separately from the transcript (issue #560). What is
						    worth saying here is whether a run is already going. */}
						{isTranscribing ? (
							<p
								style={{
									margin: 0,
									display: "inline-flex",
									alignItems: "center",
									gap: 6,
									font: "400 12px/1.5 var(--font-body)",
									color: "var(--muted)",
								}}
							>
								<Loader2 size={14} className="animate-spin" />
								{busyLabel ?? t("transcript.transcribing")}
							</p>
						) : null}
					</div>
				) : (
					<p
						style={{
							margin: "0 var(--sp-4) 12px",
							font: "400 11.5px/1.5 var(--font-body)",
							color: "var(--muted)",
						}}
					>
						{/* The cue count is only meaningful while the layer is on — deriving
						    cues short-circuits when it's off, so a "0 lines" reading there
						    would say the transcript is empty when it isn't. While a
						    regeneration is in flight the phase label matters more than the
						    count of cues about to be replaced. */}
						{busyLabel ??
							(settings.enabled
								? t("captions.derivedFromTranscript", { count: cues.length })
								: t("captions.hiddenHint"))}
					</p>
				)}

				{legacyCaptionAnnotations.length > 0 ? (
					<div
						style={{
							margin: "0 var(--sp-4) 12px",
							padding: "12px 14px",
							border: "1px solid var(--border)",
							borderRadius: 10,
							background: "var(--surface-2)",
							display: "flex",
							flexDirection: "column",
							gap: 8,
						}}
					>
						<p style={{ margin: 0, font: "400 11.5px/1.5 var(--font-body)", color: "var(--fg-2)" }}>
							{t("captions.legacyAnnotations", { count: legacyCaptionAnnotations.length })}
						</p>
						<button
							type="button"
							className={`${styles.btn} ${styles.btnSecondary}`}
							onClick={() => void clearLegacyCaptionAnnotations()}
						>
							<Trash2 size={13} />
							{t("captions.removeLegacyAnnotations")}
						</button>
					</div>
				) : null}

				{/* ── Look ───────────────────────────────────────────────── */}
				{/* The one look that dresses the subtitles of the video: chosen here, and nowhere else.
				    Tuning anything below changes the look's copy on this project, not the look. */}
				<LooksSection
					projectLook={projectLook}
					legacyStyle={captionStyleOf(settings)}
					hasDocument={hasDocument}
					onChoose={(look) => void chooseLook(look)}
					onApplyToGraphics={() => void applyToGraphics()}
				/>
				<MotionSection />
				<HooksSection onSeek={onSeek} />
				<EmphasisSection />
				<GraphicsSection onSeek={onSeek} />
				{/* What Claude adds to the captions, and the two guards, under the looks. */}
				<div
					style={{
						margin: "0 var(--sp-4) 12px",
						display: "flex",
						flexDirection: "column",
						gap: 10,
					}}
				>
					<button
						type="button"
						disabled={disabled || !hasTranscript || reading}
						onClick={() => void handleClaudeRead()}
						style={{
							...selectStyle,
							display: "inline-flex",
							alignItems: "center",
							justifyContent: "center",
							gap: 6,
						}}
					>
						{reading ? <Loader2 size={14} className="animate-spin" /> : null}
						{reading ? t("captions.claudeReading") : t("captions.claudeRead")}
					</button>
					{readNote ? (
						<p
							style={{
								margin: 0,
								font: "400 11.5px/1.5 var(--font-body)",
								color: readFailed ? "var(--danger)" : "var(--muted)",
							}}
						>
							{readNote}
						</p>
					) : null}
					{signedOut ? (
						<button
							type="button"
							onClick={() => void window.electronAPI.claudeSignIn?.()}
							style={{
								...selectStyle,
								display: "inline-flex",
								alignItems: "center",
								justifyContent: "center",
							}}
						>
							{t("captions.claudeSignIn")}
						</button>
					) : null}
					<div
						style={{
							display: "flex",
							alignItems: "center",
							justifyContent: "space-between",
							gap: 8,
						}}
					>
						<span className={styles.fieldLabel}>{t("captions.emoji")}</span>
						<Toggle
							ariaLabel={t("captions.emoji")}
							checked={settings.emoji}
							disabled={disabled}
							onChange={(emoji) => void set({ emoji })}
						/>
					</div>
					<div
						style={{
							display: "flex",
							alignItems: "center",
							justifyContent: "space-between",
							gap: 8,
						}}
					>
						<span className={styles.fieldLabel}>{t("captions.avoidFace")}</span>
						<Toggle
							ariaLabel={t("captions.avoidFace")}
							checked={settings.avoidFace}
							disabled={disabled}
							onChange={(avoidFace) => void set({ avoidFace })}
						/>
					</div>
				</div>

				{/* ── Customise ─────────────────────────────────────────── */}
				{/* The detailed look controls, folded behind the named styles above: still one
				    click away, never the first thing to read. */}
				<details>
					<summary className={styles.sectionLabel} style={{ cursor: "pointer" }}>
						{t("captions.customize")}
					</summary>
					<div className={styles.sectionLabel}>{t("captions.text")}</div>
					<div className={`${styles.field} ${styles.fieldStack}`}>
						<span className={styles.fieldLabel}>{t("captions.font")}</span>
						{/* Only the families the compositor ships, and on a project with a look only the ones
						    with Greek: any other name would draw a fallback. A font from this Mac is typed
						    below. Each button is a specimen, in the face it picks. */}
						<ChoiceRow<string>
							label={t("captions.font")}
							columns={2}
							options={fontFamilies.map((font) => ({
								value: font,
								label: font,
								icon: <span style={{ fontFamily: font }}>{font}</span>,
								// The specimen already spells the name.
								title: null,
							}))}
							value={settings.fontFamily}
							disabled={disabled}
							onChange={(fontFamily) => void set({ fontFamily })}
						/>
					</div>
					{projectLook ? (
						<div className={`${styles.field} ${styles.fieldStack}`}>
							<span className={styles.fieldLabel}>{t("captions.looks.macFont")}</span>
							{/* Only writes the name. Whether the machine has it, and what is drawn if not, is the
							    Look block's note, which follows the look's font. */}
							<MacFontField
								label={t("captions.looks.macFont")}
								value={macFont}
								current={projectLook.subtitle.fontFamily}
								disabled={disabled}
								onApply={(fontFamily) => void set({ fontFamily })}
							/>
						</div>
					) : null}
					<div className={styles.paneRow}>
						<span className={styles.label}>{t("captions.bold")}</span>
						<Toggle
							checked={settings.fontWeight === "bold"}
							disabled={disabled}
							onChange={(next) => void set({ fontWeight: next ? "bold" : "normal" })}
						/>
					</div>
					<div className={styles.sliderGrid}>
						<SliderCell
							label={t("captions.fontSize")}
							value={settings.fontSize}
							min={CAPTION_FONT_SIZE_MIN}
							max={CAPTION_FONT_SIZE_MAX}
							defaultValue={fontSizeDefault}
							suffix="px"
							disabled={disabled}
							onChange={(v) => setLive({ fontSize: v })}
							onCommit={() => void commit()}
						/>
					</div>
					<div className={styles.paneRow}>
						<span className={styles.label}>{t("captions.allCaps")}</span>
						<Toggle
							checked={settings.textCase === "upper"}
							disabled={disabled}
							onChange={(next) => void set({ textCase: next ? "upper" : "as-spoken" })}
						/>
					</div>
					{settings.activeWordColor ? (
						<div className={styles.paneRow}>
							<span className={styles.label}>{t("captions.activeWordColor")}</span>
							<TextColorField
								label={t("captions.activeWordColor")}
								value={settings.activeWordColor}
								plate="transparent"
								disabled={disabled}
								onChange={(activeWordColor) => setLive({ activeWordColor })}
								onCommit={() => void commit()}
							/>
						</div>
					) : null}
					{settings.emphasis !== "none" ? (
						<div className={styles.paneRow}>
							<span className={styles.label}>{t("captions.emphasisColor")}</span>
							<TextColorField
								label={t("captions.emphasisColor")}
								value={settings.emphasisColor}
								plate="transparent"
								disabled={disabled}
								onChange={(emphasisColor) => setLive({ emphasisColor })}
								onCommit={() => void commit()}
							/>
						</div>
					) : null}
					<div className={styles.paneRow}>
						<span className={styles.label}>{t("captions.textColor")}</span>
						<TextColorField
							label={t("captions.textColor")}
							value={settings.color}
							plate={captionTextPlate(settings, projectLook !== null)}
							disabled={disabled}
							onChange={(color) => setLive({ color })}
							onCommit={() => void commit()}
						/>
					</div>
					<EmphasisCustomize />

					{/* ── Background ─────────────────────────────────────────── */}
					{/* Named plates, like the annotation pane's: the plate choice alone turns it on
				    or off, and choosing one moves text that would vanish on it. An older free
				    colour stays shown while the project carries it. */}
					<div className={styles.sectionLabel}>{t("captions.background")}</div>
					<div style={{ margin: "0 var(--sp-4) 10px" }}>
						<ChoiceRow<CaptionPlate | "custom">
							label={t("captions.background")}
							disabled={disabled}
							options={[
								{ value: "none", label: t("textPlate.none") },
								{ value: "dark", label: t("textPlate.dark") },
								{ value: "light", label: t("textPlate.light") },
								...(plate === "custom"
									? [{ value: "custom" as const, label: t("textPlate.custom") }]
									: []),
							]}
							value={plate}
							onChange={(next) => {
								if (next !== "custom") void set(captionPlatePatch(settings, next));
							}}
						/>
					</div>
					{settings.backgroundEnabled ? (
						<div className={styles.sliderGrid}>
							<SliderCell
								label={t("captions.backgroundOpacity")}
								value={Math.round(settings.backgroundOpacity * 100)}
								min={CAPTION_PLATE_OPACITY_MIN * 100}
								max={CAPTION_PLATE_OPACITY_MAX * 100}
								defaultValue={plateOpacityDefault}
								suffix="%"
								disabled={disabled}
								onChange={(v) => setLive({ backgroundOpacity: v / 100 })}
								onCommit={() => void commit()}
							/>
						</div>
					) : null}
				</details>

				{/* ── Placement ──────────────────────────────────────────── */}
				{/* One control per axis, each naming the edge it measures from. The old pane
				    had four that overlapped: a band width nothing drew, an offset measured
				    against that invisible band, and a text alignment fighting the offset for
				    the same visual outcome. */}
				<div className={styles.sectionLabel}>{t("captions.position")}</div>
				{/* A preview guide, not a setting: session state, drawn over the preview only and
				    only on a portrait frame. */}
				<div className={styles.paneRow}>
					<span className={styles.label}>{t("captions.safeFrame")}</span>
					<Toggle
						ariaLabel={t("captions.safeFrame")}
						tooltip={t("captions.safeFrameHint")}
						checked={safeFrame}
						disabled={disabled || frameAspect >= CAPTION_LANDSCAPE_ASPECT}
						onChange={setSafeFrame}
					/>
				</div>
				{/* Same 3-column picker as the camera position, minus the middle row: a
				    caption is anchored to the top or bottom edge, never the centre. */}
				<div style={{ padding: "0 var(--sp-4) 12px" }}>
					<ChoiceRow<string>
						label={t("captions.position")}
						columns={3}
						options={CAPTION_ANCHORS.map(([v, h]) => ({
							value: `${v}-${h}`,
							label: t(CAPTION_ANCHOR_KEYS[`${v}-${h}`]),
							icon: captionAnchorIcon(v, h),
						}))}
						value={`${anchorV}-${anchorH}`}
						disabled={disabled}
						onChange={(key) => {
							const [nextV, nextH] = key.split("-") as [CaptionAnchorV, CaptionAnchorH];
							void set({ anchorV: nextV, anchorH: nextH });
						}}
					/>
				</div>
				<div className={styles.sliderGrid}>
					<SliderCell
						label={
							anchorV === "bottom"
								? t("captions.distanceFromBottom")
								: t("captions.distanceFromTop")
						}
						value={insetY}
						min={insetYMin}
						max={CAPTION_INSET_Y_MAX}
						defaultValue={insetYDefault}
						step={0.5}
						decimals={1}
						suffix="%"
						disabled={disabled}
						onChange={(v) => setLive({ insetY: v })}
						onCommit={() => void commit()}
					/>
				</div>

				{/* Centre has no edge to measure from, so the control is ABSENT rather than
				    disabled — a dead slider reads as a bug. */}
				{anchorH === "center" ? null : (
					<div className={styles.sliderGrid}>
						<SliderCell
							label={
								anchorH === "left"
									? t("captions.distanceFromLeft")
									: t("captions.distanceFromRight")
							}
							value={insetX}
							min={0}
							max={CAPTION_INSET_X_MAX}
							defaultValue={insetXDefault}
							step={0.5}
							decimals={1}
							suffix="%"
							disabled={disabled}
							onChange={(v) => setLive({ insetX: v })}
							onCommit={() => void commit()}
						/>
					</div>
				)}

				{/* ── Line length ────────────────────────────────────────── */}
				{/* The line rules. Changing one of the three new ones is what moves a project made
				    before them onto the new rules (`lineRules: "plugin"`); the two word counts are the
				    old rules' own and change nothing about which are in force. The minimum is the old
				    grouping's only: the line engine does not read it, so it is not offered there. */}
				<div className={styles.sectionLabel}>{t("captions.lineLength")}</div>
				<div className={styles.sliderGrid}>
					<SliderCell
						label={t("captions.lettersPerLine")}
						value={settings.maxCharsPerLine}
						min={CAPTION_MAX_CHARS_PER_LINE_MIN}
						max={CAPTION_MAX_CHARS_PER_LINE_MAX}
						defaultValue={lettersDefault}
						showValue
						disabled={disabled}
						onChange={(v) => setLive({ maxCharsPerLine: v, lineRules: "plugin" })}
						onCommit={() => void commit()}
					/>
					{captionUsesLineEngine(settings) ? null : (
						<SliderCell
							label={t("captions.minWords")}
							value={settings.minWordsPerLine}
							min={CAPTION_WORDS_PER_LINE_MIN}
							max={CAPTION_WORDS_PER_LINE_MAX}
							defaultValue={DEFAULT_CAPTION_SETTINGS.minWordsPerLine}
							showValue
							disabled={disabled}
							onChange={(v) => setLive({ minWordsPerLine: Math.min(v, settings.maxWordsPerLine) })}
							onCommit={() => void commit()}
						/>
					)}
					<SliderCell
						label={t("captions.maxWords")}
						value={settings.maxWordsPerLine}
						min={CAPTION_WORDS_PER_LINE_MIN}
						max={CAPTION_WORDS_PER_LINE_MAX}
						defaultValue={maxWordsDefault}
						showValue
						disabled={disabled}
						onChange={(v) =>
							// The line engine reads only the maximum, and its minimum has no slider: a stored
							// minimum of 2 must not stop the maximum at 2 ("one word per line").
							setLive({
								maxWordsPerLine: captionUsesLineEngine(settings)
									? v
									: Math.max(v, settings.minWordsPerLine),
							})
						}
						onCommit={() => void commit()}
					/>
				</div>
				<div className={styles.paneRow}>
					<span className={styles.label}>{t("captions.keepPunctuation")}</span>
					<PunctuationField
						label={t("captions.keepPunctuation")}
						value={settings.keepPunctuation}
						disabled={disabled}
						onApply={(keepPunctuation) => void set({ keepPunctuation, lineRules: "plugin" })}
					/>
				</div>
				<div className={styles.paneRow}>
					<span className={styles.label}>{t("captions.breakAtPunctuation")}</span>
					<Toggle
						ariaLabel={t("captions.breakAtPunctuation")}
						checked={settings.breakAtPunctuation}
						disabled={disabled}
						onChange={(breakAtPunctuation) => void set({ breakAtPunctuation, lineRules: "plugin" })}
					/>
				</div>
			</div>
		</div>
	);
}

/**
 * The punctuation marks a line keeps on screen: a short text field. What is typed is applied when the
 * field is left or on Enter, trimmed and not otherwise checked, and only when it is not what the
 * project already says (tabbing through the field must not move a project onto the new rules, or put
 * an undo step on the stack). The text follows the project when it changes underneath, as an undo does.
 */
function PunctuationField({
	label,
	value,
	disabled,
	onApply,
}: {
	label: string;
	value: string;
	disabled: boolean;
	onApply: (next: string) => void;
}) {
	const [draft, setDraft] = useState(value);
	// What the project says as far as this field knows: set the moment a text is applied, so that the
	// blur that follows Enter finds nothing new, before the saved document has come back in `value`.
	const applied = useRef(value);
	useEffect(() => {
		applied.current = value;
		setDraft(value);
	}, [value]);
	const apply = () => {
		const next = draft.trim();
		setDraft(next);
		if (next === applied.current) return;
		applied.current = next;
		onApply(next);
	};
	return (
		<input
			type="text"
			value={draft}
			disabled={disabled}
			aria-label={label}
			spellCheck={false}
			autoComplete="off"
			onChange={(event) => setDraft(event.target.value)}
			onBlur={apply}
			onKeyDown={(event) => {
				if (event.key === "Enter") apply();
			}}
			style={{ ...selectStyle, minWidth: 0, width: 96, textAlign: "center", cursor: "text" }}
		/>
	);
}

/**
 * A font installed on this Mac, by name: a text field on a project with a look. The same apply
 * rule as the punctuation field: what is typed is applied when the field is left or on Enter,
 * trimmed, 1 to 80 characters, and only when it is not the font the look already has (tabbing
 * through the field must not put an undo step on the stack). A name that is a family the app ships,
 * in any case, is written as the app spells it. An empty field applies nothing and shows what the
 * look has again, and so does the look's own font typed again (in any case): the field shows a font
 * from the Mac, so a shipped one leaves it empty. A font with no Greek is refused with a note: no
 * look may name one. It carries no style of its own: it sits in a `.field`, whose one field look
 * (and focus border) the stylesheet owns. The text follows the look when it changes underneath, as
 * an undo does. What a name may be is `lookFontName`'s rule, the same one the `fontFamily` argument
 * of setCaptionSettings follows.
 *
 * It only writes the name. Whether the machine has the font is asked of `useInstalledFonts` by the
 * Look block, from the look's font name, and its note says what is drawn in its place.
 */
function MacFontField({
	label,
	value,
	current,
	disabled,
	onApply,
}: {
	label: string;
	/** What the field shows: the look's font when it is one from the Mac, else empty. */
	value: string;
	/** The look's font, whatever it is. */
	current: string;
	disabled: boolean;
	onApply: (next: string) => void;
}) {
	const t = useScopedT("settings");
	const noteId = useId();
	const [draft, setDraft] = useState(value);
	// The name last refused, shown until the look's font changes or the next thing is typed.
	const [refused, setRefused] = useState<string | null>(null);
	// biome-ignore lint/correctness/useExhaustiveDependencies: `value` and `current` are the triggers, not reads: the text follows the look.
	useEffect(() => {
		setDraft(value);
		setRefused(null);
	}, [value, current]);
	const apply = () => {
		const typed = lookFontName(draft);
		if ("refusal" in typed) {
			// An empty field applies nothing; a font with no Greek is refused with a note.
			if (typed.refusal === "noGreek") setRefused(typed.name);
			setDraft(value);
			return;
		}
		setRefused(null);
		if (typed.name === current) {
			// Not a change: the look already has it. The field shows a font from the Mac (empty for a
			// shipped one), so it goes back to that, whatever case was typed.
			setDraft(value);
			return;
		}
		setDraft(typed.name);
		onApply(typed.name);
	};
	return (
		<>
			<input
				type="text"
				value={draft}
				disabled={disabled}
				aria-label={label}
				aria-describedby={refused ? noteId : undefined}
				maxLength={LOOK_FONT_NAME_MAX}
				spellCheck={false}
				autoComplete="off"
				onChange={(event) => {
					setDraft(event.target.value);
					setRefused(null);
				}}
				onBlur={apply}
				onKeyDown={(event) => {
					if (event.key === "Enter") apply();
				}}
			/>
			{refused ? (
				<p
					id={noteId}
					style={{ margin: 0, font: "400 11.5px/1.5 var(--font-body)", color: "var(--warn)" }}
				>
					{t("captions.looks.macFontNoGreek", { font: refused })}
				</p>
			) : null}
		</>
	);
}

const selectStyle: React.CSSProperties = {
	height: 32,
	padding: "0 10px",
	borderRadius: 8,
	border: "1px solid var(--border)",
	background: "var(--surface-2)",
	color: "var(--fg)",
	font: "500 12.5px var(--font-body)",
	minWidth: 120,
	cursor: "pointer",
};
