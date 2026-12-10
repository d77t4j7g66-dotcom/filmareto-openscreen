import { type CSSProperties, forwardRef, type VideoHTMLAttributes } from "react";
import type { QuarterTurns } from "@/lib/ai-edition/document/cameraRotation";

/**
 * The geometry of a raw `<video>` that is turned a quarter at a time inside a box of the picture's
 * UPRIGHT shape (the shape it has once turned: `turnedSize` of the file's own).
 *
 * A turned element is laid out first, turned after: for a half turn the box is the element's own,
 * so it fills it and turns. For a quarter turn the element is laid out with the sides swapped (its
 * width is the box's height, its height the box's width, in container units of the wrapper), so
 * that after the turn it covers the box exactly, and `object-fit` keeps meaning what it meant for
 * the upright picture. Pure so it can be read without a browser.
 */
export function turnedVideoStyle(rotation: QuarterTurns): CSSProperties {
	if (rotation === 0) return {};
	if (rotation === 180) {
		return {
			position: "absolute",
			inset: 0,
			width: "100%",
			height: "100%",
			transform: "rotate(180deg)",
		};
	}
	return {
		position: "absolute",
		left: "50%",
		top: "50%",
		// A class that insets the video to its box (`inset: 0`) must not pin its far edges.
		right: "auto",
		bottom: "auto",
		width: "100cqh",
		height: "100cqw",
		transform: `translate(-50%, -50%) rotate(${rotation}deg)`,
	};
}

type TurnedVideoProps = VideoHTMLAttributes<HTMLVideoElement> & {
	/** The clockwise quarter turns from the file to the upright picture. Absent or 0: a plain video. */
	rotation?: QuarterTurns;
	/**
	 * Style of the box the turned video sits in (only drawn when it is turned): where a mask or a
	 * filter belongs, since one on the video itself would turn with it.
	 */
	boxStyle?: CSSProperties;
};

/**
 * A `<video>` of a RAW camera file, shown upright.
 *
 * Turned with CSS only: the file is never changed. With no turn it is the plain element, so every
 * caller keeps its own sizing. With one, the video sits in a box that fills its parent (the parent
 * must be positioned, and have the upright shape: the caller sizes it from the SWAPPED natural
 * size, `turnedSize`), and `object-fit` and the rest of the caller's style apply to the upright
 * picture.
 */
export const TurnedVideo = forwardRef<HTMLVideoElement, TurnedVideoProps>(function TurnedVideo(
	{ rotation = 0, boxStyle, style, ...rest },
	ref,
) {
	if (rotation === 0) return <video ref={ref} style={style} {...rest} />;
	return (
		<div
			data-testid="turned-video-box"
			style={{
				position: "absolute",
				inset: 0,
				overflow: "hidden",
				containerType: "size",
				...boxStyle,
			}}
		>
			<video ref={ref} style={{ ...style, ...turnedVideoStyle(rotation) }} {...rest} />
		</div>
	);
});
