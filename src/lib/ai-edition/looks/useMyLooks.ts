// The owner's own looks, for the Captions pane: the list that `looks.json` holds, and the two things
// the pane does to it. The file is read through the native bridge (`looks` domain), so every look
// that comes back has been through `readLook`.
//
// Failures do not throw: the message lands in `error` (the pane words it) and the list stays as it
// was. Calls run one after the other, so a second save of the same name sees the first and replaces
// it instead of adding a second look.

import { useCallback, useEffect, useRef, useState } from "react";
import { nativeBridgeClient } from "@/native/client";
import { myLookFrom } from "./mine";
import type { Look } from "./model";

export interface MyLooks {
	/** The own looks, in the order of the file. Empty until the first answer. */
	looks: Look[];
	/** What the last call failed with, or null when it worked. */
	error: string | null;
	/**
	 * Saves a copy of `source` under `name` as an own look. A name an own look already has
	 * (case-insensitive) replaces that look. Never rejects: an empty name or a refusal sets `error`.
	 */
	saveFrom(source: Look, name: string): Promise<void>;
	/** Removes the own look with this id. Never rejects. */
	remove(id: string): Promise<void>;
}

function messageOf(failure: unknown): string {
	return failure instanceof Error ? failure.message : String(failure);
}

export function useMyLooks(): MyLooks {
	const [looks, setLooks] = useState<Look[]>([]);
	const [error, setError] = useState<string | null>(null);
	const mounted = useRef(true);
	const queue = useRef<Promise<void>>(Promise.resolve());

	useEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
		};
	}, []);

	/** One call at a time, in the order asked; the answer, a list, replaces the state. */
	const run = useCallback((work: () => Promise<Look[]>): Promise<void> => {
		const next = queue.current.then(async () => {
			try {
				const answer = await work();
				if (!mounted.current) return;
				setLooks(answer);
				setError(null);
			} catch (failure) {
				if (mounted.current) setError(messageOf(failure));
			}
		});
		queue.current = next;
		return next;
	}, []);

	useEffect(() => {
		void run(() => nativeBridgeClient.looks.list());
	}, [run]);

	const saveFrom = useCallback(
		(source: Look, name: string) =>
			run(async () => {
				// The names to match are the file's as it is now, not as the pane last saw it.
				const existing = await nativeBridgeClient.looks.list();
				return nativeBridgeClient.looks.save(myLookFrom(source, name, existing));
			}),
		[run],
	);

	const remove = useCallback((id: string) => run(() => nativeBridgeClient.looks.delete(id)), [run]);

	return { looks, error, saveFrom, remove };
}
