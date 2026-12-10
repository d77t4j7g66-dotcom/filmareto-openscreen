import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	ALIGNER_STALL_MS,
	alignerPath,
	areModelsPresent,
	CTC_ALIGNERS,
	cachedAligner,
	ensureAligner,
	ensureModels,
	MODEL_STALL_MS,
	modelPaths,
	STT_MODELS,
	WHISPER_FILES,
} from "./modelManager";

describe("modelManager", () => {
	let dir: string;
	beforeEach(async () => {
		dir = await mkdtemp(path.join(tmpdir(), "stt-models-"));
	});
	afterEach(async () => {
		await rm(dir, { recursive: true, force: true });
	});

	it("exposes the whisper model descriptor with a single GGML file", () => {
		expect(STT_MODELS.whisper.cacheDir).toBe("whisper-ggml");
		expect(STT_MODELS.whisper.repoId).toBe("ggerganov/whisper.cpp");
		expect(STT_MODELS.whisper.files.length).toBe(1);
		expect(STT_MODELS.whisper.files[0].name).toBe("ggml-small-q8_0.bin");
		expect(STT_MODELS.whisper.files[0].expectedSha256).not.toBeNull();
		for (const f of STT_MODELS.whisper.files) {
			expect(f.approximateBytes).toBeGreaterThan(0);
			expect(f.url).toContain("huggingface.co");
			// Pinned to an immutable commit: resolving through `main` would let a
			// re-upload invalidate every cached model in the field at once.
			expect(f.url).toMatch(/\/resolve\/[0-9a-f]{40}\//);
		}
	});

	it("exposes the silero-vad model descriptor with a single GGML file", () => {
		expect(STT_MODELS["silero-vad"].cacheDir).toBe("whisper-ggml");
		expect(STT_MODELS["silero-vad"].repoId).toBe("ggml-org/whisper-vad");
		expect(STT_MODELS["silero-vad"].files.length).toBe(1);
		expect(STT_MODELS["silero-vad"].files[0].name).toBe("ggml-silero-v6.2.0.bin");
		expect(STT_MODELS["silero-vad"].files[0].expectedSha256).toBe(
			"2aa269b785eeb53a82983a20501ddf7c1d9c48e33ab63a41391ac6c9f7fb6987",
		);
		for (const f of STT_MODELS["silero-vad"].files) {
			expect(f.approximateBytes).toBeGreaterThan(0);
			expect(f.url).toContain("huggingface.co");
			expect(f.url).toMatch(/\/resolve\/[0-9a-f]{40}\//);
		}
	});

	it("modelPaths places the GGML file under the cache directory", () => {
		const paths = modelPaths(dir);
		expect(paths.whisper).toBe(path.join(dir, "whisper-ggml", "ggml-small-q8_0.bin"));
		expect(paths["silero-vad"]).toBe(path.join(dir, "whisper-ggml", "ggml-silero-v6.2.0.bin"));
	});

	it("modelPaths gives the file of the chosen size, and the small one by default", () => {
		const small = path.join(dir, "whisper-ggml", "ggml-small-q8_0.bin");
		const medium = path.join(dir, "whisper-ggml", "ggml-medium-q5_0.bin");
		expect(modelPaths(dir).whisper).toBe(small);
		expect(modelPaths(dir, "small").whisper).toBe(small);
		expect(modelPaths(dir, "medium").whisper).toBe(medium);
		expect(modelPaths(dir, "medium")["silero-vad"]).toBe(modelPaths(dir)["silero-vad"]);
	});

	it("describes the medium model by the digest the Hugging Face repo publishes for it", () => {
		// The LFS oid and size paths-info reports for this file at MODEL_REVISION, and the file the
		// DaVinci Resolve plugin already listens with.
		const medium = WHISPER_FILES.medium;
		expect(medium.name).toBe("ggml-medium-q5_0.bin");
		expect(medium.expectedSha256).toBe(
			"19fea4b380c3a618ec4723c3eef2eb785ffba0d0538cf43f8f235e7b3b34220f",
		);
		expect(medium.approximateBytes).toBe(539_212_467);
		expect(medium.url).toBe(
			"https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-medium-q5_0.bin",
		);
		// The default size is the one `STT_MODELS` has always listed.
		expect(WHISPER_FILES.small).toBe(STT_MODELS.whisper.files[0]);
	});

	it("areModelsPresent looks for the file of the chosen size", async () => {
		const small = modelPaths(dir, "small");
		await mkdir(path.dirname(small.whisper), { recursive: true });
		await writeFile(small.whisper, "dummy-small");
		expect(await areModelsPresent(dir, ["whisper"], "small")).toBe(true);
		expect(await areModelsPresent(dir, ["whisper"], "medium")).toBe(false);
		await writeFile(modelPaths(dir, "medium").whisper, "dummy-medium");
		expect(await areModelsPresent(dir, ["whisper"], "medium")).toBe(true);
	});

	it("areModelsPresent returns false when the model file is missing", async () => {
		expect(await areModelsPresent(dir)).toBe(false);
	});

	it("areModelsPresent returns true once the GGML files are present", async () => {
		const paths = modelPaths(dir);
		await mkdir(path.dirname(paths.whisper), { recursive: true });
		expect(await areModelsPresent(dir)).toBe(false);
		await writeFile(paths.whisper, "dummy-ggml");
		expect(await areModelsPresent(dir, ["whisper"])).toBe(true);
		expect(await areModelsPresent(dir)).toBe(false);
		await writeFile(paths["silero-vad"], "dummy-vad");
		expect(await areModelsPresent(dir)).toBe(true);
	});

	it("ensureModels succeeds when the file is already present (cache hit)", async () => {
		const paths = modelPaths(dir);
		await mkdir(path.dirname(paths.whisper), { recursive: true });
		const cached = Buffer.from("dummy-ggml");
		await writeFile(paths.whisper, cached);
		const originalSha = STT_MODELS.whisper.files[0].expectedSha256;
		STT_MODELS.whisper.files[0].expectedSha256 = createHash("sha256").update(cached).digest("hex");
		let fetches = 0;
		const fetcher: typeof fetch = async () => {
			fetches++;
			return new Response("should not be reached", { status: 200 });
		};
		try {
			await ensureModels({
				baseDir: dir,
				only: ["whisper"],
				fetcher,
				onProgress: () => undefined,
			});
			expect(fetches).toBe(0);
		} finally {
			STT_MODELS.whisper.files[0].expectedSha256 = originalSha;
		}
	});

	it("re-downloads a non-empty cached model when its checksum is wrong", async () => {
		const paths = modelPaths(dir);
		await mkdir(path.dirname(paths.whisper), { recursive: true });
		await writeFile(paths.whisper, "corrupt-cache");
		const replacement = Buffer.from("verified-ggml-weights");
		const originalSha = STT_MODELS.whisper.files[0].expectedSha256;
		STT_MODELS.whisper.files[0].expectedSha256 = createHash("sha256")
			.update(replacement)
			.digest("hex");
		let fetches = 0;
		const fetcher: typeof fetch = async () => {
			fetches++;
			return new Response(replacement, { status: 200 });
		};

		try {
			await ensureModels({ baseDir: dir, only: ["whisper"], fetcher });
			expect(fetches).toBe(1);
			expect(await readFile(paths.whisper)).toEqual(replacement);
			// The stale copy is displaced by the atomic rename, not quarantined
			// beside it: a `.bad` sibling would strand 264 MB nothing ever reaps.
			expect(existsSync(`${paths.whisper}.bad`)).toBe(false);
			expect(existsSync(`${paths.whisper}.partial`)).toBe(false);
		} finally {
			STT_MODELS.whisper.files[0].expectedSha256 = originalSha;
		}
	});

	it("never lets a mismatching download occupy the live model path", async () => {
		const paths = modelPaths(dir);
		const originalSha = STT_MODELS.whisper.files[0].expectedSha256;
		STT_MODELS.whisper.files[0].expectedSha256 = createHash("sha256")
			.update("the-weights-we-asked-for")
			.digest("hex");
		const served = Buffer.from("truncated-or-tampered-weights");
		const fetcher: typeof fetch = async () => new Response(served, { status: 200 });

		try {
			await expect(ensureModels({ baseDir: dir, only: ["whisper"], fetcher })).rejects.toThrow(
				/SHA-256 mismatch/,
			);
			expect(existsSync(paths.whisper)).toBe(false);
			expect(existsSync(`${paths.whisper}.partial`)).toBe(false);
		} finally {
			STT_MODELS.whisper.files[0].expectedSha256 = originalSha;
		}
	});

	it("keeps the cached model when the replacement download also mismatches", async () => {
		const paths = modelPaths(dir);
		await mkdir(path.dirname(paths.whisper), { recursive: true });
		await writeFile(paths.whisper, "the-only-copy-the-user-has");
		const originalSha = STT_MODELS.whisper.files[0].expectedSha256;
		STT_MODELS.whisper.files[0].expectedSha256 = createHash("sha256")
			.update("the-weights-we-asked-for")
			.digest("hex");
		const fetcher: typeof fetch = async () =>
			new Response(Buffer.from("also-wrong"), { status: 200 });

		try {
			await expect(ensureModels({ baseDir: dir, only: ["whisper"], fetcher })).rejects.toThrow(
				/SHA-256 mismatch/,
			);
			expect(await readFile(paths.whisper, "utf8")).toBe("the-only-copy-the-user-has");
		} finally {
			STT_MODELS.whisper.files[0].expectedSha256 = originalSha;
		}
	});

	describe("ensureModels with the larger model", () => {
		const vad = STT_MODELS["silero-vad"].files[0];
		const digest = (content: string) => createHash("sha256").update(content).digest("hex");
		// The digests are swapped for those of the bytes a test serves, and put back after it.
		let originals: { small: string | null; medium: string | null; vad: string | null };
		beforeEach(() => {
			originals = {
				small: WHISPER_FILES.small.expectedSha256,
				medium: WHISPER_FILES.medium.expectedSha256,
				vad: vad.expectedSha256,
			};
		});
		afterEach(() => {
			WHISPER_FILES.small.expectedSha256 = originals.small;
			WHISPER_FILES.medium.expectedSha256 = originals.medium;
			vad.expectedSha256 = originals.vad;
		});

		/** A fetcher that serves `bodies` by file name and records every URL it was asked for. */
		function server(bodies: Record<string, string>) {
			const urls: string[] = [];
			const fetcher: typeof fetch = async (input) => {
				const url =
					typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
				urls.push(url);
				const body = bodies[url.split("/").pop() ?? ""];
				return body ? new Response(body, { status: 200 }) : new Response("", { status: 404 });
			};
			return { urls, fetcher };
		}

		it("downloads the medium file and the VAD file, and nothing else", async () => {
			WHISPER_FILES.medium.expectedSha256 = digest("medium-weights");
			vad.expectedSha256 = digest("vad-weights");
			const { urls, fetcher } = server({
				"ggml-medium-q5_0.bin": "medium-weights",
				[vad.name]: "vad-weights",
			});
			const progress: Array<{ id: string; file: string; totalBytes: number }> = [];

			await ensureModels({
				baseDir: dir,
				size: "medium",
				fetcher,
				onProgress: (event) =>
					progress.push({ id: event.id, file: event.file, totalBytes: event.totalBytes }),
			});

			expect(urls).toEqual([WHISPER_FILES.medium.url, vad.url]);
			expect(await readFile(modelPaths(dir, "medium").whisper, "utf8")).toBe("medium-weights");
			expect(existsSync(modelPaths(dir, "small").whisper)).toBe(false);
			expect(await areModelsPresent(dir, undefined, "medium")).toBe(true);
			// The progress the editor shows is measured against the file being downloaded.
			expect(progress.find((event) => event.id === "whisper")).toMatchObject({
				file: "ggml-medium-q5_0.bin",
				totalBytes: 539_212_467,
			});
		});

		it("rejects a medium download whose digest is not the published one", async () => {
			WHISPER_FILES.medium.expectedSha256 = digest("the-weights-we-asked-for");
			const { fetcher } = server({ "ggml-medium-q5_0.bin": "tampered-weights" });

			await expect(
				ensureModels({ baseDir: dir, only: ["whisper"], size: "medium", fetcher }),
			).rejects.toThrow(/SHA-256 mismatch for ggml-medium-q5_0\.bin/);
			expect(existsSync(modelPaths(dir, "medium").whisper)).toBe(false);
			expect(existsSync(`${modelPaths(dir, "medium").whisper}.partial`)).toBe(false);
		});

		it("downloads the small file by default, never the medium one", async () => {
			WHISPER_FILES.small.expectedSha256 = digest("small-weights");
			const { urls, fetcher } = server({ "ggml-small-q8_0.bin": "small-weights" });

			await ensureModels({ baseDir: dir, only: ["whisper"], fetcher });

			expect(urls).toEqual([WHISPER_FILES.small.url]);
			expect(existsSync(modelPaths(dir, "medium").whisper)).toBe(false);
		});

		it("does not download a size again once it is on disk, whichever size was used last", async () => {
			WHISPER_FILES.small.expectedSha256 = digest("small-weights");
			WHISPER_FILES.medium.expectedSha256 = digest("medium-weights");
			await mkdir(path.dirname(modelPaths(dir).whisper), { recursive: true });
			await writeFile(modelPaths(dir, "small").whisper, "small-weights");
			await writeFile(modelPaths(dir, "medium").whisper, "medium-weights");
			const { urls, fetcher } = server({});

			for (const size of ["medium", "small", "medium"] as const) {
				await ensureModels({ baseDir: dir, only: ["whisper"], size, fetcher });
			}

			expect(urls).toEqual([]);
		});
	});

	describe("a model download that stops or is cancelled", () => {
		const medium = () => modelPaths(dir, "medium").whisper;
		/** A body that sends a few bytes, then nothing, ever. */
		const stalledBody = () =>
			new Response(
				new ReadableStream<Uint8Array>({
					start(controller) {
						controller.enqueue(new Uint8Array(8));
					},
				}),
				{ status: 200 },
			);
		const original = WHISPER_FILES.medium.expectedSha256;
		afterEach(() => {
			WHISPER_FILES.medium.expectedSha256 = original;
		});

		it("gives up on a download that stops sending after the same 30 s as an aligner", () => {
			expect(MODEL_STALL_MS).toBe(30_000);
			expect(MODEL_STALL_MS).toBe(ALIGNER_STALL_MS);
		});

		it("fails a stalled download, leaves no partial file, and downloads again on the next attempt", async () => {
			await expect(
				ensureModels({
					baseDir: dir,
					only: ["whisper"],
					size: "medium",
					stallMs: 50,
					fetcher: async () => stalledBody(),
				}),
			).rejects.toThrow(/stalled/);
			expect(existsSync(medium())).toBe(false);
			expect(existsSync(`${medium()}.partial`)).toBe(false);

			WHISPER_FILES.medium.expectedSha256 = createHash("sha256").update("medium").digest("hex");
			let fetches = 0;
			await ensureModels({
				baseDir: dir,
				only: ["whisper"],
				size: "medium",
				fetcher: async () => {
					fetches++;
					return new Response("medium", { status: 200 });
				},
			});
			expect(fetches).toBe(1);
			expect(await readFile(medium(), "utf8")).toBe("medium");
		});

		it("stops when its signal aborts, mid-body, and leaves no partial file", async () => {
			const controller = new AbortController();
			const download = ensureModels({
				baseDir: dir,
				only: ["whisper"],
				size: "medium",
				signal: controller.signal,
				fetcher: async () => stalledBody(),
			});
			setTimeout(() => controller.abort(new Error("cancelled")), 20);
			await expect(download).rejects.toThrow("cancelled");
			expect(existsSync(medium())).toBe(false);
			expect(existsSync(`${medium()}.partial`)).toBe(false);
		});
	});

	it("ensureModels downloads the missing GGML file with progress", async () => {
		const paths = modelPaths(dir);
		const originalSha = STT_MODELS.whisper.files[0].expectedSha256;
		STT_MODELS.whisper.files[0].expectedSha256 = null;

		const progressCalls: Array<{
			id: string;
			file: string;
			bytes: number;
		}> = [];
		let fetches = 0;

		const fetcher: typeof fetch = async (input) => {
			fetches++;
			// ensureModels passes a plain string URL, but a `typeof fetch` stub has to
			// honour the whole signature (string | URL | Request).
			const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
			const content = Buffer.from(`content-for-${url.split("/").pop()}`);
			return new Response(content, { status: 200 });
		};

		try {
			await ensureModels({
				baseDir: dir,
				only: ["whisper"],
				fetcher,
				onProgress: (ev) => {
					progressCalls.push({
						id: ev.id,
						file: ev.file,
						bytes: ev.downloadedBytes,
					});
				},
			});

			expect(fetches).toBe(1);
			const s = await stat(paths.whisper);
			expect(s.size).toBeGreaterThan(0);
			expect(progressCalls.length).toBeGreaterThanOrEqual(1);
			expect(progressCalls[0].file).toBe("ggml-small-q8_0.bin");
		} finally {
			STT_MODELS.whisper.files[0].expectedSha256 = originalSha;
		}
	});

	it("ensureModels surfaces 4xx errors immediately instead of retrying", async () => {
		let fetches = 0;
		const fetcher: typeof fetch = async () => {
			fetches++;
			return new Response("auth required", {
				status: 401,
				statusText: "Unauthorized",
			});
		};

		await expect(
			ensureModels({
				baseDir: dir,
				only: ["whisper"],
				fetcher,
				onProgress: () => undefined,
			}),
		).rejects.toThrow(/HTTP 401/);

		expect(fetches).toBe(1);
	});

	it("ensureModels retries transient 5xx errors with bounded backoff", async () => {
		const originalSha = STT_MODELS.whisper.files[0].expectedSha256;
		STT_MODELS.whisper.files[0].expectedSha256 = null;
		const attempts: number[] = [];
		const fetcher: typeof fetch = async () => {
			attempts.push(attempts.length + 1);
			if (attempts.length <= 1) {
				return new Response("busy", {
					status: 503,
					statusText: "Service Unavailable",
				});
			}
			return new Response(Buffer.from("ggml weights"), { status: 200 });
		};

		try {
			await ensureModels({
				baseDir: dir,
				only: ["whisper"],
				fetcher,
				onProgress: () => undefined,
			});
			expect(attempts).toHaveLength(2);
		} finally {
			STT_MODELS.whisper.files[0].expectedSha256 = originalSha;
		}
	});

	describe("CTC aligners", () => {
		it("pins every aligner to a digest and names its upstream revision", () => {
			for (const file of Object.values(CTC_ALIGNERS)) {
				expect(file.expectedSha256).toMatch(/^[0-9a-f]{64}$/);
				expect(file.source).toMatch(/@[0-9a-f]{40}$/);
				// Hosted under a `v0.0.0-*` release tag, never a moving one.
				expect(file.url).toMatch(/\/releases\/download\/v0\.0\.0-[^/]+\//);
			}
		});

		it("has none for a language it does not cover, prototype keys included", async () => {
			expect(alignerPath(dir, "de")).toBeNull();
			expect(alignerPath(dir, "constructor")).toBeNull();
			expect(await ensureAligner({ baseDir: dir, language: "de" })).toBeNull();
		});

		it("downloads, verifies and returns the aligner of a covered language", async () => {
			const bytes = Buffer.from("gguf weights");
			const original = CTC_ALIGNERS.fr.expectedSha256;
			CTC_ALIGNERS.fr.expectedSha256 = createHash("sha256").update(bytes).digest("hex");
			try {
				const file = await ensureAligner({
					baseDir: dir,
					language: "fr",
					fetcher: async () => new Response(bytes, { status: 200 }),
				});
				expect(file).toBe(alignerPath(dir, "fr"));
				expect(await readFile(file as string)).toEqual(bytes);
			} finally {
				CTC_ALIGNERS.fr.expectedSha256 = original;
			}
		});

		it("refuses a download whose digest does not match", async () => {
			await expect(
				ensureAligner({
					baseDir: dir,
					language: "en",
					fetcher: async () => new Response("tampered", { status: 200 }),
				}),
			).rejects.toThrow(/SHA-256 mismatch/);
			expect(existsSync(alignerPath(dir, "en") as string)).toBe(false);
		});

		/** A body that sends a few bytes, then nothing, ever. */
		const stalledBody = () =>
			new Response(
				new ReadableStream<Uint8Array>({
					start(controller) {
						controller.enqueue(new Uint8Array(8));
					},
				}),
				{ status: 200 },
			);

		it("aborts a download that stops sending, and leaves no partial file", async () => {
			const file = alignerPath(dir, "fr") as string;
			await expect(
				ensureAligner({
					baseDir: dir,
					language: "fr",
					stallMs: 50,
					fetcher: async () => stalledBody(),
				}),
			).rejects.toThrow(/stalled/);
			expect(existsSync(file)).toBe(false);
			expect(existsSync(`${file}.partial`)).toBe(false);
		});

		it("stops when its signal aborts, mid-body or between attempts", async () => {
			const controller = new AbortController();
			const download = ensureAligner({
				baseDir: dir,
				language: "fr",
				signal: controller.signal,
				fetcher: async () => stalledBody(),
			});
			setTimeout(() => controller.abort(new Error("cancelled")), 20);
			await expect(download).rejects.toThrow("cancelled");

			// A 503 puts it in a backoff of seconds: the abort must not wait for it.
			const again = new AbortController();
			const started = Date.now();
			const retrying = ensureAligner({
				baseDir: dir,
				language: "fr",
				signal: again.signal,
				fetcher: async () => new Response("busy", { status: 503 }),
			});
			setTimeout(() => again.abort(new Error("quit")), 20);
			await expect(retrying).rejects.toThrow("quit");
			expect(Date.now() - started).toBeLessThan(1000);
		});

		it("verifies a cached copy without the network", async () => {
			expect(await cachedAligner(dir, "fr")).toBeNull();
			const file = alignerPath(dir, "fr") as string;
			const bytes = Buffer.from("gguf weights");
			await mkdir(path.dirname(file), { recursive: true });
			await writeFile(file, bytes);
			// Present but not the pinned bytes: not usable.
			expect(await cachedAligner(dir, "fr")).toBeNull();
			const original = CTC_ALIGNERS.fr.expectedSha256;
			CTC_ALIGNERS.fr.expectedSha256 = createHash("sha256").update(bytes).digest("hex");
			try {
				expect(await cachedAligner(dir, "fr")).toBe(file);
			} finally {
				CTC_ALIGNERS.fr.expectedSha256 = original;
			}
		});
	});
});
