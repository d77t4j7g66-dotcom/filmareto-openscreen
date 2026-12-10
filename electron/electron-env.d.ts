/// <reference types="vite-plugin-electron/electron-env" />

declare namespace NodeJS {
	interface ProcessEnv {
		/**
		 * The built directory structure
		 *
		 * ```tree
		 * ├─┬─┬ dist
		 * │ │ └── index.html
		 * │ │
		 * │ ├─┬ dist-electron
		 * │ │ ├── main.js
		 * │ │ └── preload.js
		 * │
		 * ```
		 */
		APP_ROOT: string;
		/** /dist/ or /public/ */
		VITE_PUBLIC: string;
	}
}

// Used in Renderer process, expose in `preload.ts`
interface Window {
	electronAPI: {
		teleprompter: {
			perform: (action: string) => Promise<unknown>;
			/** Pushed by main on every prompter change. */
			onState?: (
				listener: (
					state: Awaited<ReturnType<Window["electronAPI"]["teleprompter"]["state"]>>,
				) => void,
			) => () => void;
			setText?: (text: string) => Promise<void>;
			state: () => Promise<{
				open: boolean;
				playing?: boolean;
				/** The prompter's settings; the bar shows the scroll speed. */
				settings?: { speed: number };
				stageIndex: number;
				stageCount: number;
				take: number;
				run: {
					ready: boolean;
					next: string | null;
					done: string | null;
					nextNumber: number | null;
					count: number;
				} | null;
			}>;
			startRun: (request: {
				projectId: string | null;
				scenes: { id: string; name: string; text: string }[];
				start: number;
				text: string;
			}) => Promise<void>;
			runGoto: (which: "next" | "done") => Promise<void>;
			endRun: () => Promise<void>;
			takeRun: () => Promise<{
				projectId: string | null;
				scenes: { id: string; name: string; text: string }[];
				takes: {
					session: { screenVideoPath?: string; cursorCaptureMode?: string } | null;
					marks: { atMs: number; segment: number }[];
				}[];
			} | null>;
		};
		graphics: {
			list: () => Promise<import("./graphics").GraphicTemplate[]>;
			render: (request: {
				templateId: string;
				variables: Record<string, string>;
				width: number;
				height: number;
			}) => Promise<import("./graphics").GraphicRender>;
			preview: (request: { templateId: string; width: number; height: number }) => Promise<string>;
			openFolder: () => Promise<string>;
		};
		invokeNativeBridge: <TData = unknown>(
			request: import("../src/native/contracts").NativeBridgeRequest,
		) => Promise<import("../src/native/contracts").NativeBridgeResponse<TData>>;
		/** Export bench only (--bench=): tells main the run is over so it can quit. */
		benchFinished?: () => Promise<void>;
		/** Clipboard write via main (issue #738): Electron denies the renderer's
		 *  navigator.clipboard.writeText, so Copy message crosses to main's
		 *  clipboard module. Optional: shim/web contexts have no bridge. */
		copyToClipboard?: (text: string) => Promise<void>;
		/** Native (D3D) export progress — frames encoded so far, pushed at ~10 Hz max while
		 *  `compositor.export`/`compositor.exportMulti` runs. Distinct from `exportOnFrameAck`,
		 *  the OLD web/CPU pipeline's per-frame ack, not a progress signal. */
		onNativeExportProgress?: (callback: (frames: number, exportId?: string) => void) => () => void;
		/** Preview frames the main process hands over as shared GPU textures (Windows). The
		 *  listener draws `frame` and closes it; one listener at a time. Returns the
		 *  unsubscribe. Optional: shim/web contexts have no bridge. */
		onCompositorFrame?: (
			listener: (
				frame: VideoFrame,
				meta: import("../src/native/contracts").CompositorSharedFrameMeta,
			) => void,
		) => () => void;
		getSources: (opts: Electron.SourcesOptions) => Promise<ProcessedDesktopSource[]>;
		switchToEditor: () => Promise<void>;
		/** The editor on the Script tab of the current project, from the recording bar. */
		openScriptEditor: () => Promise<void>;
		switchToHud: () => Promise<void>;
		startNewRecording: () => Promise<{ success: boolean; error?: string }>;
		openSourceSelector: () => Promise<{
			opened: boolean;
			reason?: string;
		}>;
		/** Sources are picked in Apple's system picker (macOS 15.2+), not in an app list. */
		usesSystemSourcePicker?: () => Promise<boolean>;
		/** Name of the last source picked in Apple's picker, for display only: it is not selected. */
		getLastPickedSource?: () => Promise<string | null>;
		openNotes: () => Promise<{
			opened: boolean;
			reason?: string;
		}>;
		selectSource: (
			source: ProcessedDesktopSource,
			options?: { persist?: boolean },
		) => Promise<ProcessedDesktopSource | null>;
		getSelectedSource: () => Promise<ProcessedDesktopSource | null>;
		onSelectedSourceChanged: (
			callback: (source: ProcessedDesktopSource | null) => void,
		) => () => void;
		getRecordingPrefs: () => Promise<import("./ipc/handlers").RecordingPrefs>;
		/** Optional: absent in the browser shim and in tests that stub electronAPI. */
		setKeyCapturePaused?: (paused: boolean) => Promise<void>;
		setRecordingPrefs: (
			prefs: Partial<import("./ipc/handlers").RecordingPrefs>,
		) => Promise<import("./ipc/handlers").RecordingPrefs>;
		onRecordingPrefsChanged: (
			callback: (prefs: import("./ipc/handlers").RecordingPrefs) => void,
		) => () => void;
		onSourceSelectorClosed: (callback: () => void) => () => void;
		onAutoStartRecording: (callback: () => void) => () => void;
		onAiEditionChatEvent: (
			callback: (event: import("../src/native/contracts").AiEditionChatEvent) => void,
		) => () => void;
		/** Optional: absent in the browser shim and in tests that stub electronAPI. */
		onAiEditionMcpRequest?: (
			callback: (
				request: import("../src/native/contracts").AiEditionMcpHostRequest,
			) => Promise<import("../src/native/contracts").AiEditionMcpHostResponse["result"]>,
		) => () => void;
		/** Optional for the same reason. */
		setAiEditionOpenProject?: (projectId: string | null) => void;
		requestCameraAccess: () => Promise<{
			success: boolean;
			granted: boolean;
			status: string;
			error?: string;
		}>;
		/** macOS privacy permissions; see electron/permissions/macPermissions.ts. */
		permissions: {
			get: () => Promise<import("./permissions/macPermissions").PermissionsSnapshot>;
			request: (kind: import("./permissions/macPermissions").PermissionKind) => Promise<void>;
			openSettings: (kind: import("./permissions/macPermissions").PermissionKind) => Promise<void>;
			relaunch: () => Promise<void>;
			close: () => Promise<void>;
		};
		requestNativeMacCursorAccess: () => Promise<{
			success: boolean;
			granted: boolean;
			// "not-determined" is the only genuine denial; the rest mean the helper
			// never got to ask. See macNativeCursorRecordingSession.ts.
			status: "granted" | "not-determined" | "missing-helper" | "error" | "exited" | "timeout";
			accessibilityTrusted: boolean;
			error?: string;
		}>;
		assetBaseUrl: string;
		storeRecordedVideo: (
			videoData: ArrayBuffer,
			fileName: string,
		) => Promise<{
			success: boolean;
			path?: string;
			session?: import("../src/lib/recordingSession").RecordingSession;
			message?: string;
			error?: string;
		}>;
		storeRecordedSession: (
			payload: import("../src/lib/recordingSession").StoreRecordedSessionInput,
		) => Promise<{
			success: boolean;
			path?: string;
			session?: import("../src/lib/recordingSession").RecordingSession;
			message?: string;
			error?: string;
		}>;
		openRecordingStream: (fileName: string) => Promise<{ success: boolean; error?: string }>;
		appendRecordingChunk: (
			fileName: string,
			chunk: ArrayBuffer,
		) => Promise<{ success: boolean; error?: string }>;
		closeRecordingStream: (fileName: string) => Promise<{ success: boolean; error?: string }>;
		getRecordedVideoPath: () => Promise<{
			success: boolean;
			path?: string;
			message?: string;
			error?: string;
		}>;
		setRecordingState: (
			recording: boolean,
			recordingId?: number,
			cursorCaptureMode?: import("../src/lib/recordingSession").CursorCaptureMode,
		) => Promise<void>;
		isNativeWindowsCaptureAvailable: () => Promise<{
			success: boolean;
			available: boolean;
			helperPath?: string;
			reason?: string;
			error?: string;
		}>;
		isNativeMacCaptureAvailable: () => Promise<{
			success: boolean;
			available: boolean;
			helperPath?: string;
			reason?: "unsupported-platform" | "missing-helper" | string;
			error?: string;
		}>;
		startNativeWindowsRecording: (
			request: import("../src/lib/nativeWindowsRecording").NativeWindowsRecordingRequest,
		) => Promise<import("../src/lib/nativeWindowsRecording").NativeWindowsRecordingStartResult>;
		stopNativeWindowsRecording: (discard?: boolean) => Promise<{
			success: boolean;
			path?: string;
			session?: import("../src/lib/recordingSession").RecordingSession;
			message?: string;
			discarded?: boolean;
			error?: string;
			/**
			 * A camera was recorded but produced nothing usable, so the session was
			 * saved without it. Still a success — the screen video is intact.
			 */
			webcamDropped?: boolean;
		}>;
		pauseNativeWindowsRecording: () => Promise<{
			success: boolean;
			error?: string;
		}>;
		resumeNativeWindowsRecording: () => Promise<{
			success: boolean;
			error?: string;
		}>;
		startNativeMacRecording: (
			request: import("../src/lib/nativeMacRecording").NativeMacRecordingRequest,
		) => Promise<import("../src/lib/nativeMacRecording").NativeMacRecordingStartResult>;
		onNativeMacSystemAudioUnavailable: (callback: () => void) => () => void;
		/** 1.2.0: the capture helper holds the camera; previews let it go until it is released. */
		onNativeCameraClaim?: (callback: (claimed: boolean) => void) => () => void;
		isNativeCameraClaimed?: () => Promise<boolean>;
		pauseNativeMacRecording: () => Promise<{
			success: boolean;
			error?: string;
		}>;
		resumeNativeMacRecording: () => Promise<{
			success: boolean;
			error?: string;
		}>;
		/**
		 * Ends the countdown hold of a take started with `holdUntilResume`: the take starts now,
		 * or with `cancel` it is dropped (its start then fails, leaving nothing behind). With
		 * `recordingId`, only that take's hold is released.
		 */
		releaseNativeMacHold: (
			cancel?: boolean,
			recordingId?: number,
		) => Promise<{
			success: boolean;
			error?: string;
		}>;
		stopNativeMacRecording: (discard?: boolean) => Promise<{
			success: boolean;
			path?: string;
			session?: import("../src/lib/recordingSession").RecordingSession;
			message?: string;
			discarded?: boolean;
			/** The take ended before it was stopped, but its recording was kept. */
			warning?: string;
			/** The stop failed and the recording was recovered from what was on disk. */
			recovered?: boolean;
			error?: string;
		}>;
		attachNativeMacWebcamRecording: (payload: {
			screenVideoPath: string;
			recordingId: number;
			webcam: import("../src/lib/recordingSession").RecordedVideoAssetInput;
			cursorCaptureMode?: import("../src/lib/recordingSession").CursorCaptureMode;
			durationMs?: number;
			webcamOffsetMs?: number;
		}) => Promise<{
			success: boolean;
			path?: string;
			session?: import("../src/lib/recordingSession").RecordingSession;
			message?: string;
			error?: string;
		}>;
		isNativeLinuxCaptureAvailable: () => Promise<{
			success: boolean;
			available: boolean;
			helperPath?: string;
			reason?: "unsupported-platform" | "missing-helper" | string;
			error?: string;
		}>;
		/**
		 * Raises the compositor's picker and holds the grant until the recording
		 * actually starts, so a countdown can run AFTER the user has chosen.
		 *
		 * Best-effort: a `success: false` means "start normally", never "fail".
		 */
		prepareNativeLinuxRecording: (
			request: import("../src/lib/nativeLinuxRecording").NativeLinuxRecordingRequest,
		) => Promise<{
			success: boolean;
			recordingId?: number;
			sourceKind?: "monitor" | "window" | "virtual" | null;
			reason?: string;
			error?: string;
		}>;
		/** Drops a prepared session when the countdown was abandoned. */
		cancelNativeLinuxPrepare: () => Promise<{ success: boolean }>;
		startNativeLinuxRecording: (
			request: import("../src/lib/nativeLinuxRecording").NativeLinuxRecordingRequest,
		) => Promise<import("../src/lib/nativeLinuxRecording").NativeLinuxRecordingStartResult>;
		pauseNativeLinuxRecording: () => Promise<{
			success: boolean;
			error?: string;
		}>;
		resumeNativeLinuxRecording: () => Promise<{
			success: boolean;
			error?: string;
		}>;
		stopNativeLinuxRecording: (discard?: boolean) => Promise<{
			success: boolean;
			path?: string;
			session?: import("../src/lib/recordingSession").RecordingSession;
			message?: string;
			discarded?: boolean;
			error?: string;
		}>;
		attachNativeLinuxWebcamRecording: (payload: {
			screenVideoPath: string;
			recordingId: number;
			webcam: import("../src/lib/recordingSession").RecordedVideoAssetInput;
			cursorCaptureMode?: import("../src/lib/recordingSession").CursorCaptureMode;
			durationMs?: number;
			webcamOffsetMs?: number;
		}) => Promise<{
			success: boolean;
			path?: string;
			session?: import("../src/lib/recordingSession").RecordingSession;
			message?: string;
			error?: string;
		}>;
		discardCursorTelemetry: (recordingId: number) => Promise<void>;
		getCursorTelemetry: (videoPath?: string) => Promise<{
			success: boolean;
			samples: CursorTelemetryPoint[];
			clicks: number[];
			message?: string;
			error?: string;
		}>;
		onStopRecordingFromTray: (callback: () => void) => () => void;
		openExternalUrl: (url: string) => Promise<{ success: boolean; error?: string }>;
		pickExportSavePath: (
			fileName: string,
			exportFolder?: string,
		) => Promise<{
			success: boolean;
			path?: string;
			message?: string;
			canceled?: boolean;
			error?: string;
		}>;
		writeExportToPath: (
			videoData: ArrayBuffer,
			filePath: string,
		) => Promise<{
			success: boolean;
			path?: string;
			message?: string;
			error?: string;
		}>;
		/**
		 * Media tab, "Delete from disk", in two steps; the renderer names ids, never paths. Prepare
		 * (before the asset is removed) lists the files that will go; commit (after the removal is
		 * saved) moves them to the Trash unless a project still uses them (`shared`).
		 * Absent in the browser shim.
		 */
		prepareMediaTrash?: (
			projectId: string,
			assetId: string,
		) => Promise<{ token: string; files: string[] } | null>;
		cancelMediaTrash?: (token: string) => Promise<void>;
		commitMediaTrash?: (token: string) => Promise<{
			trashed: string[];
			kept: string[];
			shared: boolean;
			failedClosed: boolean;
			refused?: boolean;
		}>;
		openVideoFilePicker: () => Promise<{
			success: boolean;
			path?: string;
			// Browser-mode shim only: a blob: URL has no meaningful basename, so
			// the shim carries the picked File's real name here for the label.
			name?: string;
			canceled?: boolean;
			message?: string;
		}>;
		// Import an external audio file from the timeline toolbar (issue #350).
		openAudioFilePicker: () => Promise<{
			success: boolean;
			path?: string;
			name?: string;
			canceled?: boolean;
			message?: string;
		}>;
		// Persist an in-editor voiceover take (raw MediaRecorder bytes) under the
		// recordings dir, so it outlives the session like every other asset.
		saveRecordedVoiceover: (data: ArrayBuffer) => Promise<{
			success: boolean;
			path?: string;
			message?: string;
			error?: string;
		}>;
		// Stage one of the two bundled click-sound samples where the compositor can read it
		// by path. Only the two names the app ships are accepted, so nothing is sanitised here.
		stageClickSoundHit: (
			name: string,
			data: ArrayBuffer,
		) => Promise<{
			success: boolean;
			path?: string;
			message?: string;
			error?: string;
		}>;
		setCurrentVideoPath: (path: string) => Promise<{ success: boolean }>;
		setCurrentRecordingSession: (
			session: import("../src/lib/recordingSession").RecordingSession | null,
		) => Promise<{
			success: boolean;
			session?: import("../src/lib/recordingSession").RecordingSession;
		}>;
		getCurrentVideoPath: () => Promise<{ success: boolean; path?: string }>;
		getCurrentRecordingSession: () => Promise<{
			success: boolean;
			session?: RecordingSession | null;
			canceled?: boolean;
			/** Why this recording ended before it was stopped, when it did. */
			warning?: string;
		}>;
		findRecordingCamera: (videoPath: string) => Promise<{
			success: boolean;
			webcamVideoPath?: string;
			offsetMs?: number;
			/** The turn the recorder gave the camera file: stamped on `cameraTrack.rotation`. */
			webcamRotation?: import("../src/lib/camRotation").QuarterTurns;
			/** The turn of the take's own picture, for a camera-only take: `asset.video.rotation`. */
			screenRotation?: import("../src/lib/camRotation").QuarterTurns;
			error?: string;
		}>;
		readBinaryFile: (filePath: string) => Promise<{
			success: boolean;
			data?: ArrayBuffer;
			path?: string;
			message?: string;
			error?: string;
		}>;
		getReadableFileInfo: (filePath: string) => Promise<{
			success: boolean;
			size?: number;
			mtimeMs?: number;
			path?: string;
			message?: string;
			error?: string;
		}>;
		analyseVoiceRegions: (
			filePath: string,
		) => Promise<import("./media/voiceRegions").VoiceRegionsResult>;
		getAudioPeaks: (
			filePath: string,
			durationSec: number,
		) => Promise<import("./media/audioPeaks").AudioPeaksResult>;
		getFrozenSpans: (
			filePath: string,
			durationSec: number,
		) => Promise<import("./media/screenActivity").ScreenActivityResult>;
		claudeStatus: () => Promise<import("./ai-edition/claude-subscription").ClaudeStatus>;
		claudeSignIn: () => Promise<void>;
		aiWorkspaceStatus: () => Promise<import("./ai-edition/ai-workspace").AiWorkspaceStatus>;
		aiWorkspaceWrite: () => Promise<import("./ai-edition/ai-workspace").AiWorkspaceWriteResult>;
		aiWorkspaceOpen: () => Promise<boolean>;
		findFace: (
			filePath: string,
			durationSec: number,
			rotation?: 0 | 90 | 180 | 270,
		) => Promise<{ x: number; y: number } | null>;
		findFaceTrack: (
			filePath: string,
			durationSec: number,
			offsetSec?: number,
			rotation?: 0 | 90 | 180 | 270,
		) => Promise<
			Array<{ t: number; x: number; y: number; h?: number }> | null | undefined | "busy"
		>;
		hearTalkingHead: (
			filePath: string,
			spans: { start: number; end: number }[],
			options: { language?: string; prompt?: string },
		) => Promise<import("./stt/transcriptionContract").SttTranscribeResponse | null>;
		analyseTalkingHead: (
			filePath: string,
			durationSec: number,
			rotation?: 0 | 90 | 180 | 270,
		) => Promise<import("./media/talkingHead").TalkingHeadAnalysis>;
		readFileChunk: (
			filePath: string,
			offset: number,
			length: number,
		) => Promise<{
			success: boolean;
			data?: ArrayBuffer;
			bytesRead?: number;
			message?: string;
			error?: string;
		}>;
		preparePreviewAudioTrack: (filePath: string) => Promise<{
			success: boolean;
			path?: string | null;
			/** A take that carries its system audio and microphone on tracks of their own. */
			stems?: { system: string; voice: string } | null;
			message?: string;
			error?: string;
		}>;
		getLoudnessGain: (filePath: string) => Promise<{
			success: boolean;
			gainDb: number;
			message?: string;
		}>;
		clearCurrentVideoPath: () => Promise<{ success: boolean }>;
		saveProjectFile: (
			projectData: unknown,
			suggestedName?: string,
			existingProjectPath?: string,
		) => Promise<{
			success: boolean;
			path?: string;
			message?: string;
			canceled?: boolean;
			error?: string;
		}>;
		loadProjectFile: (projectFolder?: string) => Promise<{
			success: boolean;
			path?: string;
			project?: unknown;
			storedProjectId?: string;
			message?: string;
			canceled?: boolean;
			error?: string;
		}>;
		loadCurrentProjectFile: () => Promise<{
			success: boolean;
			path?: string;
			project?: unknown;
			message?: string;
			canceled?: boolean;
			error?: string;
		}>;
		getPathForFile: (file: File) => string;
		loadProjectFileFromPath: (filePath: string) => Promise<{
			success: boolean;
			path?: string;
			project?: unknown;
			storedProjectId?: string;
			message?: string;
			canceled?: boolean;
			error?: string;
		}>;
		onMenuNewProject: (callback: () => void) => () => void;
		onMenuImportVideo: (callback: () => void) => () => void;
		onMenuLoadProject: (callback: () => void) => () => void;
		onMenuSaveProject: (callback: () => void) => () => void;
		onMenuSaveProjectAs: (callback: () => void) => () => void;
		onMenuPackageForEditor: (callback: () => void) => () => void;
		onMenuOpenEditorPackage: (callback: () => void) => () => void;
		packageProjectForEditor: (
			projectId: string,
		) => Promise<import("./package/ipc").PackageIpcResult>;
		openEditorPackage: (opts: {
			source?: string;
			mode?: "replace" | "copy";
		}) => Promise<import("./package/ipc").OpenPackageIpcResult>;
		onEditorPackageProgress: (
			callback: (progress: import("./package/buildPackage").PackageProgress) => void,
		) => () => void;
		onMenuExportForResolve: (callback: () => void) => () => void;
		exportForResolve: (
			projectId: string,
		) => Promise<import("./resolve-export/ipc").ResolveExportIpcResult>;
		onResolveExportProgress: (
			callback: (progress: import("./resolve-export/build").ResolveExportProgress) => void,
		) => () => void;
		getResolveExportEnabled: () => Promise<boolean>;
		onResolveExportEnabledChanged: (callback: (enabled: boolean) => void) => () => void;
		/** The Whisper model the next transcription loads; "medium" hears Greek much better. */
		getTranscriptionModel: () => Promise<import("./stt/modelManager").WhisperSize>;
		/** Stores the choice; answers with what is stored. Downloads nothing by itself. */
		setTranscriptionModel: (
			size: import("./stt/modelManager").WhisperSize,
		) => Promise<import("./stt/modelManager").WhisperSize>;
		/** Edit > Undo / Redo. On macOS the menu is the only route Cmd+Z has to the
		 *  renderer at all — see `electron/edit-menu.ts`. */
		onMenuUndo: (callback: () => void) => () => void;
		onMenuRedo: (callback: () => void) => () => void;
		quitApp: () => void;
		setTitleBarOverlay: (color: string, symbolColor: string) => void;
		getPlatform: () => string;
		getSystemVersion: () => string;
		getAppInfo: () => Promise<{ version: string; canCheckForUpdates: boolean }>;
		checkForUpdates: () => Promise<void>;
		showAbout: () => Promise<void>;
		canCheckForUpdatesNow: () => Promise<boolean>;
		revealInFolder: (
			filePath: string,
		) => Promise<{ success: boolean; error?: string; message?: string }>;
		/** Whether a take can start: refused, with the message to show, when the recordings folder
		 *  cannot be reached or its disk is nearly full. */
		checkRecordingStorage: () => Promise<{ success: true } | { success: false; error: string }>;
		getRecordingsDir: () => Promise<{ path: string; isDefault: boolean }>;
		/** Opens the native folder picker; the main process never takes a path from the renderer. */
		chooseRecordingsDir: () => Promise<
			{ success: true; path: string } | { success: false; canceled?: boolean; message?: string }
		>;
		resetRecordingsDir: () => Promise<
			{ success: true; path: string } | { success: false; message?: string }
		>;
		getShortcuts: () => Promise<Record<string, unknown> | null>;
		saveShortcuts: (shortcuts: unknown) => Promise<{ success: boolean; error?: string }>;
		updateGlobalShortcut: (binding: {
			key: string;
			ctrl?: boolean;
			shift?: boolean;
			alt?: boolean;
		}) => Promise<{ success: boolean }>;
		hudOverlayHide: () => void;
		hudOverlayClose: () => void;
		setHudOverlayIgnoreMouseEvents: (ignore: boolean) => void;
		/** Window-relative cursor position, pushed while the HUD is click-through and
		 *  therefore receiving no pointer events of its own. Returns an unsubscribe. */
		onHudOverlayCursor: (callback: (x: number, y: number) => void) => () => void;
		/** Pins the overlay's current position as the origin for `dragHudOverlayTo`. */
		beginHudOverlayDrag: () => void;
		/** Total pointer travel since `beginHudOverlayDrag`, not a per-frame delta. */
		dragHudOverlayTo: (deltaX: number, deltaY: number) => void;
		endHudOverlayDrag: () => void;
		/** Resizes the overlay and reports the visible stack's rect inside the requested
		 *  size (window-relative); positioning decisions are made on that rect. */
		setHudOverlaySize: (
			width: number,
			height: number,
			content: { x: number; y: number; width: number; height: number },
		) => void;
		/** The visible stack's rect changed without a resize (a popover opened, the bar
		 *  grew into its reserve); the overlay is re-clamped by it. */
		setHudOverlayContent: (content: {
			x: number;
			y: number;
			width: number;
			height: number;
		}) => void;
		showCountdownOverlay: (value: number, runId: number) => Promise<void>;
		setCountdownOverlayValue: (value: number, runId: number) => Promise<void>;
		hideCountdownOverlay: (runId: number) => Promise<void>;
		onCountdownOverlayValue: (
			callback: (value: number | null, runId: number) => void,
		) => () => void;
		/** The overlay painted a frame without the digit; a Linux hide waits for this. */
		notifyCountdownOverlayCleared: (runId: number) => void;
		setMicrophoneExpanded: (expanded: boolean) => void;
		setHasUnsavedChanges: (hasChanges: boolean) => void;
		onRequestSaveBeforeClose: (callback: () => Promise<boolean> | boolean) => () => void;
		onRequestCloseConfirm: (callback: () => void) => () => void;
		sendCloseConfirmResponse: (choice: "save" | "discard" | "cancel") => void;
		stt: {
			transcribe: (
				request: import("./stt/transcriptionContract").SttTranscribeRequest,
			) => Promise<import("./stt/transcriptionContract").SttTranscribeResponse>;
			cancel: () => Promise<void>;
			onStatus: (
				callback: (event: import("./stt/transcriptionContract").SttStatusEvent) => void,
			) => () => void;
		};
		// CLI mode (hidden runner windows; see electron/cli/)
		cliGetRequest: () => Promise<import("../src/lib/cliContracts").CliRequest>;
		cliProgress: (progress: import("../src/lib/cliContracts").CliProgressEvent) => void;
		cliLog: (level: "info" | "error", message: string) => void;
		cliDone: (result: import("../src/lib/cliContracts").CliDoneResult) => Promise<void>;
		onCliStopRecording: (callback: () => void) => () => void;
		setLocale: (locale: string) => Promise<void>;
		saveDiagnostic: (payload: {
			error: string;
			stack?: string;
			projectState: unknown;
			logs: string[];
		}) => Promise<{ success: boolean; path?: string; canceled?: boolean; error?: string }>;
	};
}

interface ProcessedDesktopSource {
	id: string;
	name: string;
	display_id: string;
	thumbnail: string | null;
	appIcon: string | null;
}

interface CursorTelemetryPoint {
	timeMs: number;
	cx: number;
	cy: number;
}
