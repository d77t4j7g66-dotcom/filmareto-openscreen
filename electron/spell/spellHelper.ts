// The Greek spell check, from the macOS dictionary. `filmareto-spell` (electron/native/spell) reads
// a JSON list of words on stdin and prints the ones the dictionary rejects, with suggestions.
// The captions pane asks through the native bridge (`aiEdition.checkSpelling`), then marks those
// words as doubtful. A spell check that does not work is not an error the user can act on, so
// every failure here answers nothing, and says so once.

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

const HELPER_NAME = "filmareto-spell";

/** The most words one call sends: the first of the distinct ones. */
export const SPELL_MAX_WORDS = 5000;
/** A longer word is not a word. */
export const SPELL_MAX_WORD_LENGTH = 64;
const SPELL_TIMEOUT_MS = 10_000;
const SPELL_MAX_OUTPUT_BYTES = 1_000_000;
/** The helper sends at most this many; the answer is held to it too. */
const SPELL_MAX_GUESSES = 4;

/**
 * The Greek block and the polytonic one. A word with none of these is never sent: the Greek
 * dictionary rejects every English term, number and brand name, and they would all come back as
 * doubts.
 */
const GREEK_LETTER = /[Ͱ-Ͽἀ-῿]/;

let warned = false;

/** One line per process, whatever fails and however often: a missing helper is not news twice. */
function warnOnce(problem: string): void {
	if (warned) return;
	warned = true;
	console.warn(`[spell] ${problem}. The Greek spell check is off.`);
}

/**
 * `String.prototype.isWellFormed` (ES2024: Electron's engine has it, the repo's `lib` does not
 * declare it yet). False for a string with a lone surrogate.
 */
const isWellFormed = (text: string): boolean =>
	(text as string & { isWellFormed(): boolean }).isWellFormed();

/**
 * The distinct words worth asking about, in order: Greek, well formed (a lone surrogate, which a
 * transcript cut mid-character can leave, is not text the helper can read, and would fail the whole
 * question), up to 64 characters, up to 5000.
 */
function wordsToAsk(words: readonly string[]): string[] {
	const asked = new Set<string>();
	for (const word of words) {
		if (word.length > SPELL_MAX_WORD_LENGTH || !GREEK_LETTER.test(word) || !isWellFormed(word)) {
			continue;
		}
		asked.add(word);
		if (asked.size === SPELL_MAX_WORDS) break;
	}
	return [...asked];
}

/**
 * Where the helper is: next to the other native helpers in the packaged app's resources, or under
 * the app root when running from the checkout (`npm run dev`). Null when it was never built.
 */
function findHelper(): string | null {
	const arch = process.arch === "arm64" ? "darwin-arm64" : "darwin-x64";
	const roots = [process.resourcesPath, process.env.APP_ROOT].filter(
		(root): root is string => typeof root === "string" && root.length > 0,
	);
	for (const root of roots) {
		const candidate = path.join(root, "electron", "native", "bin", arch, HELPER_NAME);
		if (existsSync(candidate)) return candidate;
	}
	return null;
}

/** What the helper printed, held to the words that were sent. Null when it is not an answer. */
function parseAnswer(text: string, asked: ReadonlySet<string>): Record<string, string[]> | null {
	let raw: unknown;
	try {
		raw = JSON.parse(text);
	} catch {
		return null;
	}
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
	const answer: Record<string, string[]> = {};
	for (const [word, guesses] of Object.entries(raw)) {
		if (!asked.has(word) || !Array.isArray(guesses)) continue;
		answer[word] = guesses
			.filter((guess): guess is string => typeof guess === "string")
			.slice(0, SPELL_MAX_GUESSES);
	}
	return answer;
}

function runHelper(helper: string, words: string[]): Promise<Record<string, string[]>> {
	return new Promise((resolve) => {
		let timer: ReturnType<typeof setTimeout> | undefined;
		let settled = false;
		const finish = (answer: Record<string, string[]>, problem?: string): void => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			if (problem) warnOnce(problem);
			resolve(answer);
		};

		let child: ReturnType<typeof spawnHelper>;
		try {
			child = spawnHelper(helper);
		} catch (error) {
			finish({}, `could not start ${HELPER_NAME}: ${(error as Error).message}`);
			return;
		}
		timer = setTimeout(() => {
			child.kill("SIGKILL");
			finish({}, `${HELPER_NAME} took longer than ${SPELL_TIMEOUT_MS / 1000} s`);
		}, SPELL_TIMEOUT_MS);

		const chunks: Buffer[] = [];
		let bytes = 0;
		child.stdout.on("data", (chunk: Buffer) => {
			bytes += chunk.length;
			if (bytes > SPELL_MAX_OUTPUT_BYTES) {
				child.kill("SIGKILL");
				finish({}, `${HELPER_NAME} answered with more than ${SPELL_MAX_OUTPUT_BYTES} bytes`);
				return;
			}
			chunks.push(chunk);
		});
		// Drained, or a chatty helper would stall on a full pipe. Its message is for the log only.
		let stderr = "";
		child.stderr.on("data", (chunk: Buffer) => {
			if (stderr.length < 500) stderr += chunk.toString("utf8");
		});
		child.on("error", (error) => finish({}, `could not start ${HELPER_NAME}: ${error.message}`));
		child.on("close", (code) => {
			if (code !== 0) {
				finish({}, `${HELPER_NAME} exited with ${code}${stderr ? `: ${stderr.trim()}` : ""}`);
				return;
			}
			const answer = parseAnswer(Buffer.concat(chunks).toString("utf8"), new Set(words));
			if (answer) finish(answer);
			else finish({}, `${HELPER_NAME} did not answer with a JSON object`);
		});
		// A helper that died before reading its input makes this write fail with EPIPE; `close`
		// reports why, and an unhandled stream error would take the main process down.
		child.stdin.on("error", () => {
			// Nothing to do: the exit (or the timer) settles the call.
		});
		child.stdin.end(JSON.stringify(words));
	});
}

function spawnHelper(helper: string) {
	// An argument list, no shell: the words go on stdin and never near a command line.
	return spawn(helper, [], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
}

/**
 * Which of the words the Greek dictionary rejects, each with up to four suggestions:
 * `{ "Θεσαλονίκι": ["Θεσσαλονίκη"] }`. A word it knows is not in the answer.
 *
 * Send each word as `bareWord(text)` (`src/lib/ai-edition/captions/greekText.ts`): as written,
 * with its tonos and case, punctuation off. The dictionary rejects «Θεσσαλονικη» without the
 * tonos, so a flat form (`flat()` drops the accents) would come back as a misspelling. The answer
 * is keyed by the word exactly as it was sent: `captionDoubts` takes those keys unchanged as its
 * `misspelled` set.
 *
 * Only the words that could be Greek are sent (see `wordsToAsk`), and only on macOS. Anything
 * that goes wrong (no helper, an error, 10 s, an answer over 1 MB, an answer that is not JSON)
 * answers `{}`, and logs once per process.
 */
export async function checkSpelling(words: string[]): Promise<Record<string, string[]>> {
	if (process.platform !== "darwin") return {};
	const asked = wordsToAsk(words);
	if (asked.length === 0) return {};
	const helper = findHelper();
	if (!helper) {
		warnOnce(`${HELPER_NAME} is not installed`);
		return {};
	}
	return runHelper(helper, asked);
}
