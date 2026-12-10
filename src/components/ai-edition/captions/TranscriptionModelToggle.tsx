// The switch for the larger Whisper model, under the script box. It is a choice about the next
// transcription, not about this project: the main process stores it in the app settings and reads
// it when a transcription starts, so this row only shows the stored value and writes a new one.
// Nothing downloads when it is turned on; the model arrives with the first transcription that
// needs it, through the progress the editor already shows.

import { useEffect, useState } from "react";
import { useScopedT } from "@/contexts/I18nContext";
import type { WhisperSize } from "../../../../electron/stt/modelManager";
import { Toggle } from "../RightPanes";
import styles from "./TranscriptionModelToggle.module.css";

/** Anything but a known size is the default one, as the main process reads it. */
const sizeOf = (value: unknown): WhisperSize => (value === "medium" ? "medium" : "small");

export function TranscriptionModelToggle() {
	const t = useScopedT("settings");
	const [size, setSize] = useState<WhisperSize>("small");
	// Read on each render: the bridge is there for the life of the window, or never (the browser
	// build and the tests have none).
	const bridge = window.electronAPI;
	const available =
		typeof bridge?.getTranscriptionModel === "function" &&
		typeof bridge?.setTranscriptionModel === "function";

	useEffect(() => {
		window.electronAPI
			?.getTranscriptionModel?.()
			.then((stored) => setSize(sizeOf(stored)))
			.catch(() => undefined);
	}, []);

	const change = (on: boolean) => {
		window.electronAPI
			?.setTranscriptionModel?.(on ? "medium" : "small")
			.then((stored) => setSize(sizeOf(stored)))
			.catch((error: unknown) => {
				// The row keeps showing what is stored: a write that did not land changed nothing.
				console.warn("[captions] the transcription model was not saved", error);
			});
	};

	return (
		<div className={styles.row}>
			<div className={styles.head}>
				<span className={styles.label}>{t("captions.model.larger")}</span>
				<Toggle
					checked={size === "medium"}
					disabled={!available}
					ariaLabel={t("captions.model.larger")}
					onChange={change}
				/>
			</div>
			<p className={styles.hint}>{t("captions.model.hint")}</p>
		</div>
	);
}
