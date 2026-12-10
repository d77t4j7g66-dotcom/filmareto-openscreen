import { create } from "zustand";

// Preview-only guides: what the editor draws over the picture to help place things, never what is
// exported. Session state on purpose, so it is not persisted, not in the document and not read by
// the scene builder (the export and the live preview describe the same scene with it on or off).

interface PreviewGuidesState {
	/** Draw the portrait safe frame (where the platforms' interface leaves room) over the preview. */
	safeFrame: boolean;
	setSafeFrame: (on: boolean) => void;
}

export const usePreviewGuides = create<PreviewGuidesState>((set) => ({
	safeFrame: false,
	setSafeFrame: (on) => set({ safeFrame: on }),
}));
