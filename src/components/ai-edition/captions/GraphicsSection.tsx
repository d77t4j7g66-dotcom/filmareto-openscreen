// The Graphics block of the Captions pane: the text of each graphic, edited where the owner already
// works (the list menu chooses and removes; the words themselves are chosen there).
//
//   - one row per entry in time order: the kind, its time (a button that seeks there), the fields
//     of its kind as text inputs, for a Steps list one input per row, and the buttons that remove
//     the row, the picture or the graphic;
//   - every write is ONE `applyEdit` (the pane's queue: one undo step) that calls the op the list
//     calls, so what the field saves is what the menu would have saved;
//   - the ops THROW `GraphicError` when they refuse: the edit catches it, the message is said under
//     the input (and toasted, like the list's), and the document is left as it was;
//   - below the rows, one note per overlap (`findCollisions` over the boxes of every graphic).

import { ImageOff, ImagePlus, Trash2, X } from "lucide-react";
import { type KeyboardEvent, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { useScopedT } from "@/contexts/I18nContext";
import {
	deriveCaptionAndGraphicLayers,
	getCaptionSettings,
	getCaptionTranslations,
} from "@/lib/ai-edition/captions";
import {
	emphasisBoxes,
	findCollisions,
	freeBoxes,
	graphicBoxes,
} from "@/lib/ai-edition/captions/graphics/boxes";
import { graphicIcon } from "@/lib/ai-edition/captions/graphics/choices";
import { fileToImageDataUrl, ImageError } from "@/lib/ai-edition/captions/graphics/image";
import {
	GRAPHIC_FIELDS,
	graphicLabelKey,
	REQUIRED_GRAPHIC_FIELD,
} from "@/lib/ai-edition/captions/graphics/kinds";
import {
	type GraphicEntry,
	graphicKindOf,
	readGraphics,
} from "@/lib/ai-edition/captions/graphics/model";
import {
	GraphicError,
	removeSpeechGraphic,
	removeStepsRow,
	setGraphicFields,
	setStepsRowText,
} from "@/lib/ai-edition/captions/graphics/ops";
import { resolveAspectRatioValue } from "@/lib/ai-edition/document/outputFormat";
import { readProjectLook } from "@/lib/ai-edition/looks/read";
import type { AxcutDocument } from "@/lib/ai-edition/schema";
import { getEditorSettings } from "@/lib/ai-edition/store/editorSettings";
import { useProjectStore } from "@/lib/ai-edition/store/projectStore";
import shell from "../NewEditorShell.module.css";
import { formatTime } from "./CaptionLinesList";
import { applyEdit, type CaptionEdit } from "./captionEdits";
import styles from "./GraphicsSection.module.css";

/** How many overlap notes the block lists. */
const OVERLAPS_SHOWN = 5;

interface Listed {
	assetId: string;
	entry: GraphicEntry;
	/** On the ruler, ms; null when no clip plays it (source seconds are not ruler time). */
	startMs: number | null;
}

/**
 * The entries of every transcript in time order, with where each starts on the ruler. An entry no
 * clip plays has no ruler time: it has no time button and comes last.
 */
function listEntries(document: AxcutDocument, starts: ReadonlyMap<string, number>): Listed[] {
	const listed: Listed[] = [];
	for (const transcript of document.transcripts) {
		for (const entry of readGraphics(transcript)) {
			const startMs = starts.get(`${transcript.assetId}/${entry.id}`) ?? null;
			listed.push({ assetId: transcript.assetId, entry, startMs });
		}
	}
	return listed.sort((a, b) => {
		if (a.startMs === null || b.startMs === null) {
			return a.startMs === b.startMs ? 0 : a.startMs === null ? 1 : -1;
		}
		return a.startMs - b.startMs;
	});
}

/** A text input that edits a copy and saves it on blur or Enter; Esc gives the old text back. */
function GraphicInput({
	label,
	ariaLabel,
	value,
	invalid,
	onSave,
}: {
	label: string;
	ariaLabel: string;
	value: string;
	invalid: boolean;
	onSave: (text: string) => Promise<void>;
}) {
	const [draft, setDraft] = useState<string | null>(null);
	// Esc leaves the field: the blur that follows must not save what was thrown away.
	const cancelled = useRef(false);
	const commit = () => {
		if (cancelled.current) {
			cancelled.current = false;
			return;
		}
		if (draft === null) return;
		if (draft.trim() === value) {
			setDraft(null);
			return;
		}
		void onSave(draft).then(() => setDraft(null));
	};
	const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
		if (event.key === "Enter") {
			event.preventDefault();
			commit();
		} else if (event.key === "Escape") {
			cancelled.current = true;
			setDraft(null);
		}
	};
	return (
		<label className={styles.field}>
			<span className={styles.fieldLabel}>{label}</span>
			<input
				type="text"
				className={styles.input}
				aria-label={ariaLabel}
				value={draft ?? value}
				aria-invalid={invalid || undefined}
				onChange={(event) => {
					cancelled.current = false;
					setDraft(event.target.value);
				}}
				onBlur={commit}
				onKeyDown={onKeyDown}
			/>
		</label>
	);
}

