// The Look block of the Captions pane: the one look that dresses the subtitles of a video.
//
// A look is chosen here and nowhere else: the five that ship, then the owner's own (`looks.json`),
// each a tile that draws a specimen of itself in DOM (its font, colour, case and plate, on a dark
// frame), so one path serves a look that ships and one the owner saved. A click puts the look on the
// project (`onChoose`); what the pane does with it, and the one undo step, are `useCaptions().chooseLook`.
//
// What else lives here, because it is about the look and has to be seen without opening Customize:
//   - the note of an old project (a style from before looks existed): "Choose a look", and the name
//     of its old style unless that is the untouched default;
//   - the note of a look whose font the machine cannot draw. It asks `useInstalledFonts` and nothing
//     else (the compositor, not this pane, knows what it can draw), so a family the app ships is never
//     asked about; and
//   - "Save as my look": the project's look, copied under the owner's name; and
//   - "Apply look to graphics": the titles, PiPs, arrows and keycaps already on the timeline take it.

import { Paintbrush, X } from "lucide-react";
import { type CSSProperties, useEffect, useState } from "react";
import { useScopedT } from "@/contexts/I18nContext";
import type { CaptionStyleId } from "@/lib/ai-edition/captions/settings";
import { BUILT_IN_LOOKS } from "@/lib/ai-edition/looks/catalog";
import type { Look } from "@/lib/ai-edition/looks/model";
import { useMyLooks } from "@/lib/ai-edition/looks/useMyLooks";
import { useInstalledFonts } from "@/native/hooks/useInstalledFonts";
import shell from "../NewEditorShell.module.css";
import styles from "./LooksSection.module.css";

/**
 * A specimen is the look's size on a 1080-high frame, scaled down to fit a tile. A tile of a 300 px
 * pane (the narrowest the inspector is) holds 114 px of text: at this scale the widest built-in line,
 * Filmareto's "YOUR NEXT VIDEO" in Geologica Black (39 px), is about 109 px. A wider own look is
 * clipped with an ellipsis (`.specimen`), never allowed to widen its column.
 */
const SPECIMEN_SCALE = 0.3;

/** The old style of a project that never chose one. */
const DEFAULT_OLD_STYLE: CaptionStyleId = "classic";

/** A font family as a CSS string: quoted, and with nothing in it that could end the quote. */
const cssFamily = (family: string): string => `"${family.replace(/["\\]/g, "")}"`;

/** The sample line, drawn the way the look draws its subtitle. */
function specimenStyle(look: Look): CSSProperties {
	const { subtitle } = look;
	const size = Math.round(subtitle.fontSize * SPECIMEN_SCALE * 10) / 10;
	const plate = subtitle.fx?.linePlate;
	const style: CSSProperties = {
		fontFamily: `${cssFamily(subtitle.fontFamily)}, ${cssFamily(subtitle.fontFallback)}, sans-serif`,
		fontWeight: subtitle.fontWeight === "bold" ? 700 : 400,
		fontSize: size,
		color: subtitle.color,
		textTransform: subtitle.textCase === "upper" ? "uppercase" : "none",
	};
	if (plate) {
		// The pill that hugs the line, in em of the font size, as the compositor reads it.
		style.backgroundColor = plate.color;
		style.borderRadius = `${plate.radiusEm}em`;
		style.padding = `${plate.padYEm}em ${plate.padXEm}em`;
	} else {
		if (subtitle.backgroundEnabled) {
			// The plate's own opacity, not the letters': the colour is mixed down, the element is not faded.
			const share = Math.round(subtitle.backgroundOpacity * 100);
			style.backgroundColor = `color-mix(in srgb, ${subtitle.backgroundColor} ${share}%, transparent)`;
			style.padding = "0.2em 0.4em";
		}
		if (subtitle.strokeEm > 0) {
			style.WebkitTextStroke = `${Math.round(subtitle.strokeEm * size * 100) / 100}px ${subtitle.strokeColor}`;
			style.paintOrder = "stroke fill";
		}
		if (subtitle.shadow) style.textShadow = "0 1px 3px rgba(0, 0, 0, 0.6)";
	}
	return style;
}

function LookTile({
	look,
	sample,
	pressed,
	disabled,
	onPick,
	deleteLabel,
	onDelete,
}: {
	look: Look;
	sample: string;
	pressed: boolean;
	disabled: boolean;
	onPick: () => void;
	/** Only an own look has one. */
	deleteLabel?: string;
	onDelete?: () => void;
}) {
	return (
		<div className={styles.cell}>
			<button
				type="button"
				className={styles.tile}
				aria-pressed={pressed}
				disabled={disabled}
				onClick={onPick}
			>
				<span className={styles.ground} aria-hidden="true">
					<span className={styles.specimen} style={specimenStyle(look)}>
						{sample}
					</span>
				</span>
				{look.name}
			</button>
			{onDelete ? (
				<button
					type="button"
					className={styles.delete}
					aria-label={deleteLabel}
					disabled={disabled}
					onClick={onDelete}
				>
					<X size={12} aria-hidden="true" />
				</button>
			) : null}
		</div>
	);
}

