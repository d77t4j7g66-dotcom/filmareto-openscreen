export type { CaptionCue, CaptionTextRegion } from "./cues";
export {
	CAPTION_Z_INDEX_BASE,
	captionCueAt,
	captionCuesToTextRegions,
	captionLinesForAsset,
	deriveCaptionAndGraphicLayers,
	deriveCaptionCues,
	deriveCaptionLayers,
	sourceSpanToTimelineSpans,
} from "./cues";
export type { EmphasisBlock, EmphasisPiece } from "./emphasis/blocks";
export {
	counterSteps,
	EMPHASIS_Z_INDEX_BASE,
	emphasisMotion,
	emphasisRegions,
} from "./emphasis/regions";
export { type CaptionPlace, captionFaceGuard, captionFloorFor } from "./faceSafe";
export { graphicRegions } from "./graphics/regions";
export {
	type AssetCaptionInsights,
	getCaptionInsights,
	insightKey,
	withCaptionInsights,
} from "./insights";
export type {
	CaptionAnchorH,
	CaptionAnchorV,
	CaptionBoxRect,
	CaptionPlate,
	CaptionSettings,
	CaptionSettingsPatch,
	CaptionStyleId,
} from "./settings";
export {
	CAPTION_FONT_SIZE_MAX,
	CAPTION_FONT_SIZE_MIN,
	CAPTION_INSET_X_MAX,
	CAPTION_INSET_Y_MAX,
	CAPTION_PLATE_OPACITY_MAX,
	CAPTION_PLATE_OPACITY_MIN,
	CAPTION_STYLES,
	captionBackgroundCss,
	captionBoxRect,
	captionPlateOf,
	captionPlatePatch,
	captionSafeColumn,
	captionShown,
	captionStyleOf,
	captionStylePatch,
	captionTextPlate,
	captionUsesWordTimes,
	DEFAULT_CAPTION_SETTINGS,
	defaultCaptionInsetX,
	defaultCaptionInsetY,
	getCaptionSettings,
	patchCaptionSettings,
	resolveCaptionLane,
	TITLE_STYLE_IDS,
	titleStylePatch,
} from "./settings";
export type {
	CaptionTranslation,
	CaptionTranslations,
	CaptionTranslationUnit,
} from "./translations";
// Read only: they show a translation an old project already has (see the header of `translations.ts`).
export { captionTranslationUnits, getCaptionTranslations } from "./translations";