export function GraphicsSection({ onSeek }: { onSeek?: (sec: number) => void } = {}) {
	const t = useScopedT("settings");
	const document = useProjectStore((s) => s.document);
	const setCurrentTime = useProjectStore((s) => s.setCurrentTime);
	// What was refused, by input: said under it until the next edit of it lands.
	const [errors, setErrors] = useState<Record<string, string>>({});
	const files = useRef(new Map<string, HTMLInputElement>());

	const look = useMemo(() => (document ? readProjectLook(document) : null), [document]);
	const aspect = document
		? resolveAspectRatioValue(document, getEditorSettings(document).aspectRatio)
		: null;

	const model = useMemo(() => {
		if (!document || !look || aspect === null) return null;
		const settings = getCaptionSettings(document, aspect);
		const layers = deriveCaptionAndGraphicLayers(
			document,
			settings,
			getCaptionTranslations(document),
		);
		const starts = new Map<string, number>();
		for (const piece of layers.graphics.pieces) {
			const key = `${piece.block.assetId}/${piece.block.entryId}`;
			const known = starts.get(key);
			if (known === undefined || piece.startMs < known) starts.set(key, piece.startMs);
		}
		const boxes = [
			...graphicBoxes({ pieces: layers.graphics.pieces, look, aspectValue: aspect, settings }),
			...emphasisBoxes({ pieces: layers.pieces, look, aspectValue: aspect, settings }),
			...freeBoxes(document),
		];
		// The first moment each pair of entries overlaps: a pair can only begin to overlap where one
		// of the boxes starts.
		const found = new Map<string, number>();
		for (const at of [...new Set(boxes.map((box) => box.startMs))].sort((a, b) => a - b)) {
			for (const { a, b } of findCollisions(boxes, at)) {
				const key = [a.entry, b.entry].sort().join("|");
				if (!found.has(key)) found.set(key, at);
			}
		}
		const overlaps = [...found.values()].sort((a, b) => a - b);
		return { listed: listEntries(document, starts), overlaps };
	}, [document, look, aspect]);

	if (!document) return null;

	const say = (key: string, message: string | null) =>
		setErrors((current) => {
			if (message === null) {
				if (!(key in current)) return current;
				const { [key]: _gone, ...rest } = current;
				return rest;
			}
			return { ...current, [key]: message };
		});

	/** One edit through the pane's queue; a refusal is said under `key` and leaves the document. */
	const edit = async (key: string, next: CaptionEdit): Promise<void> => {
		let refused: string | null = null;
		await applyEdit((doc) => {
			try {
				return next(doc);
			} catch (error) {
				if (error instanceof GraphicError) {
					refused = error.message;
					return doc;
				}
				throw error;
			}
		});
		say(key, refused);
		if (refused !== null) toast.error(t("captions.graphics.notChanged"), { description: refused });
	};

	/** A refusal that never reaches an op: said under `key`, toasted, nothing saved. */
	const refuse = async (key: string, message: string): Promise<void> => {
		say(key, message);
		toast.error(t("captions.graphics.notChanged"), { description: message });
	};

	const seek = (ms: number) => {
		if (onSeek) onSeek(ms / 1000);
		else setCurrentTime(ms / 1000);
	};

	const addImage = async (key: string, assetId: string, entryId: string, file: File) => {
		let url: string;
		try {
			url = await fileToImageDataUrl(file);
		} catch (error) {
			const code = error instanceof ImageError ? error.code : "unreadable";
			await refuse(
				key,
				t(
					code === "too-big"
						? "captions.graphics.imageTooBig"
						: code === "not-image"
							? "captions.graphics.imageNotImage"
							: "captions.graphics.imageUnreadable",
				),
			);
			return;
		}
		await edit(key, (doc) => setGraphicFields(doc, assetId, entryId, { image: url }));
	};

	return (
		<>
			<div className={shell.sectionLabel}>{t("captions.graphics.title")}</div>
			<div className={styles.section}>
				{model === null ? (
					<p className={styles.note}>{t("captions.graphics.needsLook")}</p>
				) : model.listed.length === 0 ? (
					<p className={styles.note}>{t("captions.graphics.empty")}</p>
				) : (
					<>
						<ul className={styles.list}>
							{model.listed.map(({ assetId, entry, startMs }) => {
								const kind = graphicKindOf(entry);
								const rowKey = `${assetId}/${entry.id}`;
								const Icon = graphicIcon(entry.kind);
								const labelKey = graphicLabelKey(entry.kind);
								const name = labelKey ? t(`captions.graphics.kinds.${labelKey}`) : entry.kind;
								const empty = t("captions.graphics.textEmpty");
								const emptyName = t("captions.graphics.nameEmpty");
								const textFields = kind
									? GRAPHIC_FIELDS[kind].filter((spec) => spec.key !== "image")
									: [];
								const hasImage = kind
									? GRAPHIC_FIELDS[kind].some((spec) => spec.key === "image")
									: false;
								const message = (key: string) =>
									errors[key] ? (
										<p className={styles.error} role="alert">
											{errors[key]}
										</p>
									) : null;
								return (
									<li
										key={rowKey}
										className={styles.row}
										data-graphic={entry.kind}
										data-unknown={kind ? undefined : "true"}
									>
										<div className={styles.head}>
											{Icon ? (
												<Icon
													size={14}
													aria-hidden="true"
													className={kind ? undefined : styles.dim}
												/>
											) : null}
											<span className={`${styles.kind} ${kind ? "" : styles.dim}`}>{name}</span>
											{startMs === null ? null : (
												<button
													type="button"
													className={styles.time}
													aria-label={t("captions.graphics.timeLabel", {
														kind: name,
														time: formatTime(startMs),
													})}
													onClick={() => seek(startMs)}
												>
													{formatTime(startMs)}
												</button>
											)}
											<button
												type="button"
												className={styles.iconButton}
												aria-label={t("captions.graphics.removeLabel", { kind: name })}
												onClick={() =>
													void edit(rowKey, (doc) => removeSpeechGraphic(doc, assetId, entry.id))
												}
											>
												<Trash2 size={14} aria-hidden="true" />
											</button>
										</div>
										{kind === null ? (
											<p className={styles.note}>{t("captions.graphics.notShown")}</p>
										) : null}
										{textFields.map((spec) => (
											<div key={spec.key}>
												<GraphicInput
													label={t(`captions.graphics.fields.${spec.key}`)}
													ariaLabel={t("captions.graphics.fieldLabel", {
														field: t(`captions.graphics.fields.${spec.key}`),
														kind: name,
													})}
													value={entry.fields[spec.key] ?? ""}
													invalid={Boolean(errors[`${rowKey}/${spec.key}`])}
													onSave={(text) =>
														// The field a kind cannot be without (the table Claude's tool reads too)
														// is never saved blank: it would draw nothing.
														kind && spec.key === REQUIRED_GRAPHIC_FIELD[kind] && text.trim() === ""
															? refuse(
																	`${rowKey}/${spec.key}`,
																	spec.key === "name" ? emptyName : empty,
																)
															: edit(`${rowKey}/${spec.key}`, (doc) =>
																	setGraphicFields(doc, assetId, entry.id, { [spec.key]: text }),
																)
													}
												/>
												{message(`${rowKey}/${spec.key}`)}
											</div>
										))}
										{kind === "steps"
											? (entry.rows ?? []).map((row, index) => {
													const key = `${rowKey}/${row.wordId}`;
													return (
														<div key={row.wordId}>
															<div className={styles.field}>
																<div className={styles.grow}>
																	<GraphicInput
																		label={t("captions.graphics.fields.row", { n: index + 1 })}
																		ariaLabel={t("captions.graphics.fieldLabel", {
																			field: t("captions.graphics.fields.row", { n: index + 1 }),
																			kind: name,
																		})}
																		value={row.text}
																		invalid={Boolean(errors[key])}
																		onSave={(text) =>
																			text.trim() === ""
																				? refuse(key, empty)
																				: edit(key, (doc) =>
																						setStepsRowText(
																							doc,
																							assetId,
																							entry.id,
																							row.wordId,
																							text,
																						),
																					)
																		}
																	/>
																</div>
																<button
																	type="button"
																	className={styles.iconButton}
																	aria-label={t("captions.graphics.removeRowLabel", {
																		n: index + 1,
																	})}
																	onClick={() =>
																		void edit(key, (doc) =>
																			removeStepsRow(doc, assetId, entry.id, row.wordId),
																		)
																	}
																>
																	<X size={14} aria-hidden="true" />
																</button>
															</div>
															{message(key)}
														</div>
													);
												})
											: null}
										{hasImage ? (
											<div>
												<div className={styles.imageRow}>
													<input
														ref={(node) => {
															if (node) files.current.set(rowKey, node);
															else files.current.delete(rowKey);
														}}
														type="file"
														accept="image/*"
														className={styles.hidden}
														tabIndex={-1}
														aria-hidden="true"
														onChange={(event) => {
															const file = event.target.files?.[0];
															event.target.value = "";
															if (file) void addImage(`${rowKey}/image`, assetId, entry.id, file);
														}}
													/>
													{entry.fields.image ? (
														<button
															type="button"
															className={`${shell.btn} ${shell.btnSecondary} ${styles.imageButton}`}
															onClick={() =>
																void edit(`${rowKey}/image`, (doc) =>
																	setGraphicFields(doc, assetId, entry.id, { image: null }),
																)
															}
														>
															<ImageOff size={14} aria-hidden="true" />
															{t("captions.graphics.removeImage")}
														</button>
													) : (
														<button
															type="button"
															className={`${shell.btn} ${shell.btnSecondary} ${styles.imageButton}`}
															onClick={() => files.current.get(rowKey)?.click()}
														>
															<ImagePlus size={14} aria-hidden="true" />
															{t("captions.graphics.addImage")}
														</button>
													)}
												</div>
												{message(`${rowKey}/image`)}
											</div>
										) : null}
										{message(rowKey)}
									</li>
								);
							})}
						</ul>
						{model.overlaps.length > 0 ? (
							<ul className={styles.overlaps}>
								{model.overlaps.slice(0, OVERLAPS_SHOWN).map((at, index) => (
									<li key={`${at}-${index}`}>
										<button
											type="button"
											className={styles.overlap}
											aria-label={t("captions.graphics.overlapGo", { time: formatTime(at) })}
											onClick={() => seek(at)}
										>
											{t("captions.graphics.overlap", { time: formatTime(at) })}
										</button>
									</li>
								))}
							</ul>
						) : null}
					</>
				)}
			</div>
		</>
	);
}
