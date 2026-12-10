// @vitest-environment jsdom
import "@testing-library/jest-dom";
import { cleanup, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { TurnedVideo, turnedVideoStyle } from "./TurnedVideo";

afterEach(cleanup);

describe("turnedVideoStyle", () => {
	it("leaves an unturned video to its caller", () => {
		expect(turnedVideoStyle(0)).toEqual({});
	});

	it("turns a half turn in place, filling its box", () => {
		expect(turnedVideoStyle(180)).toMatchObject({
			width: "100%",
			height: "100%",
			transform: "rotate(180deg)",
		});
	});

	it("lays a quarter turn out with the sides swapped so it covers the box once turned", () => {
		for (const rotation of [90, 270] as const) {
			expect(turnedVideoStyle(rotation)).toMatchObject({
				// The box's height as the width and its width as the height.
				width: "100cqh",
				height: "100cqw",
				transform: `translate(-50%, -50%) rotate(${rotation}deg)`,
			});
		}
	});
});

describe("TurnedVideo", () => {
	it("is the plain element, with the caller's own style, when it is not turned", () => {
		const ref = createRef<HTMLVideoElement>();
		const { container } = render(
			<TurnedVideo ref={ref} data-testid="v" style={{ width: "100%" }} muted />,
		);
		expect(screen.queryByTestId("turned-video-box")).toBeNull();
		expect(container.firstElementChild).toBe(ref.current);
		expect(ref.current?.style.transform).toBe("");
	});

	it("turns the video inside a box that fills its parent, and passes the ref on", () => {
		const ref = createRef<HTMLVideoElement>();
		render(<TurnedVideo ref={ref} rotation={90} boxStyle={{ opacity: 0.5 }} muted />);
		const box = screen.getByTestId("turned-video-box");
		expect(box).toHaveStyle({ position: "absolute", opacity: "0.5" });
		expect(ref.current?.parentElement).toBe(box);
		expect(ref.current?.style.transform).toBe("translate(-50%, -50%) rotate(90deg)");
	});
});