export function LooksSection({
	projectLook,
	legacyStyle,
	hasDocument,
	onChoose,
	onApplyToGraphics,
}: {
	/** The look the project carries, as stored (`readProjectLook`), or null for an old project. */
	projectLook: Look | null;
	/** The old style the stored settings match exactly, or null once anything was tuned. */
	legacyStyle: CaptionStyleId | null;
	hasDocument: boolean;
	onChoose: (look: Look) => void;
	onApplyToGraphics: () => void;
}) {
	const t = useScopedT("settings");
	const myLooks = useMyLooks();
	const fonts = useInstalledFonts();
	const [name, setName] = useState("");

	const font = projectLook?.subtitle.fontFamily;
	const { ask, isInstalled } = fonts;
	useEffect(() => {
		if (font) ask(font);
	}, [font, ask]);
	const fontMissing = projectLook !== null && !isInstalled(projectLook.subtitle.fontFamily);

	const sample = t("captions.sample");
	const disabled = !hasDocument;
	const typed = name.trim();

	return (
		<>
			<div className={shell.sectionLabel}>{t("captions.looks.title")}</div>
			<div className={styles.section}>
				{projectLook === null ? (
					<>
						{/* A project that never chose a style has none to name: `classic` is the untouched
						    default (the same test as `withDefaultLookForEdit`). Any other style, or one that
						    was tuned, is named. */}
						{legacyStyle === DEFAULT_OLD_STYLE ? null : (
							<p className={styles.note}>
								{legacyStyle
									? t("captions.looks.oldStyle", { name: t(`captions.styles.${legacyStyle}`) })
									: t("captions.looks.oldStyleCustom")}
							</p>
						)}
						<p className={styles.note}>{t("captions.looks.choose")}</p>
					</>
				) : null}

				<div role="group" aria-label={t("captions.looks.choose")} className={styles.group}>
					{BUILT_IN_LOOKS.map((look) => (
						<LookTile
							key={look.id}
							look={look}
							sample={sample}
							pressed={projectLook?.id === look.id}
							disabled={disabled}
							onPick={() => onChoose(look)}
						/>
					))}
				</div>

				{/* Beside the tiles, not inside Customize: it is about the look, and it must be seen. */}
				{projectLook && fontMissing ? (
					<p className={`${styles.note} ${styles.warn}`}>
						{t("captions.looks.fontMissing", {
							font: projectLook.subtitle.fontFamily,
							fallback: projectLook.subtitle.fontFallback,
						})}
					</p>
				) : null}

				{myLooks.looks.length > 0 ? (
					<>
						<div className={styles.subLabel}>{t("captions.looks.mine")}</div>
						<div role="group" aria-label={t("captions.looks.mine")} className={styles.group}>
							{myLooks.looks.map((look) => (
								<LookTile
									key={look.id}
									look={look}
									sample={sample}
									pressed={projectLook?.id === look.id}
									disabled={disabled}
									onPick={() => onChoose(look)}
									deleteLabel={t("captions.looks.delete", { name: look.name })}
									onDelete={() => void myLooks.remove(look.id)}
								/>
							))}
						</div>
					</>
				) : null}

				{projectLook ? (
					<div className={styles.apply}>
						<button
							type="button"
							className={`${shell.btn} ${shell.btnSecondary}`}
							disabled={disabled}
							onClick={onApplyToGraphics}
						>
							<Paintbrush size={14} aria-hidden="true" />
							{t("captions.looks.applyToGraphics")}
						</button>
						<p className={styles.note}>{t("captions.looks.applyHint")}</p>
					</div>
				) : null}

				<form
					className={styles.saveRow}
					onSubmit={(event) => {
						event.preventDefault();
						if (!projectLook || !typed) return;
						setName("");
						void myLooks.saveFrom(projectLook, typed);
					}}
				>
					<input
						className={styles.name}
						value={name}
						disabled={disabled}
						onChange={(event) => setName(event.target.value)}
						placeholder={t("captions.looks.namePlaceholder")}
						aria-label={t("captions.looks.namePlaceholder")}
					/>
					<button
						type="submit"
						className={`${shell.btn} ${shell.btnSecondary}`}
						disabled={disabled || !projectLook || !typed}
						title={projectLook ? undefined : t("captions.looks.chooseFirst")}
					>
						{t("captions.looks.saveAs")}
					</button>
				</form>
				{myLooks.error ? (
					<p className={`${styles.note} ${styles.warn}`}>{t("captions.looks.saveFailed")}</p>
				) : null}
			</div>
		</>
	);
}
