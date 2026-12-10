# Transcription and captions

OpenScreen turns recorded audio into on-device text, and renders that text as
captions over both the preview and the export. The recogniser runs natively on
the desktop — no network calls, no Python — and feeds a single transcript per
asset into a caption layer that derives its cues on every render. Code lives
in `electron/stt/` (main-process STT pipeline), `electron/native/whisper-stt/`
(the C++ helper that links whisper.cpp directly), and
`src/lib/ai-edition/captions/` (the caption layer that derives its cues from
the transcript).

## Pipeline

```mermaid
flowchart LR
    Z["Asset added<br/>(import or recording)"] -- "sync()" --> Y["transcriptionStore queue<br/>(src/lib/ai-edition/store/transcriptionStore.ts)"]
    Y -- "one job at a time" --> A["Recorded audio"]
    A -- "file path" --> B["transcribeAsset<br/>(src/lib/ai-edition/document/transcribe.ts)"]
    B -- "IPC: source path + language" --> C["SttManager<br/>(electron/stt/index.ts)<br/>ffmpeg: mono 16 kHz"]
    C -- "POST /inference (WAV)" --> D["whisper-stt-server<br/>(electron/native/whisper-stt/)"]
    D -- "VAD cut + whisper_full() + DTW" --> E["SttTranscribeResponse<br/>(segments + wordSegments)"]
    E --> C
    C -- "IPC return" --> B
    B --> F["AxcutTranscript<br/>on document.transcripts[]"]
    F --> G["deriveCaptionCues<br/>(src/lib/ai-edition/captions/cues.ts)"]
    G -- "CaptionCue[]<br/>(virtual ms)" --> H["captionCuesToTextRegions<br/>(synthetic text regions)"]
    H -- "annotation path<br/>(scene description)" --> I["Native compositor<br/>(preview AND export)"]
```

The renderer pieces — `transcribeSourceFileToSegments`
(`src/lib/captioning/transcribe.ts`) called from `transcribeAsset`
(`src/lib/ai-edition/document/transcribe.ts`) — are a thin IPC adapter: the
file path crosses to the main process, which decodes it with ffmpeg
(`electron/stt/extractAudio.ts`), the helper does the recognition, and the
result is mapped back onto the `AxcutTranscript` shape the rest of the editor
reads. From the moment that transcript is persisted, captions and the words
they show cannot drift — captions are a derived view, not a parallel store.

## Auto-transcription

Recognition is local and free, so the editor does not wait to be asked: every
asset in the document gets a transcript on its own. The queue lives in
[`src/lib/ai-edition/store/transcriptionStore.ts`](../../src/lib/ai-edition/store/transcriptionStore.ts),
mounted once by the shell through `useAutoTranscription()`, and it is the only
thing that calls `transcribeAsset`.

Why it exists at all: "Smart cuts with AI" (and captions, and the transcript
pane) need a transcript, but nothing produced one until the user found the
Media tab or the transcript pane and pressed a button. The obvious first click
was therefore also the one that could not work. Now the button is either ready,
or it says what it is waiting for.

What the store owns and what it does not:

- **The document owns the transcript.** `document.transcripts[]` is still the
  source of truth for "is there one"; the store only owns the JOB (queued /
  running / failed + the phase for the spinner). `deriveAssetStatus`
  ([`transcription/status.ts`](../../src/lib/ai-edition/transcription/status.ts))
  folds the two into the single status the UI renders, and
  `resolveTranscriptGate` folds a set of those into the ready / pending /
  blocked verdict that enables or disables a transcript-dependent action.
  A stored transcript **outranks a failed job**: a regenerate that dies on a
  whisper restart leaves the previous transcript in place and usable, and
  reading that asset as "failed" would have disabled Smart cuts for the rest of
  the session over a transcript sitting right there.
- **Gates are resolved over the assets the TIMELINE plays**
  (`transcriptRelevantAssetIds`), never over `project.primaryAssetId`. In a
  recording project the primary asset is the screen capture — frequently the
  silent one — so a primary-scoped answer had the transcript and captions panes
  announce "this media has no audio track" for a project whose actual footage
  was mid-transcription. `requestTimelineTranscripts` is the matching action for
  the panes' one button: every timeline asset that still lacks a transcript,
  skipping the ones already known to be silent and waiting on (rather than
  duplicating) a run the background pass already has in flight.
- **One run at a time.** whisper-server is a single process, so the pump is a
  sequential loop, not a fan-out.
- **The auto pass never loops.** `sync` enqueues an asset only when it has no
  transcript, no job entry (queued / running / failed alike) and no persisted
  failure, and a job is deleted only after the save that carries its transcript
  has resolved. Since `sync` runs on every document change — including the one
  the run itself produces — that guard is what keeps it from re-triggering.
- **Silence is remembered, glitches are not.** A media with no audio track (a
  screen recording captured with no mic and no system audio) fails the same way
  every time, so the verdict is written to `asset.transcriptionFailure` and the
  auto pass skips it on the next load instead of re-extracting its audio to
  rediscover it. Everything else stays in memory for the session and is retried
  on the next load. A successful manual retry clears the stored verdict in the
  same save that writes the transcript. The verdict is read off the exception
  MESSAGE (`classifyTranscriptionError`), because `ipcRenderer.invoke` rebuilds a
  plain `Error` and drops the class — so a new decoder phrasing has to be added
  there or its silence gets filed as a generic failure, which is issue #628.
- **No local engine, no background pass.** Without `window.electronAPI.stt`
  (browser preview, e2e shim) nothing is queued; a manual request still runs.

What each state means in the UI: a spinner and "Transcribing…" while queued or
running, the media-card dot green (ready) / amber (silent or no speech) / red
(failed) via
[`TranscriptionStatus.tsx`](../../src/components/ai-edition/TranscriptionStatus.tsx),
and — the point of the whole thing — a disabled "Smart cuts" entry whose
subtitle is the reason rather than "With AI".

### One phase, including the first-run model download

On a fresh install the GGML model (~264 MB) is not on disk. It is fetched by
`SttManager.prepare()` **inside** the `stt:transcribe` IPC call — i.e. inside a
run this store has already marked `running` — so the user sees one single busy
phase that simply takes longer the first time. That is deliberate: no separate
"downloading" step, no progress bar to stare at, and nothing that looks
clickable in the meantime (`phase: "model"` is emitted by the main process but
deliberately not forwarded to the renderer by `transcribeAsset`). Nothing in the
renderer imposes a timeout that a slow download could trip: the preload does a
bare `ipcRenderer.invoke`, `fetchWithRetry` has no per-request deadline, and
whisper-server's 30 s readiness budget only starts once the download resolved.

The word aligner (§ Word-level alignment, step 5) is not part of that phase: it
is fetched in the background the first time a transcription on a GPU detects English or
French (109 or 348 MB), and no chunk ever waits for it.

Three edges make that promise hold, and each is load-bearing:

- **A failed setup is not cached.** `SttManager.init` used to memoise the
  rejected `prepare()` promise, so one dropped connection during the first
  download failed every later transcription in the session — including the retry
  the editor offers — until the app was restarted. It now clears the slot on
  failure ([`electron/stt/index.ts`](../../electron/stt/index.ts)).
- **A transient failure stops the queue** instead of walking the remaining
  assets into the same wall: they inherit the verdict (one toast, one retry
  affordance) rather than each spending a full retry budget.
- **Read-only is scoped per asset.** The transcript pane's blocks go read-only
  only for the asset whose transcript is being rewritten, and say so (spinner +
  "Transcribing…" + dimmed stream). A timeline-wide flag made every other
  clip's word stream swallow Backspace and hover-bin clicks in silence for the
  whole background pass.

Audio extraction never runs in the renderer. There is no renderer decode to fall
back on: it read the whole file on the UI thread, froze the editor at open, and
the CLI's hidden runner was not even allowed to read the file. An install with
no ffmpeg fails with "ffmpeg is missing", in the editor, the CLI and MCP alike;
every package ships one, and `before-pack` refuses a macOS or Linux payload
without it.

## The STT engine

The recogniser is **whisper.cpp**, embedded as a static library inside one
helper executable per desktop platform. whisper.cpp picks the actual compute
backend at runtime — Metal on Apple Silicon, Vulkan on Windows and Linux, CPU
fallback when no usable GPU or driver is present — so the renderer only knows
which backend the helper bound by reading the response's `backend` field
([`electron/stt/transcriptionContract.ts`](../../electron/stt/transcriptionContract.ts)).
There is no OS-side GPU probing; `electron/stt/gpuDetector.ts` resolves the
per-platform binary name only, and the real backend is corrected from the
helper's `/inference` JSON.

Why whisper.cpp, in one paragraph: a single C++ dependency with native DTW
token timestamps for word-level timing and portable runtime device selection
that covers Metal, Vulkan and CPU in one binary. `whisper_full()` does its own
long-form windowing over anything longer than 30 s, so no manual windowing is
required on our side — OpenScreen chunks anyway, for progress and retry
boundaries rather than for correctness (see § Long-form recordings). Validation
data — backend-by-backend WER and real-time factors — lives in
[`tools/stt-eval/whispercpp-dtw-poc/REPORT.md`](../../tools/stt-eval/whispercpp-dtw-poc/REPORT.md).

### Per-platform backend

The binary is named `whisper-stt-server` (`.exe` on Windows) on **every**
platform — the backend is a build-time flag, not a file name, and
`binaryNameForBackend`
([`electron/stt/gpuDetector.ts`](../../electron/stt/gpuDetector.ts))
returns that single name. What varies is which backend was compiled in:

| Platform | Backend compiled in | Runtime device candidates |
|---|---|---|
| macOS arm64 | Metal (`-DOSC_ENABLE_METAL=ON`) | Metal, CPU |
| macOS x64 | CPU only | CPU |
| Windows x64 | Vulkan (`-DOSC_ENABLE_VULKAN=ON`) | Vulkan, CPU |
| Linux x64 | Vulkan (`-DOSC_ENABLE_VULKAN=ON`) | Vulkan, CPU |

whisper.cpp chooses the device in `whisper_backend_init`; the helper reports
what actually bound (via `ggml_backend_dev_name()`) and `SttManager` returns
it verbatim in the response.

> `ggml_backend_dev_name()` returns a *device* name carrying an index —
> `Vulkan0`, `CUDA0`, `MTL0` — not the backend's title. Metal is the trap:
> ggml-metal builds its device name from `GGML_METAL_NAME` (`"MTL"`), so the
> string `"Metal"` appears nowhere in it. `detect_active_backend()` matched
> `"Metal"` and therefore reported `whispercpp-cpu` on every Apple Silicon run
> while the Metal backend was in fact bound. It now matches `MTL` and filters on
> `ggml_backend_dev_type()` being GPU/IGPU, which also drops ggml-blas
> (Accelerate on macOS, device type ACCEL) from consideration.

### Word-level alignment (DTW token timestamps, then a CTC aligner)

0. **Speech only** — when the Silero VAD model is on disk (`ggml-silero-v6.2.0.bin`,
   downloaded next to the whisper model), the helper cuts the silence out of
   the upload before whisper sees it, the way whisper.cpp's own VAD does: each
   speech stretch plus 0.1 s of tail, 0.1 s of silence between stretches. It
   keeps the map, and every time below goes back through it onto the upload's
   clock. The stretches are returned as `speech` for steps 5 and 6.
   > **Not whisper_full's `vad` param.** whisper.cpp 1.9.1 maps its *segment*
   > times back onto the original audio but not its token times, `t_dtw`
   > included, so every word came back early by all the silence removed before
   > it: 13 s into a 25 s clip. That shipped in 2.0.0-rc.1, and the harness
   > missed it (times were monotonic and inside the clip, just wrong); it now
   > checks that every word starts inside a stretch of speech.
   >
   > **The VAD runs on the CPU, always.** Asked for the GPU on Vulkan, 1.9.1
   > puts the VAD weights in a Vulkan buffer, finds no GPU for the VAD's own
   > backend and aborts in ggml (`0xC0000409`), so `SttManager` relaunched the
   > helper with `--cpu` and every transcription lost its GPU.
1. **Decode** — `whisper_full()` runs with the default sampling parameters
   (`WHISPER_SAMPLING_GREEDY`), returning phrase segments plus a per-token
   array.
2. **DTW timestamp** — every non-special token carries `t_dtw` in
   centiseconds from whisper.cpp's native DTW
   (`dtw_token_timestamps=true`, `dtw_aheads_preset` set from the model file
   (see the alignment heads below), `flash_attn=false`, which together are the
   prerequisites for DTW to actually run). `t_dtw == -1` is the DTW-inactive guardrail: the helper
   fails the request rather than emit zero-quality timestamps.
   **The DTW pass is ours, not upstream's.** whisper.cpp teacher-forces the
   decoded BPE tokens a second time and aligns their cross-attention on the
   audio. [`whisper-patches/char-dtw.cpp`](../../electron/native/whisper-stt/whisper-patches/char-dtw.cpp)
   replaces that pass and feeds the text back **one character per decoder
   row** instead ("Whisper Has an Internal Word Aligner", arXiv 2509.09987),
   so a boundary falls on the row of the space or letter where the next word
   starts, not on the edge of a multi-letter token. `CMakeLists.txt` splices it
   into a build-tree copy of `whisper.cpp`; the fetched source is never edited,
   and bumping `WHISPER_REF` fails the configure if the code it replaces moved.
   What it does differently, each measured on the harness below:
   - the heads' attention is averaged and each audio frame scaled to unit L2
     norm, as in the paper. Upstream's z-score and median filter do worse on
     characters, and the median filter was most of the pass's CPU time;
   - French drops one silent final consonant per word (*vais*, *vous*,
     *plaît*) before aligning. Its row otherwise holds the start of the next
     word: +60 to +140 ms on the word after it;
   - the decoder has 448 positions. A window too long as characters is
     aligned in several passes, each with one stretch as characters and the
     rest of the window as BPE tokens;
   - the alignment heads are the model's own preset, read from the model file.
     whisper.cpp ships one list of heads per model (`WHISPER_AHEADS_SMALL`,
     `_MEDIUM`, ...) and only refuses heads that lie outside the model, so a
     list for another model loads without a word and aligns on the wrong
     heads. The helper hard-coded SMALL's, which is right for the `small`
     model and wrong for `medium`: on a Greek clip with exact word onsets (the
     TTS engine's own markers, 8.9 s, no aligner for Greek) the median start
     was 89 ms early, a phrase start 364 ms early, and 12 of 19 words within
     100 ms, against 24 ms, 124 ms and 18 of 19 for `small`.
     [`dtw_preset.h`](../../electron/native/whisper-stt/src/dtw_preset.h)
     reads the GGML header before the context is created (the layer counts,
     the vocabulary size and the mel bins, the same bytes whisper.cpp types a
     model from) and maps an exact whisper shape to its preset: 4 layers tiny,
     6 base, 12 small, 24 medium (each with its `.en` variant when the
     vocabulary has 51864 tokens), 32 large (v2, or v3 and v3-turbo by their
     128 mel bins). Any other shape, or a header it cannot read, keeps SMALL,
     so no model that loaded before stops loading. The helper logs one line,
     `DTW alignment heads: MEDIUM (model header: ...)`. With the medium model
     on MEDIUM's heads the same clip gives a median of 37 ms, the three phrase
     starts 5 ms early, 44 ms early and 45 ms late (a late start clips the
     word's attack), and 15 of 19 words within 100 ms (its mean is now 41 ms
     late, the small model's 32 ms early), and `small` is unchanged to the
     millisecond. One clip, one voice: it is a check that the heads are the
     right ones, not a calibration. The character-level pass was tuned on
     `small` too;
   - picking the ten heads with the most concentrated attention per window out
     of all 144, as the paper does, chose nearly the same ten every time and
     scored worse than SMALL's on `small` (inner median 24 ms, phrase starts
     82% within 50 ms).
3. **Word grouping** — BPE tokens join into a single word whenever the
   detokenized text begins with a space, or at the first token of the
   segment.
4. **Word range** — a token's `t_dtw` marks where it **ends**, not where it
   starts. In `whisper_exp_compute_token_level_timestamps_dtw` (whisper.cpp
   1.9.1) the alignment rows start at `<|notimestamps|>`, whose output is text
   token 0, and `t_dtw[k]` is written when the DTW path enters row *k+1*: the
   row that predicts token *k+1*. So:
   - `word.start` = `t_dtw` of the text token **before** the word's first
     token. The previous token carries across segments; the request's very
     first word has none and falls back to its own first token.
   - `word.end` = `t_dtw` of the word's **last** token.
   - `word.anchor` = `t_dtw` of the word's first token. It always lies inside
     the word, and only decides which stretch of speech owns it (steps 5 and 6).

   The result is a monotonic, gap-free timeline of word ranges on the upload's
   clock. Taking the first token's `t_dtw` as the start, as the helper did
   before, put every word one token late: +175 ms median on the TTS corpus
   below, and a median 200 ms on a real French take. The repo's DTW POC saw
   the same thing as whisper.cpp's `t_dtw` matching faster-whisper's word
   **end** (`tools/stt-eval/whispercpp-dtw-poc/REPORT.md`).
5. **Re-time the words on a CTC aligner** (issue #948, phase 3) — when the
   chunk ran on a GPU and the language whisper detected has an aligner, a wav2vec2 model fine-tuned for CTC scores
   every 20 ms frame of the speech against every letter, and
   [`electron/stt/ctcAlign.ts`](../../electron/stt/ctcAlign.ts) forces
   whisper's own words through those scores:
   - **The helper only scores.** `POST /emissions` (same WAV, the aligner's
     GGUF path, the regions to score: each stretch of speech ±0.3 s, merged)
     answers the log-probabilities per frame
     ([`ctc_aligner.cpp`](../../electron/native/whisper-stt/src/ctc_aligner.cpp),
     a wav2vec2 forward pass on ggml, on the GPU whisper uses). It is a
     separate request so the stage stays separate: it reads whisper's words,
     whatever produced their times.
   - **Spelling.** Each word is lowercased (uppercased for the English model),
     its apostrophes normalised, its punctuation dropped, and an accent the
     vocabulary lacks falls back to the base letter. A word that cannot be
     spelled (digits, `€`, another script) becomes one wildcard token that
     scores as the frame's best letter, so it holds its place and its
     neighbours stay aligned. The vocabulary's word delimiter `|` goes between
     words.
   - **Viterbi** over the frames of each stretch (the one that owns the words
     by `anchor`, as in step 6), then calibration: CTC is sure of a letter a
     little after the sound starts and before it ends, so a word starts 45 ms
     before its first letter's frame and ends 25 ms after its last one. Where
     the two estimates cross inside continuous speech, the boundary is their
     midpoint. Next to a pause (a gap of 100 ms or more between letters) the
     edges move further out, 60 ms before and 150 ms after, both capped at
     mid-pause: early there is silence, late is an audible attack.
   - **GPU only.** On the CPU the forward pass would add 29% (English) to 58%
     (French) to a transcription, against 9 to 14% on Vulkan, for a gain over
     step 2's character-level DTW that is not worth that there. A chunk whisper
     ran on the CPU skips this step, and a CPU-only machine never downloads the
     model.
   - **Fallback.** CPU, no aligner for the language, a download not landed yet or
     failed, a helper without `/emissions`, a stretch whose letters do not fit in
     its frames: the words keep the times of step 4. Step 6 runs either way.
6. **Anchor phrase edges on the speech** —
   [`electron/stt/snapWordBoundaries.ts`](../../electron/stt/snapWordBoundaries.ts)
   leaves boundaries inside a phrase alone: they are within ~15 ms of the audio
   already, and an energy snap on top of them drags correct boundaries early.
   The edges of a phrase are different. The token before a phrase's first word
   is the previous phrase's last one, so that word starts in the pause, as
   early as the previous phrase's end; a word that opens a decode window starts
   late on its own first token. Its last word ends on the last token DTW
   aligned, short of the speech or past it into the pause. With `speech`:
   - the first real word of each stretch starts on the stretch's onset, pulled
     back when it is late and clamped forward when it is early;
   - its last real word ends on the offset, and the punctuation closing the
     phrase collapses to a point there;
   - a stretch owns the words whose `anchor` falls in it or in the 0.1 s tail
     the helper keeps past its offset (`ownWords`, which step 5 reads too);
   - except a word that ends a sentence (`.`, `!`, `?`, `…`, full-width forms
     included) anchored in the pause, before the next stretch's speech: it
     closes the stretch before it, with its punctuation. DTW put "happened."
     of "…as if nothing happened. The transcript…" there on an rc.6 take, so
     the next stretch put it on its onset, after "The", as a 20 ms word, and
     the aligner looked for it in "The"'s audio (issue #948). A one-word
     sentence anchored inside the next speech ("Heaven!") still opens it;
     moving those too cost phrase deletes on LibriSpeech;
   - last, starts are made monotonic and no word ends before it starts: a
     start past the next word's comes back to it.

   Words own the speech, never the pause: deleting a phrase's last word keeps
   the pause after it. `MAX_ANCHOR_SEC` bounds the stretching only: a word more
   than 1 s past an edge is more likely the neighbour of one whisper dropped,
   and is left alone.

> Why this matters beyond caption timing: the transcript editor turns a word
> selection into a trim of exactly `[firstWord.startSec, lastWord.endSec]`,
> so a late boundary leaves the attack of the first removed word audible and
> an early one bites into the kept word next to it.

**Measuring it** — [`tools/stt-eval/word-timing/`](../../tools/stt-eval/word-timing/README.md)
scores the helper and this post-pass against a Windows-TTS corpus with exact
word times (27 min of French and English narration, clean and noisy):
boundary error by position, and the audible residue and clipping of deleting
one word or one phrase. Issue #948 has the method, the baseline and the plan.
The same harness scores real read speech: 46 min of LibriSpeech test-clean
(40 speakers, English) against Montreal Forced Aligner word times, which are
themselves about 10 to 20 ms from a human's.

| Pipeline | Inner start: median / P90 / within 50 ms | Phrase-initial start within 50 ms | One-word delete: clean cuts | Phrase delete: clean |
|---|---|---|---|---|
| First-token start + 150 ms RMS snap + VAD edges (before #948), TTS | 105 / 275 ms / 32% | 83% | 5% | 84% |
| Previous-token start + two-way VAD edges (phase 1), TTS | 31 / 125 ms / 64% | 89% | 19% | 88% |
| Same, character-level DTW (phase 2), TTS clean | 17 / 60 ms / 86% | 89% | 39% | 94% |
| + CTC aligner (phase 3), TTS clean | 14 / 35 ms / 96% | 95% | 50% | 95% |
| Phase 2, TTS noisy | 16 / 60 ms / 86% | 88% | 40% | 92% |
| + CTC aligner, TTS noisy | 15 / 39 ms / 95% | 94% | 48% | 93% |
| Phase 2, LibriSpeech | 20 / 65 ms / 82% | 63% | 35% | 81% |
| + CTC aligner, LibriSpeech | 15 / 45 ms / 92% | 73% | 44% | 82% |

Per language, character-level DTW gives French 19 ms median and 83% within
50 ms (was 26 ms, 70%) and English 15 ms and 89% (was 40 ms, 57%). The aligner
takes French to 14 ms and 95% (P90 66 → 36 ms, clean cuts 33% → 47%) and
English to 15 ms and 96% (P90 50 → 35 ms, clean cuts 45% → 52%). Deleting one
word then leaves 17 ms of it audible and cuts 15 ms into its neighbours (TTS
clean; 20 and 12 ms on LibriSpeech), against 19 and 24 ms with phase 2 alone.
The misses left on phrase-initial starts are mostly the reference's: the French
TTS voices start a word on its silent stop closure, which no aligner hears.

On a real French take (25 s, no reference), every boundary the aligner moved
by 40 ms or more was checked against the audio's energy and zero crossings at
10 ms: each now sits on the acoustic boundary. "c'est" starts on its /s/
(phase 2 was 90 ms early, in the end of the word before); "quoi" starts where
the /k/ closure begins, after the vowel of *c'est* (phase 2 was on the burst,
70 to 80 ms later, which is also a clean cut since the closure is silent);
in "en fait on va" the aligner is on the /f/, the dip before *on* and the /v/,
where phase 2 was 30 to 50 ms off each.

Dropping French silent final consonants before aligning, as step 2 does, was
tried and left out: it changed none of the take's boundaries by more than
15 ms, and on the corpus it traded 3 points of French clean cuts for 1 to 2
points of French phrase deletes (a phrase-final *fois* and *Windows* lost the
letter that held their end).

A +15 ms calibration offset on every boundary gained 4 points of inner
boundaries within 50 ms but dropped noisy phrase deletes to 82%, so it is not
applied.

Snapping a cut between two words said without a pause (a gap under 100 ms) to
the quietest point near their boundary, leaving the word times alone, was
measured for issue #1023 and left out. The reference is what the transcript
pane already does: a cut next to kept speech breathes up to the middle of a
short gap (`src/lib/ai-edition/timeline/cut-breath.ts`), which on the corpus
with the aligner gives 51% clean one-word deletes and 95% clean phrase deletes
(49% and 94% with the cut on the word times). Against that:

- moving the cut to the lowest-energy 10 ms within ±10, 20 or 30 ms gives 48%,
  41% and 33% clean one-word deletes. Inside continuous speech a fricative or
  a stop closure next to the boundary is quieter than the boundary itself, so
  the minimum lands inside a word;
- moving it only onto near-silence (30 dB under the boundary) touches 48 of
  6,509 boundaries at ±20 ms and changes no figure.

The old RMS snap failed the same way (step 6 above).

The recognition call returns **both** the phrase segments and the per-word
segments in one pass
(`SttWordSegment` and `SttPhraseSegment` in
[`electron/stt/transcriptionContract.ts`](../../electron/stt/transcriptionContract.ts)),
so no second pass is needed.

### Long-form recordings

`whisper_full()` handles recordings longer than 30 s internally, but OpenScreen
splits them first anyway: `chunking.ts` cuts at the quietest frame near each
90 s boundary, the chunks are transcribed sequentially, and their absolute
timestamps are restored afterwards. That is not for correctness — whisper's own
windowing would cope — but so progress stays observable and a failed chunk can
be retried without re-running the whole recording. The validation set exercises
130 s at WER 0.076 with full per-word coverage (see the validation report
linked above).

### Model

The recogniser is `ggml-small-q8_0.bin` from
`ggerganov/whisper.cpp` on HuggingFace: Whisper `small`, multilingual (~99
languages), q8_0 quantised, ~264 MB. Beside it, the same code path fetches
Silero VAD v6.2.0 (`ggml-org/whisper-vad`, 0.9 MB) for step 0 of the
alignment. Precision is baked into the GGML file —
there is no runtime `--int8` flag. `electron/stt/modelManager.ts` downloads
the file once into the user-data cache and writes it through an atomic
`.partial` rename, so a half-downloaded file can never be picked up as a
usable model. The SHA-256 is checked on the cached copy too, not only on a
fresh download, so a model corrupted after the fact is re-fetched rather than
handed to whisper.cpp. A cached copy that fails the check is left alone until
a verified replacement has landed — the atomic rename displaces it — so a
failed re-download never leaves a user with no model at all.

A larger model is one switch away. The captions pane has a "Larger model"
toggle that stores `transcriptionModel` (`"small"` by default, or `"medium"`)
in the app settings file (`electron/app-settings.ts`, beside
`resolveExportEnabled`: one app-wide choice, not per project). `medium` is
`ggml-medium-q5_0.bin` from the same repository and revision, q5_0 quantised,
~540 MB, and hears Greek much better than `small`. `SttManager` reads the
setting when a transcription starts, never at app start and never in the middle
of a run: when the server holds the other model, the file of the chosen size is
fetched if it is missing (the same progress as the first run), the server is
replaced once no transcription is using it, and the run goes on with the new
model. Only the chosen whisper file is ever downloaded, and switching back to a
file that is already on disk downloads nothing. The download blocks only the
transcriptions that want that size: while a 540 MB file comes in, one for the
loaded model runs at once. It ends on Cancel, on quit and after 30 s without a
byte (`MODEL_STALL_MS`), leaving no partial file, and a failure to fetch or start
the larger model tells the user to turn the switch off.

The download URL resolves through an immutable commit revision rather than
`resolve/main`. Because the cache is now verified on every start, a re-upload
under the mutable branch pointer would invalidate every installed cache at
once instead of merely breaking new installs; pinning makes the recorded
digest an invariant. Bumping the model therefore means bumping the revision
and the digest together.

**The word aligners** (step 5) are fetched only for a language that has one,
into `stt-models/ctc-aligner/`, and never inside a chunk. The first time a
session meets a language, a copy already on disk is verified in place (a local
read). Without one, the download starts in the background
(`SttManager.alignerFor`): the chunks that run before it lands keep whisper's
times, the later ones and later transcriptions use it. A download stalled for
30 s, cancelled with the transcription, or interrupted by quitting is
abandoned, and retried on the next transcription rather than per chunk.

| Language | Model | Download |
|---|---|---|
| English | `facebook/wav2vec2-base-960h` (12 layers, letters) | 109 MB |
| French | `jonatasgrosman/wav2vec2-large-xlsr-53-french` (24 layers, letters and accents) | 348 MB |

Both are Apache-2.0. `scripts/convert-wav2vec2-gguf.mjs` turns the upstream
`model.safetensors` into the GGUF the helper loads: linear weights Q8_0 (which
is what keeps the French model under 350 MB), convolutions F16, the positional
convolution's weight norm folded. The conversion is deterministic, so the
SHA-256 pinned in `CTC_ALIGNERS` (`electron/stt/modelManager.ts`) can be
reproduced from the upstream revision it names. The files are served from a
`v0.0.0-ctc-aligners-1` release, the convention this repo uses for binaries
that need a permanent URL but are not a product version.

> The HuggingFace identifier is intentionally `ggerganov/whisper.cpp`,
> **not** `ggml-org/whisper.cpp`. The latter matches the GitHub org the
> engine itself now lives under, but on HuggingFace it is a separate,
> access-gated repo that returns 401 on every file (including its README).
> whisper.cpp's own `models/download-ggml-model.sh` pulls from
> `ggerganov/whisper.cpp`, which is what the helper consumes.

### Modules

| Module | Role |
|---|---|
| `electron/stt/whisperServer.ts` | Server lifecycle; `POST /inference` client; verbose_json parser. |
| `electron/stt/ctcAlign.ts` | Re-times words on the CTC aligner's letter scores (step 5): spelling, Viterbi, calibration, fallback. |
| `electron/stt/snapWordBoundaries.ts` | Anchors phrase edges on the VAD's speech (see step 6 above). |
| `electron/stt/wav.ts` | WAV write + temp-file cleanup helpers. |
| `electron/stt/gpuDetector.ts` | Per-platform binary resolver (no GPU probing). |
| `electron/stt/modelManager.ts` | Model downloads (whisper `small` and `medium`, Silero VAD, the per-language aligners), SHA-256 verify, atomic write, a stall timeout. |
| `electron/stt/transcriptionContract.ts` | Shared IPC types (`SttBackend`, `SttWordSegment`, `SttPhraseSegment`, `SttStatusEvent`). |
| `electron/stt/index.ts` | `SttManager` — IPC entry point; wires the pieces together; reads the chosen model size when a transcription starts and swaps the server to it. |
| `electron/native/whisper-stt/src/main.cpp` | httplib HTTP server; cuts the silence out with Silero VAD and maps times back (step 0); calls `whisper_full()` with DTW; reports the device it bound via `ggml_backend_dev_name()`; `POST /emissions` for the aligner. |
| `electron/native/whisper-stt/src/dtw_preset.h` | Reads the model file's GGML header and picks the DTW alignment heads for it (`WHISPER_AHEADS_SMALL`, `_MEDIUM`, ...); SMALL when the shape is not a known whisper model. |
| `electron/native/whisper-stt/src/ctc_aligner.cpp` | wav2vec2-for-CTC forward pass on ggml (base and large layouts), in 20 s windows; loads the GGUF written by `scripts/convert-wav2vec2-gguf.mjs`. |
| `electron/native/whisper-stt/CMakeLists.txt` | Pulls whisper.cpp via FetchContent; enables Metal (macOS arm64), Vulkan (Windows/Linux x64), CPU fallback everywhere; static backend linking into `whisper.dll`/`ggml.dll`. |

The helper is one executable per platform; backends are baked in at build
time and selected by whisper.cpp at load time.

### Build and run (dev)

```bash
# All platforms — build the helper (installs platform SDK deps first if needed)
bash scripts/build-whisper-stt.sh

# Windows (local MSVC + Vulkan SDK already installed)
# The script uses a short build path (C:/wstbuild by default) to avoid MAX_PATH
# issues inside whisper.cpp's vulkan-shaders-gen sub-project.

# Run the helper directly for manual testing
set OPENSCREEN_WHISPER_MODEL=%APPDATA%\Electron\stt-models\whisper-ggml\ggml-small-q8_0.bin
electron\native\bin\win32-x64\whisper-stt-server.exe --port 20199 --threads 8

# Test
curl -X POST -F "file=@test.wav" -F "language=auto" -F "response_format=verbose_json" \
  http://127.0.0.1:20199/inference
```

The helper's stderr logs the actual backend it bound
(`whispercpp-vulkan` / `-metal` / `-cpu`).

`npm run test:whisper-stt` round-trips a real clip through a real helper and
checks the response against the invariants below — segments and per-word
timings present, the DTW guardrail passed, `backend` reporting GPU offload on a
GPU-capable host, `detected_language` resolved rather than echoed, word times
monotonic and inside the clip, and WER against a reference. On macOS it
synthesizes its own clip with `say`, so it needs no fixture; elsewhere pass
`--wav <file>` (and optionally `--ref "<expected text>"`). When the detected
language's aligner is cached (or `OPENSCREEN_ALIGNER_MODEL` names one), it also
calls `/emissions` and checks that the answer is well-formed log-probabilities,
computed on the GPU on a GPU-capable host, decoding to roughly what whisper
heard (letter error rate), with the aligned words still ordered. This is the check
that the unit tests structurally cannot make: they mock `fetch`, so they assert
against a hand-written fixture rather than the binary.

#### What the staged directory has to contain

`electron/native/bin/<os>-<arch>/` is not just the executable. whisper.cpp is
built as **shared** libraries, so the helper is dynamically linked against
`whisper` plus the ggml backends, and every one of them has to sit next to the
binary:

- **Windows** — `whisper.dll`, `ggml.dll`, `ggml-base.dll`, `ggml-cpu.dll`,
  `ggml-vulkan.dll`.
- **macOS** — `libwhisper.*.dylib`, `libggml{,-base,-cpu,-blas,-metal}.*.dylib`,
  plus the version symlink farm (`libggml.dylib` → `libggml.0.dylib` →
  `libggml.0.15.1.dylib`).
- **Linux** — the `.so` equivalents, including the `.so.<major>` and
  `.so.<full>` links.

Two macOS/Linux-specific hazards, both of which shipped silently:

1. **The sidecar glob.** CMake emits `ggml-base.dll` on Windows but
   `libggml-base.dylib` / `libggml-base.so.0` elsewhere. A glob written as
   `ggml*.*` matches only the Windows spelling, so the staging step copied
   nothing but `libwhisper` on macOS and Linux and the helper died in dyld
   before `main()`. `build_variant()` now globs the `lib`-prefixed and
   `.so.<N>`-suffixed forms too, uses `cp -a` to keep the symlink farm intact
   instead of dereferencing each link into a full copy, and **fails the build**
   when it stages zero libraries.
2. **Absolute rpaths.** CMake bakes an `LC_RPATH` pointing at its own build
   tree, which resolves on the machine that built it and nowhere else — delete
   `.cache/`, or download the CI artifact onto a different runner, and the
   helper aborts (SIGABRT, exit 134) in the loader.
   `relocate_macos_rpaths()` strips every absolute `LC_RPATH` from the
   executable and each dylib, adds `@loader_path`, and re-signs ad-hoc
   (editing a Mach-O header invalidates its signature, and arm64 refuses to
   execute a modified unsigned image).

`scripts/stage-whisper-stt.sh` gates the installer on actually loading the
binary with a scrubbed `PATH`. That gate was written for Windows, where the
loader dies mute, so it asserted only that the process *printed something* —
and dyld and `ld.so` are chatty, so a macOS helper missing every ggml dylib
printed a four-line loader error and passed. It now requires the
`[whisper-stt] boot:` line that `main()` itself emits, which proves execution
rather than noise, and it no longer depends on `timeout` (GNU coreutils, absent
from a stock macOS runner — unqualified, `env: timeout: No such file or
directory` was itself enough "output" to satisfy the old check without ever
starting the binary).

## The transcription contract

The wire types in `electron/stt/transcriptionContract.ts` are shared across
the renderer, the main process and the tests, and every consumer of the
recogniser has to honour one invariant:

> **All `startSec` / `endSec` numbers in the contract — both at the IPC
> boundary and on `AxcutTranscript.words[]` in the document — are absolute
> seconds in the source recording**, `[0, audio.duration)` with
> `[startSec, endSec)` semantics.
> (stated on `SttWordSegment` in
> [`electron/stt/transcriptionContract.ts`](../../electron/stt/transcriptionContract.ts))

Transcripts are stored per asset; the cue-projection step in
`src/lib/ai-edition/captions/cues.ts` handles the asset-to-timeline rebase.

The full response carries both shapes from a single inference pass:

```ts
export interface SttTranscribeResponse {
  segments: SttPhraseSegment[];
  wordSegments: SttWordSegment[];
  detectedLanguage: string;
  backend: SttBackend; // "whispercpp-metal" | "whispercpp-vulkan"
                       // | "whispercpp-cuda" | "whispercpp-cpu"
  timing?: SttTiming;  // { elapsedSec, audioSec, rtf }, summed over the chunks
}
```

`backend` is the device whisper.cpp actually bound at runtime — not the
platform default `gpuDetector` would have guessed — and `timing` is the
helper's own measurement around `whisper_full`, summed over every chunk of
the request. `rtf` keeps whisper.cpp's convention (wall-clock ÷ audio, so
lower is faster); the "× real-time" figure the UI shows is its reciprocal,
via `realtimeSpeed()` in `src/lib/ai-edition/transcription/status.ts`. It is
optional because a staged helper binary can pre-date the field — absent, not
zeroed, so "not reported" never renders as a measurement.

For anything user-facing, though, read them off the STATUS events rather than
this response: the response lands only once the whole recording is done,
which is far too late to explain a wait that is already happening.

The renderer sends a `sourcePath`, which the main process decodes with ffmpeg
into mono 16 kHz PCM; `samples`, a raw `Float32Array`, stays as `SttManager`'s
own seam. The request takes an optional ISO 639-1 `language` code; `"auto"` or
absent leaves detection to Whisper.
An optional `prompt` carries the project's names and terms
(`project.vocabulary`, the media stage's "Names and terms" field, issue #1023).
`whisperServer.ts` sends it framed as `Glossary: <terms>.`, and the helper sets
that as whisper's `initial_prompt` with `carry_initial_prompt`, so every 30 s
window of every chunk is conditioned on it. The framing is not cosmetic: whisper
reads a bare list as text already spoken, and dropped the opening words that
contained the terms.
Status events fan out on a separate channel
(`SttStatusEvent`, `phase: "model" | "transcribe"`) so the renderer can
drive a "downloading model" / "transcribing" indicator without holding open
the inference request. Every landed chunk also carries `backend` and a
running `rtf` (cumulative for the run, not for that one chunk — a per-chunk
figure swings with how much speech a chunk holds and reads as noise), which
is what lets the media surfaces render "Transcribing 45% · CPU · 0.9×" while
the work is still going.

`SttManager` logs the same pair per chunk through `console.*` — the channel
the main-process ring buffer wraps, so the lines reach "Save Diagnostics",
which the helper's own stderr does not — and warns once per run when the
backend is `whispercpp-cpu`. That warning exists because the CPU path costs
roughly half the throughput (median 2.07×, see the POC report) and is only
ever reached through fallbacks that are otherwise completely silent.

## Captions

Captions are **a rendering of the transcript, not a parallel edit surface**.
The transcript is the single source of truth for spoken words and their
times; the caption layer decides only how those words appear on screen — how
many per line, where, in what font, in what language. Change any of those
three (transcript, caption settings, or the clips on the timeline) and the
cues follow on the next render, with no regeneration step and no stale copy
to reconcile
([`src/lib/ai-edition/captions/cues.ts:1-15`](../../src/lib/ai-edition/captions/cues.ts:1)).
The pane's line list does write to the transcript, but only to what a word says
and how the captions treat it: a fix rewrites the word's text (`setWordText`), a
cut, join or hide sets a flag on the word (`caption`). A caption edit never adds,
removes or retimes a word and never cuts video, so the Transcript pane and the
captions cannot drift (see [Caption flags on words](#caption-flags-on-words)).
The rest of what the pane writes is the caption settings, the look
(`project.look`, see [Looks](#looks)) and the script box (`project.captionScript`);
the translation side table of an old project is read, never written.
The transcript backing the layer is documented at
[document-model.md](document-model.md) (`transcripts[]`).

### How cues are built

1. **Lines** — for one asset, `captionLinesForAsset`
   ([`src/lib/ai-edition/captions/cues.ts`](../../src/lib/ai-edition/captions/cues.ts))
   returns its caption lines in source seconds. Which rules cut them depends on
   `settings.lineRules` and `settings.language` (see
   [Line rules](#line-rules-legacy-or-plugin)):
   - **Plugin rules, original language** (`captionUsesLineEngine`): the line
     engine ([The line engine](#the-line-engine)) reads
     `displayWords(transcript.words)` and returns lines that carry their own
     timed words. A transcript that has segments but no words (hand-authored or
     imported) has each segment's text spread evenly over its span by character
     weight, under made-up word ids (`<segmentId>:<index>`).
   - **Legacy rules, or a translation**: the older two steps.
     - *Stream*, decided by `settings.language`. **Original** (`null`): one
       entry per `transcript.words[]` with the recogniser's `startSec` /
       `endSec`, and segments without words spread as above. **Translated**
       (any other value): translation units (`captionTranslationUnits`,
       [`src/lib/ai-edition/captions/translations.ts:119`](../../src/lib/ai-edition/captions/translations.ts:119))
       become the entries. A unit's translated text is split character-weight
       over the unit's `[startSec, endSec]`; a unit with no translation yet
       falls back to the original words with their real timestamps, so a
       partial translation still plays.
     - *Group*: `groupTimedCaptionWordsIntoLines`
       (`src/lib/captioning/annotationsFromCaptions.ts`) packs the stream into
       lines of `minWordsPerLine..maxWordsPerLine`. Whisper repeats a phrase
       across chunk boundaries often enough that `dedupeAdjacentCaptionRepeats`
       + `finalizeCaptionSegmentsForPlayback` run first — the same pass the
       predecessor caption generator ran before writing annotations. The
       engine path skips that pass and has no repeat rule of its own.
2. **Place** — `captionLanePlacements` lays the lane the captions are read from
   (the recording's speech or the voiceover tracks', `resolveCaptionLane`) on
   the ruler and finds what the film no longer contains; `captionLinesByAsset`
   builds each asset's lines once, however many clips draw on it. The line list
   reads the same two, so it cannot disagree with the cues about where a line
   plays.
3. **Project** — `sourceSpanToTimelineSpans` (same file) maps a source-time
   line onto the ruler through every clip that plays it. A line whose source
   range is split across two clips — or played twice by a duplicated clip —
   yields one timeline span per covering clip, so the caption appears wherever
   its audio plays and nowhere else.
4. **Overlap** — `deriveCaptionCues` sorts the projected cues by start time
   and shortens any earlier cue whose end has slipped past the next cue's
   start, keeping the ruler honest when two clips play overlapping source
   ranges.

The cue's `startMs` / `endMs` are in **virtual (timeline) milliseconds**,
the same clock the preview's playhead and the native export pipe consume —
the second of the two coordinate systems the captions module owns (the
other being the transcript's source-second per-asset times).

### Line rules: legacy or plugin

`lineRules` in the caption settings
([`captions/settings.ts`](../../src/lib/ai-edition/captions/settings.ts)) says
which rules cut a transcript into lines: `"plugin"` is the line engine below,
`"legacy"` is the words-per-line grouping a project was made with. Both stay:
the legacy path is for old projects (one that still shows a translation reads it
too). A look always reads the plugin rules, and choosing one moves the project
to them.

How a project is on one or the other (`getCaptionSettings`):

- **No stored caption settings** (a new project): `plugin`.
- **Stored settings with no `lineRules`** (made before the engine): `legacy`.
  Opening it changes nothing on screen.
- **Legacy to plugin**, in one step that one undo takes back, on:
  - choosing a look (`withLook`: [Looks](#looks));
  - any line edit that changes something: cut, join, keep on one line, hide, fix
    (the five line edits in `captions/wordEdits.ts` go through `commit`, which
    writes `lineRules: "plugin"` into the same document as the edit);
  - the pane's three line controls (Letters per line, Punctuation kept, New line
    at punctuation), and `setCaptionSettings` with any of the same three fields.
- **Not moved**: the word counts, picking a plate or any other Customize change on
  an old project, "Match the script" and a transcription landing (they correct
  text, not lines), and an edit that changes nothing (it returns the same
  document).

There is no way back except undo. A translation never uses the engine
(`captionUsesLineEngine` is `plugin` AND `language === null`: its words are not
the transcript's), so while one shows, the pane lists no lines and says so. On
the plugin path `captionShown` returns the text as the engine wrote it (case,
tonos and marks are already decided), so `dropPunctuation` has no effect there.

### The line engine

`buildCaptionLines(words, options)` in
[`captions/lines.ts`](../../src/lib/ai-edition/captions/lines.ts) cuts timed
words into timed lines. It is pure (no store, no document, no I/O): the cues,
the line list and the agent's `getCaptions` all read lines from it, so they
cannot disagree about where a line ends. `displayWords` prepares its input: it
leaves out hidden words (moving a cut on a hidden word back to the word before
it, so only that line changes), and turns a word whose text was fixed into
several words into one `LineWord` per token, sharing the word's time by letters.
The rules, in the order they apply:

1. His own cut (`breakAfter`) and join (`noBreak`) beat everything else.
2. A line closes when it is full (`maxWordsPerLine` words or `maxCharsPerLine`
   letters), at a breath (a gap of 0.35 s or more), or at a mark that ends a
   clause (`. , ; : ! ? …`) when `breakAtPunctuation` is on.
3. A line never ends on a leaning word (articles, prepositions, conjunctions,
   «να», «θα», «δεν»…), on the first word of a name or of a fixed phrase, or
   between a word and the «μου/σου/μας/σας» that belongs to it. The word goes
   down to the next line; a line made only of such words runs on past the limits.
   Leaning words are compared through `flat`, so case and tonos do not matter.
4. A line shorter than 0.45 s joins the line next to it, unless he cut it or the
   two would not fit together.
5. A line shows from its first word until the next one starts, and at most 1 s
   after its own last word. Lines that start less than 0.1 s apart are one (unless
   he cut the first: then the second waits 0.1 s).
6. Text: leading quotes and brackets go, closing marks stay only if
   `keepPunctuation` lists them, and capitals lose the tonos.

Fixed phrases are the key words of the script box (`captionPhrases`).
`greekText.ts` holds `flat` (lower case, no tonos, final ς as σ, no marks) and
`bareWord`, with no imports, because both `document/transcript.ts` and the
caption modules need them and a shared module that imported either would be a
cycle.

### Caption flags on words

Caption-only edits live on the transcript words themselves
(`wordSchema` in [`schema/index.ts`](../../src/lib/ai-edition/schema/index.ts)),
as optional fields: additive, with no `schemaVersion` bump (an older build drops
them on save).

| Field | Meaning |
|---|---|
| `caption.breakAfter` | His cut: the line ends after this word. |
| `caption.noBreak` | His join: this word stays with the next. |
| `caption.hidden` | Left out of the captions. The transcript keeps the word, and so does the Transcript pane. |
| `fix: "script"` | The text was set by the script match: not typed, not heard. |
| `confidence` | `[0, 1]`, the transcriber's own. Copied from the helper's word for a one-token segment (`transcription/fromStt.ts`), never carried over a new transcription. |

A flag is `true` or absent, never `false`, and a word left with none loses its
`caption` key. The five line edits are in
[`captions/wordEdits.ts`](../../src/lib/ai-edition/captions/wordEdits.ts):
`cutCaptionLineAfter`, `joinCaptionGap`, `keepCaptionWordsOnOneLine`,
`setCaptionWordsHidden` and `fixCaptionWords`. Each is a pure
`(document, …) => document`, writes through `withTranscript` (so the legacy
`document.transcript` mirror cannot drift), and returns the very same document
when it changes nothing. Two more functions sit beside them:
`withScriptMatched` (the script match: it also writes through `withTranscript`
and returns the same document when nothing changes, but never touches the line
rules) and `withCaptionScript` (writes `project.captionScript`, and returns
`null` when the text is already stored).

`joinCaptionGap` also clears the cut (`breakAfter`) on the words left out of the
captions (hidden, or with no text) right after the joined word. The engine moves the
cut of a left-out word back onto the word before it, so such a cut would end the
very line the join was to continue. Their other flags stay.

`fixCaptionWords(document, assetId, wordIds, typed)` splits `typed` on white
space: each word takes one token in order, the last takes all that is left joined
by spaces (so «Κοσμο ντάτα» lands in one word, which the engine later splits for
display), and a word with no token is hidden and keeps its text. A token is
compared with the word's current text **exactly** (trimmed, NFC; case, tonos and
punctuation count), so «πρώτο» over «πρωτο» is a fix and retyping a line as shown
is not. The text goes through `setWordText`, so `originalText` and
`source: "user"` follow the usual rule, and a hand edit clears `fix`. A caption
edit never adds, removes or retimes a word and never cuts video.

### Rows and the line list

`captionRows(document, settings, doubts)` in
[`captions/rows.ts`](../../src/lib/ai-edition/captions/rows.ts) is what the pane
lists: one `CaptionRow` per caption line that plays, in ruler order. A row is a
view like a cue; it reads the lines and placements `deriveCaptionCues` reads, so
the list shows the same lines the video plays, cut in the same places and at the
same times. It does not show the same text: a row's words are the transcript's own
(`τέλος.` with its full stop, a comma, quotes), while the video draws only the
marks that "Punctuation kept" lists (`keepPunctuation`, default `?!;`), and
capitals without the tonos.

- A line wholly inside a cut has no row. A line that straddles a cut has one.
- A line a duplicated clip plays twice has one row, at its first place; an edit
  by word id changes both.
- With `captionLane: "voiceover"` the rows address the voiceover asset's
  transcript.
- `id` is `${assetId}:${firstWordId}`, unique (a later repeat gets `#2`, `#3`).
  To edit, use `assetId` and the `wordId`s, never the row id.
- A hidden word belongs to the row whose span holds its start (`hiddenWords`), so
  the list can offer it back.
- A `readOnly` row shows as plain text: an insertion's generated asset, or a
  transcript that has segments but no words.

Rows do not depend on `settings.enabled`. An asset whose words are all hidden has
no rows, so its words come back by undo or through the agent tools, which take
word ids.

### The pane: list, edits, controls

[`CaptionsPane.tsx`](../../src/components/ai-edition/CaptionsPane.tsx) puts
`CaptionLinesSection` at its top (the list, then the script box), then the larger
model switch (`TranscriptionModelToggle`), then the Look block and the settings
controls (see [The pane](#the-pane)).
The section is separate from the pane because it follows the playhead, which is
rewritten every animation frame during playback.

- **The list** (`captions/CaptionLinesList.tsx`) is a pure view of the rows. A
  click on a row's time seeks there; a click on a word opens a text field (Enter
  or blur saves, Esc cancels, an empty field hides the word; a word that ends with
  a mark `. , ; : ! ? …` keeps it when the typed text has none, because the line
  rules read the mark that ends a sentence, and a typed mark is used as typed: to
  take a mark away, edit the word in the Transcript pane; the rule is `keepEndMarks`
  in `captions/endMarks.ts`, which the script match uses too); a click on the gap
  between two words cuts the line there, or joins it where it was cut (the gap
  after a row's last word joins it to the next row); a drag from one word to
  another, or Shift+click, selects a range for "Keep on one line" and "Hide from
  captions"; a click on a hidden word offers to show it. "Next doubt" steps to the
  next doubtful word (seek, and the word opens). The rows of an asset being
  transcribed (`busyAssetIds`) are read-only. While an old translation shows, one
  line stands in for the list and says to choose a look. The list scrolls in an area capped at `30vh`: a
  percentage of the pane resolves to nothing there, because the inspector is as
  tall as its content.
- **Edits.** Every action leaves the list as `onEdit(next)` with
  `next: (doc) => doc`. `CaptionLinesSection` hands them to the pane's one edit
  queue (`applyEdit` in
  [`captions/captionEdits.ts`](../../src/components/ai-edition/captions/captionEdits.ts)),
  a module-level promise chain that the script box writes through too (its text,
  saved on blur, and "Match the script"). Two edits in quick succession (a blur
  that saves a field and the click that opens the next, or a list edit and a
  script commit) would otherwise start from the same document and the second
  would undo the first. `applyEdit` reads the **latest** store document when the
  edit runs, applies `next`, and does nothing if it returns the same document (no
  save, no undo step). Otherwise it writes the edit to the store at once,
  `setDocument(updated, { history: false })`, so a fixed word does not show its
  old text for the tenth of a second a save takes, then saves it,
  `saveDocument(updated, { history: true, historyBase: previous })`: one save and
  one undo step per action. A save that fails puts the previous document back,
  only while the store still holds this edit's document, and takes back that edit
  and no other. It resolves `true` when the project holds the result (saved, or a
  no-op) and `false` when it does not; an edit asked for in one project is not
  written into another one opened since.
- **Controls.** The "Line length" section has Letters per line (`maxCharsPerLine`,
  8 to 60, default 22), Punctuation kept (`keepPunctuation`, default `?!;`) and
  New line at punctuation (`breakAtPunctuation`); changing any of the three sets
  `lineRules: "plugin"`. Under the plugin rules the Min words slider is not
  offered (the engine does not read it), and the Max words slider goes down to 1
  and stores exactly the value picked: it is not clamped by the stored minimum, so
  a maximum of 1 under a minimum of 2 is "one word per line" (`getCaptionSettings`
  keeps a plugin project's maximum as stored and reads the minimum as at most
  that). The legacy rules still read both bounds, and the slider still clamps there.

### A new transcription keeps the user's work

A transcription run replaces the asset's transcript, and word ids are positional
(`word_17` is another word next time), so work cannot be carried by id.
`carryOverWordEdits` (`document/transcript.ts`) carries it **by time**: each
previous word that has something to keep (a text correction, caption flags, a
`fix`) moves, with all three, onto the new word it overlaps most that no earlier
word has taken (the earlier one on a tie), among the words that overlap it by at
least 40 % of the shorter of the two: a neighbour that only grazes the old word is
not where it went, and the work is dropped and counted rather than moved onto it.

- **Same language** (or an unknown one, `"auto"`): the largest overlap wins even
  when the new run heard something else there. A better model rarely repeats the
  old mistake, and the fix is about the moment.
- **Another language**: only a new word with the very same text counts, so French
  corrections are never stamped onto Spanish words.
- `confidence` is never carried: it is the new run's own reading.
- What found no word is counted, `dropped` for corrections and `flagsDropped` for
  flags and script fixes. `applyTranscriptionResult` returns both. The editor's
  queue says so in a toast (`mediaStage.editsNotCarriedOne` and `...Many`, chosen
  by the language's plural category: `toastCountText`), and so does the
  talking-head edit (`applyYapping`), which lands a transcript of its own once its
  edit has been saved. The MCP `transcribe`
  tool reports `correctionsLost` and `captionEditsLost` when it lands the run
  itself; when it asks an open editor's queue instead, the toast is the report and
  the tool's result carries no `captionEditsLost`.
- **Emphasis moves too** (part 3). `transcripts[].emphasis` is a list of word-id ranges, so
  `carryOverWordEdits` carries it with `carryRangesByTime`, which is generic: each entry's first and
  last word are moved by the same overlap rule as a correction (the same 40 % floor, the same
  same-word rule across languages), a kept entry stays kept and a suggested one stays suggested. An
  entry that finds no word, or that lands on the same words as an earlier entry
  (`readEmphasis` would drop it), is counted. The result carries `emphasisCarried` and
  `emphasisDropped`, and `applyTranscriptionResult` folds the dropped count into the same
  "edits not carried" toast as the other caption edits. With no entries to carry, the transcript
  comes back untouched.
- After the carry-over, `applyTranscriptionResult` runs the script match when the
  project has a script, so every way a transcription lands (the editor's queue,
  the CLI, MCP) gets it, and what the user fixed or flagged is already in place
  for the match to leave alone.

### The script box and the script match

The pane's "Script or key words" box (`captions/ScriptBox.tsx`, collapsed at
first) writes `project.captionScript` when the field loses focus, never per
keystroke (every save is an undo step), through `withCaptionScript`. The field
takes at most 30000 characters (`CAPTION_SCRIPT_MAX`, the `setCaptionScript` limit).
"Match the script" says how many words it corrected in a note under the button,
which goes with the first change of the document after it (an undo, any other
write). It never writes `project.vocabulary` or the teleprompter's scenes. `splitScriptBox` reads
it line by line: if any comma-piece of a line has more than 5 words, the whole
line is script; otherwise its pieces are key words. (A short pasted script is
therefore read as key words; a hint under the box says so.) Key words are never
doubts, keep a name on one line (`captionPhrases`), and, with the Latin-letter
words of the script, extend the prompt Whisper gets (`transcriptionPrompt`: the
project's `vocabulary` first, then these, cut to 600 characters). Every place that
sends a prompt builds it that way: the editor's transcription (`transcribeAsset`),
the MCP `transcribe` tool for a project on file, and the talking-head edit that
hears the take again (`hearTalkingHead`); none sends the raw `vocabulary`.
`scriptTextOf` is what he will say: the teleprompter's scenes plus the box's
script part.

The match is `planScriptMatch` in
[`captions/scriptMatch.ts`](../../src/lib/ai-edition/captions/scriptMatch.ts),
pure. It corrects **spelling only**: it never adds a word he did not say, moves a
word in time, or changes a word he wrote by hand (`source: "user"` without
`fix`). It runs when a transcription lands and when "Match the script" is pressed
(`withScriptMatched`: every asset the captions are read from, one save). Layering,
so there is no import cycle: `scriptMatch.ts` imports only schema types,
`document/script.ts`, `greekText.ts` and `endMarks.ts`; `applyScriptEdits` in
`document/transcript.ts` writes the plan (text through `setWordText`, then
`fix: "script"`; an edit with `""` hides the word).

For each sentence of n script tokens (sentences end at `. ! ? ; …` or a line
break; a sentence of more than 40 tokens is read in chunks, see below), windows
of n and of n + 1 heard words are scored with `similarity` (1
minus edit distance over length, on `flat` text), starting at most 60 words after
the last match. A window is taken when:

- it scores 0.6 or more (`SCRIPT_MATCH`), and
- **its ends hold**: the first heard word against the first token and the last
  against the last each score 0.5 or more, unless one is in Greek letters and
  the other in Latin (a transliterated name, «κοσμοντάτα» for «Cosmodata»).

A sentence of more than 40 tokens is matched in chunks, each as a sentence of its
own, because the cost of a sentence grows with the square of its length (every
window is a whole-sentence edit distance): it is cut after its commas and
semicolons first, a clause still longer than 40 is cut by count into equal parts,
and neighbouring pieces are packed back up to 40, so a long sentence of short
clauses does not become a hundred tiny ones. A chunk of two tokens or fewer is
never left alone (it would be matched as a short sentence, at 0.8 and among the
first 3 heard words): it joins its neighbour.

A window of n + 1 has one extra heard word, which is hidden. A sentence of one or
two tokens may only match among the first 3 heard words after the last match,
and needs 0.8. A heard word that already spells its token, ignoring the marks
around it (exactly: case and tonos count, though not how an accent is encoded:
the two sides are compared in NFC), is left alone. A word the script respells
keeps its end marks (`. , ; : ! ? …`) when the script's word has none at its end:
the mark that ends the sentence is what the line rules read (`keepEndMarks`, the
rule the caption list applies to a word retyped); a mark the script writes is
used as written. A sentence that finds no window changes nothing, and if its best window scored 0.45 or more, that
window's words are a near miss (a doubt).

### Where the port deliberately differs from the plugin

The line engine and the match port the Filmareto Captions plugin (not in this
repository); three things are on purpose not the same:

- **A word that ends a sentence never glues to the next one** (`. ! ? … ;`), even
  when both words start with a capital.
- **A word in capitals only is not half of a name.** A name starts with a capital
  and has small letters after it; otherwise a text set in capitals («ΣΗΜΕΡΑ») was
  one long name and one line. The cost: an acronym next to a name («NASA
  Houston») no longer glues on its own; list it as a key word.
- **The script match windows and anchors**, as above: windows of n and n + 1
  (never n − 1: the script never adds a word he did not say), both ends of a
  window anchored, and one- or two-word sentences matched only where they are
  due. The last two are guards added in implementation, after a window shifted
  by a word he skipped and a «Ναι.» he never said matched the «και» beside it.

### Doubts

`captionDoubts` ([`captions/doubts.ts`](../../src/lib/ai-edition/captions/doubts.ts),
pure) returns the words worth a second look, as `${assetId}:${wordId}`: the spell
check rejected the spelling, the word's `confidence` is under `LOW_CONFIDENCE`
(0.5), or the script nearly matched its phrase. Never a doubt: a word of his own
(the script's and the key words'), a word with `source: "user"` (he fixed it, or
the script did), a hidden word, a mark alone.

The spell check is the macOS Greek dictionary behind a small Swift helper
(`electron/native/spell/`, built into `electron/native/bin/darwin-arm64/filmareto-spell`
by `scripts/build-spell-helper.sh`). `electron/spell/spellHelper.ts` spawns it
and answers the renderer's `aiEdition.checkSpelling` on the native bridge: at most
5000 distinct Greek words per call (well formed: a word with a lone surrogate is
left out, since the helper cannot read it), a 10 s limit, and every failure answers
nothing and logs once. Off macOS there are no spelling doubts. The pane's
`useCaptionDoubts` asks only while the list shows, 500 ms after the last change,
in chunks of 300, never twice for one spelling, and never a word with an apostrophe
(an elision such as «σ'αγαπώ» or «απ’» is rejected whatever it is). It sends each word as `bareWord`
(tonos and case kept: the dictionary rejects «πρωτο» and accepts «πρώτο», which
`flat` would read as one) and builds the misspelled set from the answer's keys
unchanged. The agent's `getCaptions` has no spelling doubts, since the check is
renderer-side.

### The larger Whisper model

The "Larger model" switch under the script box stores `transcriptionModel`
(`small` or `medium`) in the app settings, one app-wide choice, and `SttManager`
swaps the server to it when the next transcription starts: see
[Model](#model) for the file, the download and its limits.

### Looks

A look is the one thing that dresses a video's subtitles: its face, colours, plate, line rules,
place for each shape of frame and motion. It replaces the 63 caption styles the pane used to
offer; the five looks that ship are styles of the Filmareto Captions plugin. A look also holds what
the later parts will read and does not draw yet: the emphasis (part 3) and the tutorial graphics
(part 4). A project with no look is an old project and draws exactly as it always did.

#### The model: `project.look`

`project.look` holds a **copy** of the look the project chose
([`project` in `schema/index.ts:829`](../../src/lib/ai-edition/schema/index.ts:829)). It is
`z.unknown()` on purpose: a look that failed a strict schema would refuse the whole project file, so
the schema lets any value through and a reader validates it. A look is
`{ version: 1, id, name, source: "app" | "mine", subtitle, lines, emphasis, graphics, motion, positions: { portrait, landscape } }`
([`looks/model.ts`](../../src/lib/ai-edition/looks/model.ts)).

- **One door.** `readProjectLook(doc)` ([`looks/read.ts`](../../src/lib/ai-edition/looks/read.ts))
  is `readLook(project.look)`
  ([`model.ts:628`](../../src/lib/ai-edition/looks/model.ts:628)): a new, clamped object, or `null`
  for no look, garbage, a missing field, a number that is not finite or another `version`. `null`
  means "an old project" and is never an error: the project opens and draws through the old
  stored settings. The own looks (below) and the project's copy go through the same function.
- **Every number is clamped on read** (`clampLook`, `model.ts:531`, to `LOOK_BOUNDS`,
  `model.ts:190`), so a hand-edited or newer look can never put a caption outside the frame:
  font size 12 to 200 px, stroke 0 to 0.3 em, plate opacity 0.4 to 0.9, letters per line 8 to 60
  and words per line 1 to 12 (both whole), at most 8 punctuation characters, `insetX` 0 to 25,
  `insetY` 25 to 50 in portrait and 0 to 50 in landscape, the column 20 to 72.22 % in portrait (the
  spec's 780 px) and 20 to 90 % in landscape, the face floor 25 to 50 in portrait and 0 to 50 in
  landscape, and the timings and sizes part 3 and 4 read.
- **Every string that reaches the model or the pane is cut on read** (`clampLook`, to
  `LOOK_TEXT_LIMITS`, `model.ts:277`): the name at 40 code points (never through an emoji), the id
  at 64, a font name at 80 (the subtitle's, the emphasis fonts' and the title font's, `family` and
  `fallback`), a colour string at 40 (the subtitle's, the emphasis', the graphics' and those inside
  `fx`; the longest of the five looks is `rgba(255, 255, 255, 0.75)`, 25), and the emphasis kinds at
  16 entries of at most 32 characters. A value over its cap is cut or truncated, never refused, so a
  hand-edited project or `looks.json` cannot send a runaway string to `getCaptions` or the tiles.
  The three limits the typing paths already had (`LOOK_NAME_MAX`, `LOOK_ID_MAX`,
  `LOOK_FONT_NAME_MAX`) are these numbers. `checkMyLook` judges the id and the name as they were
  given, before the cut, so an id of 65 characters is still refused and a padded name is cleaned
  before it is cut.
- **`fx` is rebuilt, not passed through.** `fxOf` (`model.ts:506`) rebuilds `subtitle.fx` from the
  nine keys this build knows (`fill`, `glow`, `shine`, `hardShadow`, `bevel`, `trackingEm`,
  `linePlate`, `leading`, `enter`), bounds every number and drops a piece that is not what it
  should be (a plate that is half a plate is not drawn). **Unknown `fx` keys are dropped. Any
  future `CaptionFx` key must be added to `fxOf`**, or a look read through `readLook` loses it. In
  general a new look field is added in three places (the type, `lookSchema`, `clampLook`) with a
  test that it survives a round trip, because zod strips the keys it does not know.
- **Strings that may grow are stored as strings.** The emphasis kinds, the keycap theme and the
  subtitle motion are read through `emphasisKindsOf`, `keycapThemeOf` and `subtitleMotionOf`, which
  drop or default what they do not know, so a later part can add one without an older build
  refusing the look.

#### The five looks

The five live in [`looks/catalog.ts`](../../src/lib/ai-edition/looks/catalog.ts)
(`BUILT_IN_LOOKS`, `catalog.ts:169`). Each number carries its source in a comment there: **spec**
(the captions and graphics design spec, 2026-11-23), **plugin** (the Filmareto Captions plugin:
`rant_graphics.py`, `caption_styles.json`, `rant_style.json`), **rule** (the plugin's
`motion_design_rules.md`) or **ruling** (a value the spec does not give, chosen in the part 2
plan and meant to be checked by eye on the first real video). Choosing a look copies it into the
project, so editing the catalog never changes a project that already has one.

| Look | Subtitle face | Plate and outline | Words | Motion | Emphasis (part 3) |
|---|---|---|---|---|---|
| **Filmareto** | Geologica Black, 39 px, capitals, white | no plate; 0.06 em black outline, soft shadow | no lit word | ease | `#FF7A1A`: wide, box, counter |
| **Plain** | Geologica Black, 30 px, capitals, black | a white pill that hugs each line (`fx.linePlate`: radius 0.41, padding 0.56 by 0.38 em); no outline | no lit word | ease | none |
| **Editorial** | Inter, 30 px, as spoken, white | no plate; 0.04 em outline, shadow | no lit word | ease | `#FF7A1A`: key word, serif word, counter |
| **Neon** | Source Sans Black, 30 px, as spoken, white | no plate; 0.04 em outline, shadow | no lit word | ease | `#40D9FF`: serif word, wide, counter |
| **Tutorial** | Inter bold, 36 px, as spoken, white | no plate; 0.04 em outline, shadow | the lit word white, the ones before it 75 % white, the ones after 40 % | cut | `#FF7A1A`: key word, counter |

- **Sizes.** The plugin sizes 0.1 (Filmareto) and 0.075 (Plain, Editorial, Neon) are fractions of a line height:
  845.7 px per unit on a 1080-wide frame and 1.21 em per line. The app's `fontSize` is px at a
  1080-high reference on a 1920-high frame, so they become 39 and 30. Plain's pill is the plugin's
  22 px radius and 30 by 20 px padding over a 53.3 px em. Tutorial's 36 is 64 px on a 1080-wide
  frame, inside the rules' 44 to 70 px.
- **Lines**, the same for all five: at most 3 words and 22 letters, `?!;` kept, a new line at a mark
  that ends a clause (the spec's 2 to 3 words, 22 letters, and the plugin's rules).
- **Motion**, the same timings for all five (the rules'): 30 fps, `power3.out` in and `power3.in`
  out, the exit 0.75 of the entrance, frames `feedback` 3 to 5, `label` 8 to 10, `card` 10 to 15,
  `big` 15 to 24. Only `subtitle` ("cut" or "ease") differs. No look overshoots: there is no `pop`
  and no `ease_out_back` anywhere in a look.
- **Part 3 and part 4 data.** Emphasis (`color`, `kinds`, three fonts, a box) and graphics (`fill`,
  `fillOpacity`, `text`, `stroke`, `radiusPx`, `titleFont`, `keycaps`) are stored and validated and
  **drawn by nothing yet**. The serif emphasis font is Baskerville Bold Italic (a macOS font), with
  LT Remark Black Italic, which ships, as its fallback; no commercial font is in the repository.

#### The seam: stored settings, resolved settings, patches

Three functions in [`captions/settings.ts`](../../src/lib/ai-edition/captions/settings.ts) are the
whole contract, and **every write starts from the stored settings**:

- `getStoredCaptionSettings(doc, aspect)` (`settings.ts:807`) is the settings blob
  (`document.legacyEditor.captions`) as the project stores it, migrated if it predates the anchors.
  The look is not in it. It is the base of every write.
- `getCaptionSettings(doc, aspect)` (`settings.ts:935`) is what the renderer, the preview, the
  pane and the tools read: the stored blob with the look laid over it
  (`resolveLookSettings`, [`looks/resolve.ts:75`](../../src/lib/ai-edition/looks/resolve.ts:75)),
  for the shape of this frame. With no look it is the stored blob alone.
- `patchCaptionSettings(doc, patch, aspect)` (`settings.ts:1007`) writes a patch. With no look the
  whole patch goes into the blob, as it always did. With a look, each key goes to its owner, so
  that nothing of the look is ever copied into the blob (a later Customize, or a second look,
  would otherwise be shadowed by stale values):

| Owner | Keys | Kept in |
|---|---|---|
| subtitle | `fontFamily`, `fontWeight`, `fontSize`, `color`, `textCase`, `backgroundEnabled`, `backgroundColor`, `backgroundOpacity`, `strokeEm`, `strokeColor`, `shadow`, `activeWordColor`, `activeWordPill`, `activeWordPop`, `activeWordHold`, `activeWordGlow`, `pillSlides`, `build`, `pastWordColor`, `futureWordColor`, `twoLines`, `fx` | the look's `subtitle` |
| lines | `maxWordsPerLine`, `maxCharsPerLine`, `keepPunctuation`, `breakAtPunctuation` | the look's `lines` |
| placement | `anchorV`, `insetY`, `anchorH`, `insetX` | the look's `positions` for the **current shape** only |
| stored | `enabled`, `captionLane`, `avoidFace`, `emoji` | the settings blob |
| dropped | `minWordsPerLine`, `language`, `lineRules`, `emphasis`, `emphasisColor`, `emphasisFont`, `emphasisItalic`, `emphasisSize`, `dropPunctuation`, `pop`, and the four resolved-only keys | nowhere |

The table is `OWNER` in [`looks/patch.ts:47`](../../src/lib/ai-edition/looks/patch.ts:47), a
`Record` over every key of `CaptionSettings`, so a setting added without a line there is a type
error. A key it does not know, and an `undefined` value, are passed over. The look is clamped again
after every patch. A change of `fontFamily` brings the two settings that go with a font
(`applySubtitlePatch`, `patch.ts:133`): `fontFallback` becomes Geologica Black, and `letterEm` is
dropped for a shipped family or kept (default 0.7) for a font from the Mac. A patch that turns the
block plate on (`backgroundEnabled: true`, which is what Customize > Background "Dark" and "Light"
and the `plate` argument do) also drops `fx.linePlate` (Plain's pill) from the look, in the same
write: the pill is drawn over the block, so the two would stack (white text on a white pill). "None"
leaves the pill, and a patch with its own `fx` is taken as written. The Text colour row reads the
colour the text really sits on (`captionTextPlate`): the pill when the project has a look with one.

**What a look lays over the blob** (`resolveLookSettings`): the whole subtitle's face and colours;
`maxWordsPerLine`, `maxCharsPerLine`, `keepPunctuation`, `breakAtPunctuation` (and a minimum of 1:
a look keeps none); `lineRules: "plugin"`, `language: null`, `emphasis: "none"`, `pop: false`,
`dropPunctuation: false`; the place for the shape (`anchorV`, `insetY`, `anchorH`, `insetX`); and
four keys that exist only here, **resolved only**: `safe` (`{ columnPct, floorInsetY }`),
`fontFallback`, `letterEm` and `motion` (`{ kind, enterMs, exitMs }`). They are `null` for a project
with no look, are never stored, and `patchCaptionSettings` never writes them. Everything the
resolver does not list is the blob's: Show captions, the lane, the face guard and Claude's emoji.

**Choosing a look** is `withLook(doc, look)`
([`looks/project.ts:26`](../../src/lib/ai-edition/looks/project.ts:26)): a deep copy of the look
into `project.look`, and in the stored blob `lineRules: "plugin"` and `language: null`, nothing
else. `enabled`, the lane, the face guard, the emoji, every line cut, join and hidden word and the
translation layer stay as they were (the layer stays in the file, unread). It is one
`saveDocument(next, { history: true })`, so one Cmd+Z brings back the project as it was, an old
style and a translation included. `withDefaultLookForEdit` (`project.ts:43`) is what the
talking-head edit (`applyYapping`) calls: a project with no look whose caption style is still the
default one (`classic`) gets Filmareto, where it used to get the old "punch" style; a project that
has a look, or a style someone chose, is left alone, and the old blob's positions and line settings
are not carried, because a look has its own.

#### Positions per shape, the safe frame and the face floor

A look keeps one place per output shape (`positions.portrait`, `positions.landscape`).
`lookKindForAspect` (`looks/read.ts:23`) says **portrait below an aspect of 1.5 and landscape from
it**, the threshold `captionSafeColumn` already used, so 1:1, 4:3 and 4:5 use the portrait numbers.
Switching the output between 16:9 and 9:16 moves the caption to the look's place for that shape and
back; the Position controls edit the place of the current shape only.

| | Portrait | Landscape |
|---|---|---|
| anchor | bottom, centred | bottom, centred |
| `insetY` | 37.5: the bottom edge at y 1200 on 1080 by 1920, so a one-line pill centres near y 1150 | 1.5 (today's default) |
| `insetX` | 6.1, read only for a left or right anchor | 10 |
| `columnPct` | 66.67 (720 px; the spec's limit is 780 px) | 68 |
| `floorInsetY` | 25 (y 1440) | 11 (`CAPTION_FLOOR_INSET`, today's) |
| `insetY` bounds | 25 to 50 | 0 to 50 |

**The safe frame** on a 1080 by 1920 frame is x 65 to 930 and y 270 to 1440
(`PORTRAIT_FRAME` in `model.ts:172`); anything centred sits on x 540 with a half-width of at most
390 (x 150 to 930). A caption stays inside it in every frame, animation included. What the code
enforces:

- **The face floor.** The face guard (`captionFaceGuard`,
  [`captions/faceSafe.ts`](../../src/lib/ai-edition/captions/faceSafe.ts)) moves a caption down
  under the chin of a zoomed face, never lower than `captionFloorFor(settings)` (`faceSafe.ts:35`):
  the resolved `safe.floorInsetY`, or 11 for a project with no look. For a look the floor is the
  place's `floorInsetY` plus the line plate's bottom padding (`padYEm` times the font size, as a
  percentage of 1080: 1.06 for Plain at 30 px, so 26.06), so the **pill**, not only the letters,
  stays above y 1440 (capped at 50, in both shapes). The old floor of 11 would have let a
  caption reach y 1709.
- **Portrait only.** A caption anchored to the bottom has its `insetY` raised to at least that
  floor, so a Position at the bottom of the range cannot put the pill below y 1440. A line plate's
  pill reaches past the text box by `(padXEm - 0.2) x fontSize x 1.78` px on each side (the text
  layout already reserves 0.2 em), so the column narrows by that reach and a centred pill stays
  within 390 px of x 540. A left or right anchor keeps its margin off the frame edge (at least 6.02 %
  or 13.89 %, which is x 65 or x 930) and its column no wider than what is left, so the whole box is
  inside x 65 to 930.
- **The emoji.** On a looked, bottom-anchored portrait caption, Claude's emoji is **not drawn** when
  its box would end below y 1440 (`cues.ts`, `safeBottomPct`): skipping it is better than moving it,
  because placement never knows the block's height. For Filmareto that is a Position under about 32.

The Position controls read the **stored** look, not the resolved settings (which are raised and
narrowed): a slider that read them would show 26.1 for a Position of 25 and write the raised value
back on the first touch. The renderer draws the resolved values.

#### Fonts

- **Shipped fonts.** The compositor ships 19 families (`TEXT_FONT_FAMILIES`,
  [`src/lib/textFonts.ts`](../../src/lib/textFonts.ts), files in `public/fonts`): seven in two
  files (regular and bold) and twelve single-file title faces. Four of them have no lower-case Greek
  (Lora, Oswald, Caveat, IBM Plex Mono: `FONTS_WITHOUT_GREEK`), so a look may name only the other
  fifteen (`greekFontFamilies()`); an old project keeps all 19.
- **A font from the Mac.** A look's `subtitle.fontFamily` may be any name (an own look can use CF
  Asty Std Black). `fontFallback` is the shipped family drawn when the font is not there: Geologica
  Black for the five and for any look whose font changes, so every look the app writes carries one.
  A hand-edited `looks.json` entry with `fontFallback: ""` does not: its text takes the old path
  below. The scene sends the look's name as it is and the fallback beside it (`fontFallback`,
  resolved to a shipped family); an old project's names (and that entry's) still go through
  `resolveTextFontFamily`, so a name that does not ship still draws as the default, exactly as
  before. **The fallback is opt-in per text**, so nothing about an old project changes. Only the
  base text carries it: the emphasis runs of part 3 do not yet.
- **The compositor**, when the text carries a fallback. macOS (`font_for`,
  [`text_macos.rs:735`](../../crates/compositor/src/text_macos.rs:735)): a shipped family from its
  own file, otherwise the fallback unless the font is installed. CoreText never fails on a missing
  font, it answers Helvetica, so `system_font_installed` (`text_macos.rs:621`) compares the answer's
  full name, PostScript name or family, ignoring case, with the name asked for. With no fallback in
  the text the old behaviour stands. **Windows and Linux cannot see installed fonts**: any family
  that does not ship maps to the fallback (`drawn_family`,
  [`text_fonts.rs:87`](../../crates/compositor/src/text_fonts.rs:87)), so an installed font is
  never used there. The two call sites, `compositor_windows.rs` and `compositor_linux.rs`, were
  never compiled locally: a Windows and a Linux CI build is the only proof they build.
- **Measuring.** The line layout in `cues.ts` estimates a letter's width (`emPerLetter`). A font the
  app does not ship is measured at 0.7 em unless the look states `letterEm` (honoured for any
  font), wider than every face that ships, so lines break early instead of overflowing. There is no
  unified text measurer yet (part 3's fit rule needs one).
- **"Is this font installed"** really asks "can the compositor draw it": a shipped family is always
  yes, macOS asks CoreText, and everywhere else the answer is no
  (`system_font_installed` in `text_fonts.rs`, the napi `font_installed`, the bridge call
  `compositor/fontsInstalled`, at most 20 names a call). A browser tab, a missing addon or a throw
  answer yes (a broken probe must never claim a font is missing). The pane asks only through
  `useInstalledFonts`
  ([`src/native/hooks/useInstalledFonts.ts`](../../src/native/hooks/useInstalledFonts.ts)), which
  never asks about a shipped family and **never asks again within a session**: a font installed
  while the app runs reads missing until the app restarts, which the note says.
- **Names.** `lookFontName` ([`looks/fontName.ts:43`](../../src/lib/ai-edition/looks/fontName.ts:43))
  is the one rule the pane's "Font on this Mac" field and the `fontFamily` argument of
  `setCaptionSettings` both read: trimmed, at most 80 characters, a shipped family written as the
  app spells it in any case, and the four families with no Greek refused (the pane says so, the
  tool reports it).

#### Subtitle motion

`look.motion.subtitle` is `"cut"` or `"ease"` (`subtitleMotionOf`; any other word reads as a cut).
Filmareto, Plain, Editorial and Neon ease; Tutorial cuts. It resolves to `settings.motion`
(`motionOf`, `resolve.ts:44`): for an ease, the entrance is `frames.label[0]` frames at `fps`, 8 at
30, **266.7 ms**, and the exit is the entrance times `exitRatio` (0.75), **200 ms**; a cut has
neither.

- **Curve.** The compositor's existing `fade` animation: `ease_out_cubic`, which is GSAP's
  `power3.out`, in, and the same curve played backwards out (a `power3.in`), with no scale and no
  move, so it cannot overshoot. Its lengths were fixed constants (700 ms in, 300 ms out), so
  `text_animation_timed` ([`text_anim.rs:84`](../../crates/compositor/src/text_anim.rs:84)) takes
  optional ones from the scene text (`animationMs`, `animationOutMs`): `None` is the old constant,
  `Some(0)` is no motion at that end, and a region shorter than both lengths together shares its time
  in proportion. `word-pop` and `pulse` ignore them. An old project keeps its `word-pop` or none,
  untouched; a look never gets `word-pop`.
- **Entrance.** Every new line eases in, except the second cue of a line that a clip seam cut in
  two (`deriveCaptionCues` makes two cues linked by `continuesFrom`, and the second has no entrance,
  so the line, whole at the seam, does not fade in again).
- **Exit, only where a caption leaves into silence** (`captionCuesToTextRegions`, `cues.ts:861`):
  when the next cue starts **after** this cue's `endMs`, or there is none. A cue followed at once by
  another cuts into it, because an exit between continuous lines would blink. So, for three cues
  where the first two touch and the third follows after 600 ms of silence, the entrance is 266.7 ms
  on all three and the exit is 0 for the first and 200 ms for the second and the third. Between two
  continuous lines the old one cuts out and the next fades in from nothing, a short dip that is by
  design.
- **A trim** cuts one caption into pieces when the cut is projected onto the source
  (`projectRegionsToSource`); `carryEaseAcrossPieces`
  ([`sceneDescription.ts:813`](../../src/native/sceneDescription.ts:813)) keeps the entrance on the
  first piece and the exit on the last, so a caption cut by a seam or a trim comes in once and goes
  out once.
- **Word by word.** A cue drawn as one region per word (a look that follows the words) has the
  entrance on its first region and the exit on its last (when it ends into silence); the words in
  between change the lit word and nothing else. Claude's emoji takes the whole cue's animation.
  With a cut, every region, the emoji included, is `"none"`.
- **Windows and Linux** keep `text_animation_state` and ignore the lengths: every cue of an eased
  look draws the old fade, 700 ms in and 300 ms out. A known gap.

#### Own looks: `looks.json`

The owner's own looks are one file, `looks.json`, in the app's data folder (`userData`):
`{ "version": 1, "looks": [...] }`. They are copies of a look with the colour, font, size or
position changed ("Save as my look"), kept by `LooksStore`
([`electron/looks/looksStore.ts`](../../electron/looks/looksStore.ts)) in the main process and
reached through the `looks` domain of the native bridge (`list`, `save`, `delete`) and the
`useMyLooks` hook.

- **Reads trust nothing.** Every entry goes through `checkMyLook` (`readLook`, so every number is
  clamped, a name is cleaned and a built-in's id is refused). An entry that fails is skipped with a
  warning, and so is a second entry with the same id. A file that is not a looks file (not JSON, not
  an object, another `version`, `looks` not a list, or empty) reads as no looks, and **before the
  next write it is moved aside to `looks.corrupt-<ms>.json`**, never read back and never
  overwritten: a newer build's file survives an older build's first save. Reading never writes.
  A failure of the disk itself (a folder where the file should be, no permission) does throw.
- **Writes are atomic and serial.** Temp file, flush, rename (`renameWithRetry`), through one
  promise chain per store, so two saves that start together both land. At most 200 looks; an id is
  `mine_` and 8 hex characters; a name is at most 40 characters, in NFC, with no line breaks.
- **A name is a key**, decided under the store's lock: a save whose id nobody has but whose name
  (any case) another look has replaces that look and keeps its id, so the pane and Claude's
  `saveCaptionLook` racing on one name cannot leave two looks of it. The one name an own look never
  takes is that of a look that ships: it gets a number (`Filmareto 2`).
- **`save` rewrites every other own look from `readLook` output.** What this build cannot read is
  gone from the file after a save, **so an older build's save drops what a newer build wrote**, new
  fields and unreadable looks alike (decision 13 again).
- **Isolation.** The file is in the app's own data folder (`app.getPath("userData")`), so a dev
  build started with `OPENSCREEN_USER_DATA_DIR` has a file of its own, apart from any installed
  app's. The stdio `openscreen mcp` process builds its own store over the same file (one writer
  in practice).

#### The pane

The Look block of the Captions pane
([`captions/LooksSection.tsx`](../../src/components/ai-edition/captions/LooksSection.tsx)) lists the
five looks, then "My looks", as tiles in two equal columns. A tile is a **DOM specimen** (the look's
font, colours and plate drawn in CSS, not an image from the compositor), so a look that ships and an
own look take one path. A click is `useCaptions().chooseLook`: one undo step.

- **An old project** shows "Choose a look", and "Old style: <name>" above it unless the style is the
  untouched default (Classic). A project whose own look has since been deleted shows no pressed
  tile.
- **A look whose font the compositor cannot draw** gets a note in this block, always visible with
  Customize closed: "<font> isn't available here. <fallback> is used instead. Restart the app to
  check again." The copy is platform-neutral on purpose.
- **Save as my look** takes a name and copies the project's look, positions included. It is disabled
  with "Choose a look first" on an old project (an old style has no emphasis or graphics to save).
- **Customize** edits the project's copy of the look (one undo each): the Greek-capable fonts (15)
  and, on a looked project, the "Font on this Mac" field, bold, size (16 to 140 px), all capitals, the
  colours, the plate and its opacity, the Position and the line controls. An old project keeps its
  controls and all 19 families. What went is choosing an old style, the translation controls (the
  Translate and Display rows), and the 38 style images no title uses (the 25 title styles keep
  theirs, in the text inspector, until part 4).
- **The Position slider** reads the stored look, in the portrait range 25 to 50 and the landscape
  range 0 to 50, and its reset returns to the catalog look's place for the current shape (an own
  look has no reset).

#### Old projects, and an older build

A project with no `project.look` draws exactly as it did before: the snapshots in
`src/lib/ai-edition/captions/__snapshots__/legacy-*.json` and
`src/native/__snapshots__/scene-legacy-*.json` pin it. A
project that still shows a translation keeps drawing it until a look is chosen; choosing one shows
the transcript's own words in an editable list.

An **older build** (one from before looks) reads a looked project, does not know `project.look`, and
drops it on the next save: the captions then draw from the stored blob, which a look never fills, so
they come back as the old style the project had. Line cuts and hidden words are flags on transcript
words, and a build that predates them drops those too; the emphasis and graphics of parts 3 and 4
go with the look. One thing the older build does keep: choosing a look wrote `lineRules: "plugin"` and
`language: null` into the stored blob (`withLook`), so its save shows the old style on the plugin line
engine, with any old translation no longer selected. That is the design spec's decision 13, and the
release notes say so (`packaging/publish-release.sh`).

### Emphasis

A video that has a look can give any caption line, or any range of words in it, another graphic
from the kinds the look allows: Wide, Capitals, Serif word, Box, Key word in line, Counter and
Invert. The look draws the subtitle; emphasis is the second half of the owner's «ένα κεντρικό style
υποτίτλων και, σε κάθε γραμμή, ένα άλλο graphic». It is drawn by the compositor, exported with the
video, undone with one Cmd+Z, and part of the captions: Export for Resolve leaves it out with them.

#### The entry and its reader

`transcripts[].emphasis` is a list of `{ id, fromWordId, toWordId, kind, text?, suggested }` on each
asset's transcript ([`emphasis/model.ts`](../../src/lib/ai-edition/captions/emphasis/model.ts)). The
schema stores it as `unknown[]` (`transcriptSchema` strips unknown keys, so an unlisted key would
vanish on load; a strict entry schema would let one bad entry refuse the file). Everything that
reads it goes through `readEmphasis`, which validates, clamps and normalises: an entry with a
missing id, an unknown word id, a reversed range, a kind that is not a short string, a duplicate id
or a word shared with an earlier entry is dropped, never repaired, and never refuses the file. At
most 500 stay, `id` at most 64 characters, `kind` 32, `text` 120. A kind is a plain string, never a
zod enum: a kind this build does not know is kept in the file and not drawn. **Kept** is
`suggested: false`; a suggestion is never drawn. A project with no look never draws emphasis, even
when its file carries entries. A project without emphasis draws byte-identically to before (the
snapshots `look-*.json` and `scene-look-*.json` pin each look).

An entry is drawn only when the project has a look, the entry is kept, its kind is one the look
draws (`drawnKindsOf`: the kinds it lists, and Key word in line besides when it lists any), and its
asset is not generated media (`emphasis/resolve.ts`). Switching look, closing a kind in Customize or
choosing Plain (no kinds) hides the entries without deleting them; switching back restores them,
and the list shows them dimmed with the reason.

#### The glue

A kept entry glues its words in the line engine (`noBreak` on every word but the last), so the row
list and the video have the same lines. The owner's own cut (`breakAfter`) still wins over the
glue: such an entry spans two lines. A suggested entry never glues, so a suggestion does not
re-flow the list.

#### The lockup

The line that holds a big entry is one **lockup**
([`emphasis/blocks.ts`](../../src/lib/ai-edition/captions/emphasis/blocks.ts),
[`emphasis/lockup.ts`](../../src/lib/ai-edition/captions/emphasis/lockup.ts)): the entry's words
big, up to 4 words before it on a small line above (`BEFORE_MAX`), up to 3 after it on a small line
below (`AFTER_MAX`), all taken from the same caption line (an entry that spans lines takes the words
before it from its first line and after it from its last, and the lines between vanish). The
subtitle steps aside for those words and resumes on the next. The block starts at its first word,
ends at the line's end, stays at least 1 s (`MIN_STAY_MS`) and at most 3 s (`MAX_STAY_MS`), 4 s for
the first block of the video when it starts within 8 s (`HOOK_*`). `planEmphasis` returns the
`covered` ids: an entry that loses its line to another is not drawn. Key word in line is not a
lockup: it is a styled run inside the subtitle (`cues.ts`, `CaptionTextRun`), drawn at 1.18 times
the subtitle's size in the face and colour the look's `emphasis.inline` names, and not drawn when a
big entry took its line.

#### The files

All under `src/lib/ai-edition/captions/emphasis/`, pure, each with its test:

| File | What it does |
|---|---|
| `model.ts` | The entry, its limits, `readEmphasis`, `withEmphasis`, `nextEmphasisId`. |
| `kinds.ts` | The seven kinds: words each takes, designs and sizes, packs, the constants below. |
| `words.ts`, `suggest.ts` | The plugin's power words and scoring; suggestion by the plugin's rules. |
| `pick.ts`, `counter.ts`, `choices.ts` | Which kind a stretch gets and which words a kind takes; the number a Counter counts to; what the list offers for a line or range, with the reason a kind is unavailable. |
| `fit.ts`, `metrics.ts`, `fontMetrics.data.json` | The fit rule, and the synchronous text measurer with its generated table. |
| `lockup.ts`, `blocks.ts`, `regions.ts` | The stack's geometry; the blocks on the ruler; the stack as caption regions with their timing and fades. |
| `resolve.ts`, `ops.ts`, `labels.ts` | Which entries are drawn; set, change, keep, remove, suggest as `(document) => document`; the i18n key of a kind. |

Every edit is built on `withTranscript` like `captions/wordEdits.ts`: one `saveDocument` and one
undo per action, for the pane, the Claude tools and the MCP server alike. Z order: a lockup's
regions sit at `EMPHASIS_Z_INDEX_BASE` (150 000), above the subtitle
(`CAPTION_Z_INDEX_BASE` 100 000 + index).

#### The geometry and its constants

Sizes are app font units (the 1080 by 1920 reference pixel times 0.5625, `PX_PER_UNIT`, part 2's
conversion). From `kinds.ts`, whose sources are the spec's numbers and the plugin's
`rant_style.json`:

| Kind | Face | Size | Colour | Words |
|---|---|---|---|---|
| Wide | Syne ExtraBold, capitals | 79 | accent | 1 to 3 |
| Capitals | Geologica Black, capitals | 67 | accent | 1 to 2 |
| Serif word | Baskerville Bold Italic (fallback LT Remark Black Italic), as written | 101 | accent | 1 |
| Box | Geologica Black, capitals, on a plate | 43 | the look's `box.text` on the accent plate | 2 to 6 |
| Key word in line | the look's `emphasis.inline` face | 1.18 times the subtitle | accent | 1 |
| Counter | Geologica Black, capitals | 67 | accent | 1 to 2 (a number, and its label) |
| Invert | Geologica Black, capitals | 102 | white, blended by difference | 1 |

Tracking is -0.03 em for every big kind (`TRACKING_EM`). A kind is chosen on its own only when its
big line keeps at least `FIT_MIN = 0.8` of its designed size inside the width (the plugin accepts
0.55 and prefers 0.8: one constant flips it). The width of centred emphasis is 780 px of 1080 (the
spec's x 150 to 930: `WIDTH_PORTRAIT_UNITS` 438.75) and, in landscape, the look's caption column; a
Box counts its plate (text plus 2 times the pad). Wide, Capitals, Serif word and Invert break three
words or more after the second (`bigLines`). The stack's bottom edge sits where the subtitle's bottom
edge sits, growing upward; the ink boxes of its lines are separated by 10 px of the 1080-wide
reference (`GAP_UNITS` 5.625), and a line's centre is its ink centre moved by the font box (ascent,
descent, cap height). The face guard and the floor apply to the whole stack, multiplying every
length by the guard's scale. The stack stays inside the portrait safe frame (x 65 to 930, y 270 to
1440; centred emphasis within x 150 to 930) at the guard's smallest scale 0.72 and at the floor.

#### The measurer, its generator and the drift test

The scene builder runs in the renderer and in main, so no canvas can measure text.
`scripts/gen-emphasis-metrics.py` (Python 3 and fontTools) writes
`fontMetrics.data.json`: unitsPerEm, ascent, descent, cap height and the advance widths of Greek,
Latin, digits and the usual marks, for four families (Baskerville Bold Italic, Geologica Black,
LT Remark Black Italic, Syne ExtraBold). `metrics.ts` (`lineWidthUnits`, `fontBoxOf`) reads it
synchronously. `metrics.test.ts` is the drift test: for the three shipped fonts it reads the font
file in `public/` and compares the table, so a font file that changes without the generator being
run again goes red. Baskerville is a macOS system font and is only ever referenced by name; its
advance widths, as numbers, come from a generator run on a Mac, and the test pins a few of them
but cannot read the font. No commercial font is in the repo. For a font that may be missing on the
Mac (Baskerville), the fit is measured with the wider of the font and its fallback, so the same
words fit either way. `metrics.ts` is the one text measurer for everything that is not a subtitle
line; part 4's pills, cards and titles should use it.

#### The pieces, their timing and the fade

A lockup is a few text regions in frame space (the small line above, the big lines, the small line
below), each a caption-style text annotation (`regions.ts`). Fade only, never a move or a scale, so
nothing can leave the safe frame in motion: the big part comes in over
`look.motion.frames.big[0]` frames (500 ms at 30 fps) and out over that times `exitRatio`
(375 ms); the small lines over `frames.label[0]` (266.7 ms) and 200 ms. There is no sound.

**Counter is stepped regions.** The number goes from the previous Counter's value when the entry
right before it in time (the last counter piece, which survives non-counter entries in between) is a
Counter ending at most 3 s earlier and smaller, else from 0, with a `power3.out` curve
(`counterSteps`: one region per frame, equal values share a region) over the number word's own
duration clamped to 400 to 1000 ms, ending on the number. The regions share one id (`count`), as `caption-words` does, because
the compositor keeps one texture per id. It is TypeScript only, so Windows and Linux count too. A
Counter has no entrance fade (the counting is the motion) and a fade out. A counter cut in two by a
seam does not count again. A number written with a thousands separator (`1.250`) counts with it
in every step and in the final value.

#### The two Rust changes (macOS only)

Both are in `crates/compositor` and both add one optional serde field to the text payload in
`scene.rs`, which the other platforms ignore:

- `fontFallback`: a text run is drawn in its own fallback family when its `fontFamily` is not
  installed (`text_macos.rs`). This is what draws the serif in LT Remark Black Italic on a Mac
  without Baskerville, and the inline word in a face of its own.
- `blend: "difference"`: the word inverts what is behind it (`compositor_macos.rs`, white text
  only). Any other value means nothing.

**Windows and Linux** ignore both fields and were not compiled: Invert is a plain white word, Key
word in line has no font of its own (it takes the subtitle's), and a font that is missing falls
back as before. A Windows and a Linux CI build is the only proof they still compile.

#### The pane

In [`CaptionLinesList.tsx`](../../src/components/ai-edition/captions/CaptionLinesList.tsx) and
[`EmphasisSection.tsx`](../../src/components/ai-edition/captions/EmphasisSection.tsx):

- **Row button.** Every row has a star button that opens the menu "Emphasis" (automatic), the
  look's kinds in the look's order, and "Remove emphasis". For a whole line the app picks the
  words: Box takes the whole line when it has 2 to 6 words, Counter the first number and its label,
  every other kind the best-scoring word. A kind the line cannot take is greyed with its reason
  (`Needs a number`, `Needs 1 word`, `Needs 2 to 6 words`, `Too long for this kind`); the tools
  still take a kind that is only too long (it is drawn smaller, never under the subtitle's size).
- **A range menu and right-click.** Selecting words (drag from one word to another, or
  Shift+click) opens a small menu with the look's kinds for exactly those words; a right-click on a
  word opens the menu of the entry it is in, or of that word. Each action is one `applyEdit`, one
  save, one undo.
- **The Emphasis section** (under the looks): "Suggest emphasis", the count of suggestions with
  "Keep all" and "Clear suggestions", and a note when there is no look ("Choose a look to add
  emphasis.") or the look has no kinds ("Turn kinds on in Customize"). The menus of a range and of
  a right-click also offer "Keep emphasis" for the suggestions they touch.
- **Customize.** "Emphasis kinds" shows the three packs (Calm: Key word in line, Serif word,
  Counter; Strong: Wide, Capitals, Box, Counter, Invert; All kinds) as pressed buttons and each
  kind as a toggle, each keeping its order, and "Emphasis color" moves the accent: the Box fill, the
  big words, the inline word (`withLookEmphasis`, one undo). Closing a kind dims its entries in the
  list and removes them from the export.
- **The safe-frame overlay.** The pane's "Show safe frame" switch draws a dashed rectangle over the
  portrait preview only
  ([`SafeFrameOverlay.tsx`](../../src/components/ai-edition/SafeFrameOverlay.tsx), state in
  `usePreviewGuides`, rectangle from `PORTRAIT_FRAME.safe`): not in landscape, not in the export,
  and it never takes a pointer event.

#### Suggest and its rules

`suggestEmphasis` (`suggest.ts`) ports the Filmareto Captions plugin's `suggest()` and
`pick_roles()`: words are scored (power words, numbers with their label, intensifiers, a Latin word
in Greek speech, repeats), candidates are picked with a rhythm, then given a kind. The rules: the
first sentence (up to 14 words) gets one at once (the hook); two big picks are at least 6 s apart
(`GAP_S`); at most 8 a minute (`PER_MIN`, which the hook also skips); no two on one line and no two on the same word, unless a
score of 9 or more skips everything but the overlap check; a call to action in the last line
becomes a Wide whatever the fit (only when the look lists Wide); Key word in line goes on each sentence's longest word of 8 letters
or more (`INLINE_LETTERS`) at least 2.5 s from anything else. Words the script box lists score 10 and
the Claude read's key words 8, through the same rhythm filter. Kept entries are never suggested
again and count toward the cap. Suggestions are never drawn until kept; "Let Claude read the
captions" turns its key words into suggestions, never into drawn emphasis, and on a project with a
look the old key-word glow stays off. A failed Claude read leaves the rule-based suggestions in.

#### Carry-over

See [A new transcription keeps the user's work](#a-new-transcription-keeps-the-users-work): entries
move by time to the new words, with `emphasisCarried` and `emphasisDropped`.

#### Export for Resolve, the package, and an older build

`buildResolveExport` leaves emphasis out with the rest of the captions: `withoutCaptions`
(`electron/resolve-export/build.ts`) turns the stored captions off, no `caption-` or `emph-`
annotation reaches the scene, and the overlay carries no text.
`build.test.ts` pins it with a kept Box and a kept Counter on a looked project (it goes red when
`withoutCaptions` returns its argument unchanged). The package for another person carries the
entries because they are inside the transcripts: `clearSkipped` (`electron/package/buildPackage.ts`)
clones the document and clears optional paths only, and `buildPackage.test.ts` and
`openPackage.test.ts` pin that a kind kept and a suggestion survive pack and open with
`project.look` unchanged (a real rewrite of the transcripts in `clearSkipped` is what turns them
red). An **older build** drops `transcripts[].emphasis` on its next save, as it drops `project.look`
and the flags on words (decision 13 of the captions design spec: additive optional fields, no
`schemaVersion` bump); the release notes say so ("its emphasis and graphics",
`packaging/publish-release.sh`).

### Tutorial graphics

A video that has a look can also carry **speech graphics**: a Pill, a Steps list, a Title, a Lower
third and a Follow card, each hung on a range of spoken words and drawn in the look's own dress
(`look.graphics`: the title font, the plate colour and its opacity, the corner, the outline). Like
emphasis they are drawn by the compositor, exported with the video, undone with one Cmd+Z and
carried to a new transcription. Unlike the subtitle and emphasis they do not depend on the
Captions switch (see [The derivation](#the-derivation-and-the-captions-switch)). All of it is under
`src/lib/ai-edition/captions/graphics/`, pure, each file with its test, except `image.ts`
(a canvas) and the files named under [The pane](#the-pane-for-graphics).

#### The entry and its reader

`transcripts[].graphics` is a list of `{ id, fromWordId, toWordId, kind, fields, rows? }`
([`graphics/model.ts`](../../src/lib/ai-edition/captions/graphics/model.ts)). As with emphasis, the
schema stores `unknown[]` and everything reads it through `readGraphics`, which validates, clamps and
sorts by the first word. It drops an entry with an empty or over-long id (64), a repeated id (the
first stays), a word that is not in the transcript, a reversed range, or a `kind` that is not a short
string (32); at most 200 stay. **Entries may share words** (a Pill and a Steps list on one sentence is
legitimate: overlaps are flagged, not refused). A kind this build does not know is kept and not
drawn. `fields` keeps only `text`, `name`, `role`, `tag` and `image`, trimmed and cut to their
limits; `image` must be a `data:image/` URL of at most 200 000 characters.

| Kind | Fields | Words it takes | Limits |
|---|---|---|---|
| Pill | `text` (120) | 1 to 8 | one line |
| Steps list | none: `rows` of `{ wordId, text (60) }` | a row is anchored on its first word and takes 1 to 12 words (`GRAPHIC_WORDS.steps` is `[1, 12]`); its text defaults to the selected words | at most 4 rows and 45 s between the first and last row (`STEPS_SPAN_MAX_S`); a 5th row is refused |
| Title | `text` (120), `image` | 1 to 8 | one line, or two when one line does not fit the design size (broken at the space nearest the middle) |
| Lower third | `name` (60), `role` (60), `image` | 1 to 6 | name over a smaller role |
| Follow | `name` (60), `tag` (60) | 1 to 4 | name over a smaller tag |

A **Steps** entry's own `fromWordId` and `toWordId` are rewritten by the reader to its first and last
row; an entry with no valid row is dropped. Rows must be in strictly increasing word order. Rows and
extra keys of a kind this build does not know are lost on a round trip (accepted).

The words counted are the **drawn** ones (shown, with text); hidden words never count.
`setSpeechGraphic` takes the range from the first to the last drawn word and refuses a count outside
the table. For every kind but Steps it replaces the entries **of the same kind** that share a word;
a new Steps row joins the list whose span holds its anchor (or whose last row is before it, or first
row after it, within 45 s), else it makes a new list. An entry is **drawn** (`graphics/resolve.ts`)
only when the project has a look, the kind is known, the asset is not generated media and the entry
has what its kind shows (Pill and Title their text, Lower third and Follow their name, Steps a row).
A project with no look never draws a graphic, even when its file carries entries, and every look
(Plain included, which has no emphasis kinds) gives graphics. A project without graphics draws
byte-identically to before: the snapshots `look-*.json`, `scene-look-*.json`,
`scene-free-graphics.json` and `scene-hyperframes-graphic.json` pin it.

Every write is a pure `(document) => document` in `graphics/ops.ts`, built on `withTranscript`:
`setSpeechGraphic`, `setGraphicFields`, `changeSpeechGraphicKind` (keeps the fields the new kind has;
`text` becomes `name` going to Lower third or Follow; refuses a Steps list), `setStepsRowText`,
`removeStepsRow` (the last row removes the entry) and `removeSpeechGraphic`. A request they cannot
take throws `GraphicError`, whose message names the fix; callers (the pane, the tools) catch it.
One call, one save, one undo.

#### What is drawn, and when

Times are in source seconds first (`graphics/timing.ts`, constants in `graphics/kinds.ts`), then cut
into **pieces** on the ruler by clip seams and trims:

| Kind | Starts | Ends | Source |
|---|---|---|---|
| Pill | its first shown word | the end of the caption line holding its last word; at least 1.2 s, at most 6 s | Decision 13 (the spec says only "as long as the line") |
| Title | its first word | its last word's end plus 1.2 s; between 1.5 s and 4 s from the start | Decision 13 |
| Lower third | its first word | the later of the last word's end and start plus 3 s; at most 6 s | Decision 13 |
| Follow | its first word | the last word's end, clamped to 3 s to 4 s from the start | Decision 13 |
| Steps list | its first row's word; each row appears at its own word | the end of the line holding the last row plus 1.5 s | Decision 13 |

A block ends at most where the next block **of its kind** starts and never under 300 ms. A graphic
that lands on two stretches of the ruler is one entry with a piece per stretch; the **entrance is on
the first piece and the exit on the last**, so a seam cut comes in once and goes out once (and a
graphic that is cut in the middle by a gap in the voice-over lane vanishes abruptly at the gap: no
exit is drawn there). The fades are the look's: labels (Pill, Follow) take `motion.frames.label` and
cards (the rest) `motion.frames.card` at the look's fps, out = in times `exitRatio`. Fade only, never
a move or a scale. A Steps list is **stepped regions** of one card (one region per row start, the
card laid out once for all its rows so it does not jump). A Title's or Lower third's image is a
separate image region with the scene's fixed 260 ms fade, not the look's.

#### Positions and the safe frame

`graphics/places.ts`. The **9:16 numbers are the spec's**, in the 1080 by 1920 reference; the 16:9
numbers are Decision 14, **mine, and the owner checks them on his first real video**. Aspects below
1.5 use the portrait numbers (1:1, 4:3, 4:5 too, as the looks do).

| | 9:16 (spec) | 16:9 (Decision 14, unchecked) |
|---|---|---|
| Pill | row y 1310 to 1420, centred on x 540 | bottom-centre, bottom edge at 84 % of the height |
| Follow | the Pill's place | the Pill's place |
| Title | centre of the frame, lowest edge 75 % (y 1440) | centre, floor 100 % |
| Lower third | centred, its bottom edge where the subtitle's is (the subtitle steps aside) | left 6.1 %, bottom 86 % |
| Steps list | from 16 px under the subtitle's real bottom edge to y 1440 | left column at 6.1 %, top 52 %, floor 84 % |
| width | 438.75 units (x 150 to 930) | the look's caption column (`limitUnits`) |

The **safe frame** is x 65 to 930 and y 270 to 1440 of the 1080 by 1920 frame (the same as part 3's;
centred graphics stay within x 150 to 930). A plate that cannot stay above its floor is moved up to it
and flagged `overflow` in the layout. In portrait a plate fitted to the floor stops **6 px above it**
(`marginPct`, 0.3125 %, like the emphasis lockups' `BOTTOM_MARGIN_UNITS`): the Steps list has 126
units of room under the Filmareto subtitle (224 px), 122.6 after the margin: 3 rows fit at full size
(4.62 em), 4 rows at the scale that fits, **never under 0.8** (`STEPS_SCALE_MIN`; at 0.8 a 4-row list
needs 123.1 units and uses 0.5 of the margin).

**Where the compositor draws the plate.** The region's box is centred on the plate's centre moved up
by `plateDropUnits` (`regions.ts`): the compositor centres the text block in the box and draws the
plate round the ink of its lines, so the plate's centre sits `0.357 em - the font's descent` below
the box's centre (0.083 em in Geologica Black and Syne, 0.115 em in Inter), at any size, for one
to four lines and for mixed sizes. Measured on the compositor's own plate (a Rust probe); the first
model put the plate at the box's centre and every graphic was drawn 3 to 5 px low (a 4-row list
ended at y 1443 to 1445, a Follow card at 1441 to 1442). The Windows rasteriser is not measured.

#### The geometry

`graphics/layout.ts` measures with part 3's synchronous table (`emphasis/metrics.ts`), in app font
units (1 px of the reference is 0.5625 units; 1 % of the frame's height is 10.8 units, and **1 % of
its width `aspect x 10.8` units** (6.075 at 9:16, 19.2 at 16:9; `layOutGraphic` takes `aspectValue`)). Designed sizes (`DESIGN` in
`kinds.ts`) and plate paddings in em of the kind's own size:

| Kind | Size | Plate padding (x, y) |
|---|---|---|
| Pill | 30 | 0.6, 0.3 |
| Steps row | 26, pitch 1.3 em | 0.7, 0.45 |
| Title | 44 | 0.7, 0.4 |
| Lower third | name 30, role 22 | the Title's |
| Follow | name 30, tag 22 | the Pill's |

The ink of a line is 1.12 em (`inkEm`); the plate height is the pitches plus the two end ink boxes plus
the paddings, and a size shrinks only to fit the width (`sizeForRoom`). The font is
`look.graphics.titleFont` (with the look's fallback), **bold when the family is Inter**, the single
face otherwise. The table `fontMetrics.data.json` gained **Inter** from `Inter-Bold.ttf`: it is a
**Bold-only** table, so an Editorial subtitle (Inter Regular) measures 4 to 6 % wide, on the safe side.
`gen-emphasis-metrics.py` writes it and `metrics.test.ts` is the drift test.

The **plate** is the text path's `fx.linePlate` with `block: true` (one box for all lines), with the
look's colour at its opacity and corner; the look's **outline** is `linePlate.stroke { color, em }`
(an optional field in `SceneLinePlate`). On macOS the stroke runs along the plate's own edge, inset by
half its width so it stays inside the rectangle, and never wider than the plate's smaller side; a
plate wider than the text overhangs a left-aligned box, so the texture margin grows for a `padXEm`
above 0.6 (up to 0.6 the margin is the old one, byte for byte). Left-aligned boxes (Steps rows, 16:9
Lower third and Steps list) start a frame inset (0.2 em) before the text. Lines of unequal size (the
name over the smaller role) are `runs` with a `sizeMul`, spaced by one `leading`. A Title's image sits
64 units (at scale 1) above its plate with an 8-unit gap; a Lower third's image is left of the plate,
as tall as it.

#### The subtitle steps aside

`graphics/aside.ts` and `derive.ts`. A **Title** and a **Follow** card remove their own words from
the subtitle (a stretch from their first word's start to their last word's end); a **Lower third**,
which sits where the subtitle does, holds it off for its whole block (3 to 6 s: every word spoken
meanwhile is not subtitled). **Pill and Steps list never step it aside.** The words before the
graphic end their line where it starts and the words after it start a line of their own
(`stepAside`). A graphic that steps the subtitle aside **wins over an emphasis** on the same words:
an entry whose words are all inside the stretch is covered (`coveredByAside`), not drawn, and said so
in the list and in `getCaptions`.

#### Collisions and the warn outline

`graphics/boxes.ts` turns every drawn plate, image, lockup and free graphic into a box in % of the
frame (the same layouts the regions are drawn from). `findCollisions` finds the pairs live at a time
(start inclusive, end exclusive) of different entries that overlap by more than 2 px of the reference
in both axes. **The collision set** (Decision 12): graphic with graphic, graphic with emphasis,
graphic with free, emphasis with free; **free with free and emphasis with emphasis do not collide**
(a lockup's lines and one key group's keycaps touch by design). "Free" is a frame-space text or image
annotation that is not an auto-caption (keycaps, images, titles). **A PiP, an arrow and a blur are not
in the set**, and neither is the subtitle (it steps aside or sits above the Pill band by position).
`GraphicCollisionOverlay` draws a `--warn` outline round each colliding box in the **paused preview
only**: it is DOM over the canvas, never in the scene, never in an export, and never takes a pointer
event. The Graphics section lists up to 5 overlap notes.

#### Captions up here

A stretch of speech can put its **subtitle, emphasis and Pill, Steps list and Follow at the top** of
the frame ([`captionsUp.ts`](../../src/lib/ai-edition/captions/captionsUp.ts), Decision 6). It is a
**word flag** (`word.caption.up`), not a timeline lane: it moves with its words, is carried over by
time and undone with one Cmd+Z, and the list marks the row with a chevron. A line is up when its
**first shown word** carries the flag: the whole line moves, so a selection that starts mid-line
moves the next line, not the first; the pane sets the flag on whole rows so this never shows. The op
needs a look and refuses generated media. `upCaptionSettings` pins the subtitle to the top with
`insetY` 15.625 % (y 300, inside the safe frame's 270) in 9:16 and 6 % in 16:9 (Decision 14); **the
face guard is not asked** (nothing is above the top). Lockups take the same inset; Pill, Follow and
Steps hang from 16 px under the up subtitle's bottom (the inset plus a two-line block), and an up
Lower third takes the top edge. There is no timeline lane for it.

#### Free graphics and "Apply look to graphics"

A new title, picture-in-picture, arrow or keycap made after choosing a look takes the look
([`looks/graphicsStyle.ts`](../../src/lib/ai-edition/looks/graphicsStyle.ts)):

- **Title** (an annotation text): the title font, bold for Inter, 40 units, the look's text colour,
  and a line plate with the look's fill, opacity, corner and outline (padding 0.5 and 0.25 em).
  `fitTextBox` reads the plate's own padding, so the box fits it after a retype, a size change, a
  format change and an agent edit. On a looked project the 25 title styles are not offered ("Title
  style comes from the look"); a title that carries one keeps drawing it.
- **PiP**: the corner from `radiusPx`, the border from the outline (the fill when there is none).
- **Arrow**: the outline colour, else the fill.
- **Blur**: unchanged (Ruling 19: a black 72 % tint on a privacy tool is a visible change nobody asked
  for).
- **Keycaps**: the look's theme and title font; the legend is stored in `keycapToken` (one cap or
  "+").

**Apply look to graphics** (the Look block's button, [`looks/applyToGraphics.ts`](../../src/lib/ai-edition/looks/applyToGraphics.ts))
is the only thing that restyles what already exists, in **one Cmd+Z**: titles (the look's style over
today's defaults, never over the old one; the animation, italic, underline and alignment a hand set
stay unless one of the 25 packs had set them; then refitted), PiPs, arrows, and keycaps that have a
`keycapToken` (redrawn by the editor, which has the canvas). **Left**: blurs, plain pictures,
auto-caption lines, and **keycaps made before part 4**, which have no token and are never redrawn
(counted in `keycapsLeft`, and the toast says how many). The toast counts what changed; **when
nothing changed there is no feedback** (a second press looks like nothing happened).
`applyLookToGraphics` is also a tool, which counts keycaps and never redraws them.

**Keycaps in the pill's place.** On a looked 9:16 frame new keycaps sit centred on y 1365 (the
Pill's row), 5.7 % tall (109 px, inside the 110 px band), and go to y 1010, above the subtitle, when
a Pill, Steps list or Follow plays at that time (`keycapPlace.ts`). Landscape keeps today's place
(centre 86 %, 6.5 % tall, Ruling 18), and `cutout-stack` keeps 62 %. A keycap is a static picture:
a Pill added later is flagged by the warn outline, not moved.

#### The Graphics tab

The four HyperFrames templates that came with the app (Hook, Lower third, Word pill, CTA follow) are
**hidden** from the Graphics tab's list (`electron/graphics/retired.ts`, `graphics:list`). Their
folders stay, and `locate`, `renderGraphic` and `previewGraphic` still see them: a project that has
one re-renders it by its id for another machine or format. The tab shows your own HyperFrames and any
template that is not retired, and says so when it is empty.

#### The pane for graphics

In [`CaptionLinesList.tsx`](../../src/components/ai-edition/captions/CaptionLinesList.tsx) and
[`GraphicsSection.tsx`](../../src/components/ai-edition/captions/GraphicsSection.tsx), only on a project
with a look:

- **The Graphic menu.** The range menu (drag or Shift+click) gains a heading "Graphic", the five
  kinds (greyed with the reason: `Needs 1 to 8 words`, `A list holds at most 4 rows`), and "Captions
  up here" or "Captions back down", over part 3's emphasis entries.
- **Right-click** on a word that carries a graphic opens the graphic's menu: the other kinds, "Remove
  graphic", and for a Steps list "Remove row" and "Remove graphic". **A word that carries a graphic and
  an emphasis opens the graphic's menu only.** Plain (no emphasis kinds) opens it too. Every action is
  one `applyEdit`; a refusal is toasted ("Not changed") and the document stays.
- **Marks.** A shown word has `data-graphic="<kind>"` (the first entry that marks it), a row with
  graphics has a small kind icon, and a row that is up a chevron.
- **The Graphics section** (under Emphasis): one row per entry in time order with its kind, its time
  (a button that seeks there), a text input for each field (a Steps list one per row), a button to
  remove the picture (an image is picked with a file chooser and brought to at most 512 px on its
  long side and 200 000 characters, PNG with transparency, JPEG otherwise; a file over 5 MB is
  refused), and the buttons that remove the row or the graphic. A field saves on blur or Enter, Esc
  gives the old text back, and an empty Pill or Title text is refused in the section (the tools
  refuse it too).
- **A title image is a data URL** in `fields.image` (Decision 7): a path would not travel in an
  editor package, and large images grow the document.

#### Carry-over

`carryOverWordEdits` carries `transcripts[].graphics` by time, as emphasis (the same overlap rule and
40 % floor). A Steps row is carried as a degenerate range (its word to itself); a row that finds no
word is lost, and a list left with no row goes with it; the reader then has the last word (a row that
now shares a word or runs out of order is lost too). `graphicsCarried` and `graphicsDropped` are
counted in **rows for a Steps list and in entries for any other kind**; the dropped count folds into
the same "edits not carried" toast, and the MCP `transcribe` tool reports `graphicsLost` (only when
non-zero). `caption.up` is a caption flag and moves with the other flags.

#### The derivation and the Captions switch

`deriveCaptionAndGraphicLayers` (`cues.ts`) derives the subtitle, the lockups and the graphics from
the same lines in one pass (`graphics/derive.ts`): the subtitle steps aside **before** emphasis is
planned. The graphics are **never gated on `captions.enabled`**: with the Captions layer off the
cues and lockups are empty and the graphics still play. `sceneDescription.ts` draws them after the
emphasis (z index base 160 000, above emphasis at 150 000 and the subtitle at 100 000). Region ids
are `sg-<asset>-<entry>-card-<n>` and `...-image-<n>`, so no `caption-` or `emph-` filter drops them.
An asset with no lines (not on the captions lane) plays nothing.

#### Export for Resolve

`buildResolveExport` runs the scene through `withoutCaptions`, which turns the stored captions off:
the **subtitle and emphasis are out** of the overlay (Ruling 20), the **graphics are in** (their ids
start `sg-`, so the filter keeps them, and the overlay exists when there is one) and
`build.test.ts` pins it. **Blur stays out** of the overlay with its existing warning (an alpha overlay
has no footage to blur: Decision 2). In Resolve the subtitle is the plugin's, so **nothing steps aside
there** for a Title, Lower third or Follow on V4: a Lower third sits on the plugin's subtitle and the
editor moves one by hand. The package for another person carries the entries (they are inside the
transcripts, and an image is a data URL), and an **older build** drops `transcripts[].graphics` on its
next save, with `project.look`, the flags and the emphasis; the release notes say so.

#### The tools

See [Tools for Claude](#tools-for-claude-agent-and-mcp): `setCaptionGraphic`, `removeCaptionGraphic`,
`listCaptionGraphics`, `setCaptionsUp` and `applyLookToGraphics`.

### Tools for Claude (agent and MCP)

Each action of the list is also an agent tool, and so an MCP tool (see
[mcp-server.md](mcp-server.md)), in
[`electron/ai-edition/caption-tools.ts`](../../electron/ai-edition/caption-tools.ts):
`cutCaptionLine`, `joinCaptionLines` (a range from `fromWordId` to `toWordId`:
by default kept on a line of its own, as "Keep on one line" does; with
`alone: false` only joined, the gap after each word but the last, as "Join with the
next line" does for one gap, with no cut at either end; one word has no gap, so
nothing changes), `hideCaptionWords`, `fixCaptionWords`, `matchCaptionScript`
and `setCaptionScript`. Each applies exactly its operation from `wordEdits.ts`
and saves once; an unknown asset or word id, or an inserted (generated) one, is
refused by name and nothing changes; one that changes nothing says
`changed: false`. `getCaptions` gains `lines` (what plays: `startSec` and
`endSec` in ruler seconds, `assetId`, `readOnly`, `words` with `wordId`, `text`,
`hidden` and `doubt`, and `hiddenWords`), `script` and the four line settings;
`fromSec` and `toSec` window it, at most 300 lines come back, then
`linesTruncated` and `nextFromSec`. Its `doubt` is confidence and script near
misses only. `setCaptionSettings` takes `maxCharsPerLine`, `keepPunctuation` and
`breakAtPunctuation`.

The new tools' arguments are bounded, and a value over a limit is refused by the
schema with a message naming the argument: ids at most 128 characters, `wordIds`
at most 500 entries, `fixCaptionWords.text` at most 2000 characters,
`setCaptionScript.text` at most 30000 (`keepPunctuation` at most 8, `look` at most
64 characters, `fontFamily` at most 80). The guidance the model reads is in
`electron/ai-edition/deep-agent/service.ts`.

**Looks for Claude** (same file, plus
[`electron/ai-edition/look-tools.ts`](../../electron/ai-edition/look-tools.ts)):

- `setCaptionSettings` takes `look`, an id from `getCaptions`' `choices.looks`
  (the five that ship, then the owner's own), **in place of the old `style`**. The look is
  chosen first (`withLook`: the whole subtitle, the line rules and the place, the transcript's
  own words, every line cut, join and hidden word kept), a `plate` then picks what is behind the
  text and recolours text that would vanish on it, and every other field Customizes the project's
  copy of the look, as the pane does (the look it came from and every other project are
  unchanged). A look keeps no minimum words per line, so `minWordsPerLine` is named under
  `ignored`. So is a stale `style` or `language` argument, with a one-line `ignoredNote` ("style
  was removed: choose a look with look."), and no refusal: the call is not strict, and it is
  registered with a loose copy of its schema (`setCaptionSettingsToolArgs`) so the key survives the
  agent's and the MCP server's own validation to the executor, which parses with the plain schema,
  so an unknown key never reaches a setting. A project with no look keeps its old stored settings,
  and every field but `look` still writes them.
- `fontFamily` goes through `lookFontName`, the pane's rule: a shipped family or, on a project with
  a look, the name of a font installed on the Mac; Lora, Oswald, Caveat and IBM Plex Mono are
  refused on a project with a look (the result says so); a font from the Mac needs a look first.
- `getCaptions` reports the project's `look` (`{ id, name, source }`, or `null`), `legacyStyle`
  (the old style's id while there is no look, `"custom"` when it matches none), and `choices`
  (`looks`, `fonts`: the 15 Greek-capable families on a looked project and all 19 otherwise, and
  `plates`). When the own looks could not be read (a failure of the disk, named by its code, never
  its path) `ownLooksNote` says so. Its `settings` leave out `safe`, `fontFallback`, `letterEm`
  and `motion` while they are `null` (an old project) and keep them for a look.
- `saveCaptionLook { name }` is "Save as my look". The executor changes no document: it answers a
  `saveLook` side effect, which `runDocumentTool` (`deep-agent/service.ts`) performs against the
  own-looks store and answers as a failure when the store cannot, so Claude is never told a look
  was saved when it was not. A name an own look already has (any case) replaces that look
  (`replaced: true`, its id reused); the name of a look that ships gets a number; a project with no
  look is refused ("Choose a look first"). The save is not part of the document: Cmd+Z and
  `restoreCheckpoint` do not take it back, and no tool deletes an own look (the pane does).
- The three translation tools (`getCaptionTranslationUnits`, `putCaptionTranslation`,
  `removeCaptionTranslation`) are gone, and so is the translate call the app made; the plugin's
  `openscreen-demo` skill no longer has a translation step.

**Emphasis for Claude** (part 3, same file; the operations are `captions/emphasis/ops.ts`):

- `setCaptionEmphasis { assetId, fromWordId, toWordId?, kind?, text? }` gives a word, or a range
  from `fromWordId` to `toWordId`, a kept emphasis. `kind` is an id from `getCaptions`'
  `emphasis.kinds` or `"auto"` (the default: the picker chooses, as the pane's row button does);
  a kind the look does not list, or whose words do not fit it, is refused by name with nothing
  changed. `text` (at most 120 characters) is the label a Box or Counter shows instead of the words.
- `removeCaptionEmphasis { assetId, entryId }` removes one entry. `suggestCaptionEmphasis {}` is the
  pane's "Suggest emphasis": it adds suggested entries by the rules below and never overwrites a
  kept one. `keepCaptionEmphasis { assetId?, entryIds? }` keeps the named suggestions, or every
  suggestion of the asset, or all of them. Each is one operation and one save, so one undo.
- `getCaptions` gains `emphasis` (`color` and `kinds`: the kinds the look allows; `null` with no
  look), `choices.emphasisPacks` (the three packs) and, on a line an emphasis touches, an
  `emphasis` list with `drawn`, which is `false` for a suggestion, an entry whose kind the look
  does not draw, and an entry another one covers. `suggestCaptionEmphasis` answers the count of
  suggestions per asset and the total.
- `setCaptionSettings` takes `emphasisKinds` (ids, in the order the look lists them; an empty list
  turns emphasis off for the look; an unknown id is named under `ignored`) and `emphasisColor`
  (a hex colour). Both Customize the project's copy of the look, as the pane's Emphasis kinds and
  Emphasis color do (`withLookEmphasis`), after the look is chosen and before the explicit fields;
  on a project with no look they are refused with "Choose a look first".

**Graphics for Claude** (part 4, same file; the operations are `captions/graphics/ops.ts` and
`captions/captionsUp.ts`):

- `setCaptionGraphic { assetId, fromWordId, toWordId?, kind, text?, name?, role?, tag? }` gives a word,
  or a range, a graphic: `kind` is `pill`, `steps`, `title`, `lower-third` or `follow`
  (`getCaptions`' `choices.graphics` lists them with their word counts and `rowsMax`). The fields not
  given default to the spoken words; for `steps`, `text` is the row's own text. A blank value of the
  field a kind cannot be without (`text` for a Pill, Title or Steps row, `name` for a Lower third or
  Follow) is refused by name, so no graphic that draws nothing can be stored. A word count outside the
  kind's range, a 5th row, a project with no look and a generated asset are refused by name with
  nothing changed; a call that changes nothing says so.
- `removeCaptionGraphic { assetId, entryId, rowWordId? }` removes an entry, or with `rowWordId` one
  row of a Steps list. `listCaptionGraphics {}` reads only (`readOnlyHint`): every stored entry in
  source seconds and time order per asset, with its fields (an image as `hasImage`), its rows, its
  span and `drawn`, and a note when there is no look.
- `setCaptionsUp { assetId, fromWordId, toWordId?, up? }` sets (`up` defaults to true) or clears
  "captions up here" on the words, which moves whole lines by their first word.
- `applyLookToGraphics {}` is the Look block's button: titles, PiPs, arrows are restyled in one
  save; keycaps are **counted** (`keycapsLeft`) and never redrawn, because the redraw needs the
  editor's canvas (the result says so). It is refused without a look.
- `getCaptions` gains, on a line a graphic touches, a `graphics` list with `drawn` (and `up` on a line
  that is up) and `choices.graphics`. An unknown key on these tools is dropped by the schema, not
  reported under `ignored` (as for emphasis). `transcribe` reports `graphicsLost` when a new
  transcription could not keep some.

### Translation (old projects, read-only)

A project made before the looks may carry a translation: a non-destructive
side table keyed by **transcript segment id**
([`src/lib/ai-edition/captions/translations.ts:19-30`](../../src/lib/ai-edition/captions/translations.ts:19)),
not by caption line: a line is a derived, settings-dependent grouping that
moves every time `minWordsPerLine` or `maxWordsPerLine` changes, whereas a
segment id is stable across renders.

Keying by segment id also drives the grouping rule. A Whisper transcript
stores **one segment per word** (see
`transcriptFromSegments` in
[`src/lib/ai-edition/transcription/fromStt.ts`](../../src/lib/ai-edition/transcription/fromStt.ts)),
so translating word by word — i.e. per segment — would produce nonsense in
any language whose word order or agreement differs from the source, and
would put exactly one word on screen at a time. `captionTranslationUnits`
walks `transcript.segments` in time order and starts a new unit after:

- a gap of `>= 0.6 s` between segments
  (`UNIT_BREAK_GAP_SEC`,
  [`src/lib/ai-edition/captions/translations.ts:102`](../../src/lib/ai-edition/captions/translations.ts:102)),
- sentence-final punctuation (Latin + CJK), or
- `>= 40` words in the current unit
  (`UNIT_MAX_WORDS`,
  [`src/lib/ai-edition/captions/translations.ts:104`](../../src/lib/ai-edition/captions/translations.ts:104)).

Unit ids are `u:<firstSegmentId>` so they can never collide with a bare
segment id; a predecessor revision that keyed per segment would otherwise
let one of those word-sized translations be read back as a whole phrase's
text.

The app no longer makes a translation: the one-shot translation call it used
to make (a text-only call against the chat model, outside the agent loop), the
writers that stored its answer and the three tools that did the same for a
caller are gone, and so are the Translate and Display controls of the Captions
pane. What stays is the reading. A project made before the looks keeps its
layer in the file, `getCaptionTranslations` and `captionTranslationUnits` read
it, and a project that still shows one keeps drawing it until a look is chosen
(choosing a look sets `language` to `null`; the layer stays in the file,
unread).

### Settings

Caption appearance lives in `document.legacyEditor.captions`, the stored blob,
accessed through `getStoredCaptionSettings` / `patchCaptionSettings`; what a
renderer or a pane reads is `getCaptionSettings`, the blob with the project's
look laid over it
([`src/lib/ai-edition/captions/settings.ts`](../../src/lib/ai-edition/captions/settings.ts);
the seam is in [Looks](#the-seam-stored-settings-resolved-settings-patches)).

The table is the stored blob and its defaults. **On a project with a look, the look
owns the look-owned keys**: the 22 subtitle keys (the face, colours, plate, outline,
lit word, `fx`), the four line settings (`maxWordsPerLine`, `maxCharsPerLine`,
`keepPunctuation`, `breakAtPunctuation`) and the place (`anchorV`, `insetY`,
`anchorH`, `insetX`, for the current shape of frame). A write to one of them goes
into the look's copy and never into the blob; the blob keeps `enabled`,
`captionLane`, `avoidFace` and `emoji`, and the rest (the minimum, `language`,
`lineRules`, the old emphasis, `dropPunctuation`, `pop`) is not kept at all, because a
look never reads it. The full routing is the table in Looks.

| Field | Default | Notes |
|---|---|---|
| `enabled` | `false` | Master show/hide for preview and export. |
| `language` | `null` | `null` = the transcript's own language; any other value selects an old translation layer (read-only: choosing a look sets it back to `null`). |
| `fontSize` | `48` | Pixels at a 1080-high frame; `annotationFontSizeFraction` turns that into a fraction of the box being drawn into (`src/lib/ai-edition/annotationScale.ts`), resolution-free. |
| `fontFamily`, `fontWeight`, `color` | `Inter`, `bold`, `#ffffff` | Drawn from the same font families `src/index.css` already loads — anything else would render in the preview but fall back to a default in the export canvas. A look may name a font from the Mac instead, with a shipped fallback ([Fonts](#fonts)). |
| `backgroundEnabled`, `backgroundColor`, `backgroundOpacity` | `true`, `#000000`, `0.55` | When off, the text draws straight over the video with no plate. |
| `anchorV` | `bottom` | `bottom` / `top` — which frame edge the drawn block is pinned to. It grows AWAY from that edge, so the edge never moves. |
| `insetY` | `5` (12.5 on a vertical export) | Distance from the edge named by `anchorV` to the near edge of what is DRAWN, in % of frame height. Always ≥ 0. |
| `anchorH` | `center` | `left` / `center` / `right` — which edge of the block is pinned horizontally, and the ragged edge when the text wraps. |
| `insetX` | the column's own margin | Distance from the edge named by `anchorH`. Ignored when `anchorH` is `center`, which has no edge to measure from. |
| `minWordsPerLine` / `maxWordsPerLine` | `2` / `7` | Word bounds, `[1, 12]` after clamp. On the legacy rules `groupTimedCaptionWordsIntoLines` packs inside the range; on the plugin rules only the maximum is read (the engine's word limit) and the pane hides the minimum, so `setCaptionSettings` accepts a minimum above the maximum there and refuses it on the legacy rules. With the letters per line, the only controls over how much text is on screen — there is no width slider. |
| `lineRules` | `plugin` with no stored settings, `legacy` with stored settings that lack it | Which rules cut the lines: [Line rules](#line-rules-legacy-or-plugin). A look always reads `plugin`. |
| `maxCharsPerLine` | `22` | Letters a line holds, `[8, 60]`. Plugin rules only. |
| `keepPunctuation` | `?!;` | The closing marks that stay on screen; `""` keeps none; `...` counts as `…`. Plugin rules only. |
| `breakAtPunctuation` | `true` | A word ending in `. , ; : ! ? …` closes its line. Plugin rules only. |
| `safe`, `fontFallback`, `letterEm`, `motion`, `accent` | `null` | **Resolved only**: filled by `getCaptionSettings` from the project's look (the column and the face floor, the shipped face drawn when a font is missing, how wide the font measures, how a line arrives and leaves, and the emphasis colour with the face and size a Key word in line is drawn in: [Looks](#looks), [Emphasis](#emphasis)). `null` for a project with no look. Never stored, never read from the blob, and `patchCaptionSettings` never writes them. |

#### Coordinate space

The percentages above are of the **output frame**, not of the screen rect the
footage occupies. That distinction is the whole of
[#396](https://github.com/getopenscreen/openscreen/issues/396): captions ride the
annotation plumbing, and an annotation is measured against `layout.screenRect`
because it is drawn on top of the video it points at. A subtitle is not — it
belongs to the frame the viewer sees, and it has to hold still when padding
shrinks the footage underneath it, and be free to sit in the padded area.

`captionCuesToTextRegions` therefore stamps every region it builds with
`space: "frame"`. `SceneAnnotation::anchor_rect`
([`crates/compositor/src/scene.rs`](../../crates/compositor/src/scene.rs)) turns
that into the reference box each backend multiplies by — `[0, 0, 1, 1]`, the
render target itself, for frame space, and the screen rect for everything else.
The field is absent on real annotations, so their payload and their behaviour are
untouched. It is deliberately an `Option<String>` and not an enum: serde rejects
an unknown unit variant, so a future value would cost an older binary the entire
scene rather than one misplaced caption.

The **font denominator follows the same box.** Flipping the rect without the
denominator would hold a caption still while its glyphs kept shrinking with the
padding slider, which is why both come off one `anchor` local in each backend.

#### Anchoring

**A caption is placed by pinning one edge of the drawn block, never by centring it
in a box.** `captionBoxRect`
([`src/lib/ai-edition/captions/settings.ts`](../../src/lib/ai-edition/captions/settings.ts))
returns the box plus a `verticalAlign`, and the compositor puts the block flush
against that edge of it. The invariant, which the tests assert as a property:

> Bottom anchor: the drawn block's bottom edge is at `100 − insetY` % of frame
> height. Top anchor: its top edge is at `insetY` %. For every font size, every
> background state, every word count, every wrap outcome, every output resolution.

No estimate of the block's height participates in placing it. The box's height is
**headroom** — how many lines can be drawn before the renderer clips — so being
wrong about it costs a clipped fourth line, not a moved subtitle.

That distinction is the whole of the redesign. The model this replaced put the
caption in a fixed 22 % box and let all three rasterizers centre the ink inside it.
A centred block moves BOTH its edges as it grows, so:

- wrapping to another line shifted the caption vertically, and so did anything that
  changed wrapping — which is how the *width* slider ended up moving the caption on
  the *vertical* axis;
- the box had to be allowed to hang off the frame by its own empty margin for the
  glyphs to reach the edge at all, and that margin was derived from `fontSize`;
- the offset therefore had to be signed and clamped against a reachable range that
  moved with four other fields, which is why the inspector could show `-7.3 %` —
  a number that corresponds to nothing in any subtitle format.

All of that is deleted. An inset is a distance from a named edge, so it means the
same thing whatever else changes, and `patchCaptionSettings` has no re-clamping
pass any more.

Bottom-anchored growth is not an invention here: it is the default in every
subtitle format. `tts:displayAlign="after"` (TTML/IMSC, which the BBC requires on
every region), `\an2` with `MarginV` measured from the bottom (ASS), `line:auto`
resolving to −1 and pushing the box upward (WebVTT), roll-up scrolling (CEA-708).
Deliberately absent: a "middle" anchor. XSL 1.1 defines `display-align: center` as
keeping both edge distances equal — which is precisely the pathology above — and a
bottom anchor with a large `insetY` reaches the same place while still growing
upward.

#### The column, and why there is no width control

`captionSafeColumn` derives the wrap width from the output aspect — 68 % of a 16:9
frame, 90 % of a squarer or vertical one (the BBC line-length table; 68 % at 48 px
on 1080p is ≈45 characters, inside the Netflix 42 / BBC 37 band). It is never
stored and never exposed.

It used to be a `width` slider, and that control could not be understood: the
background plate hugs the TEXT, not the box, so moving it changed nothing visible
until the text happened to be long enough to wrap. What it actually controlled is
how much text is on screen — a question `minWordsPerLine` / `maxWordsPerLine`
already answers in words rather than in percent.

The horizontal axis has one control, `anchorH`, which reaches the rasterizers as
the existing `textAlign`. That is not a coincidence: their plate maths already
snaps the plate onto the box's left or right edge (`text_linux.rs`'s `plate_x`,
and its two mirrors), so the alignment *is* the pivot. The model before this had
two controls fighting over that one outcome — `offsetX` moved an invisible band and
`textAlign` moved the text inside it — and neither could be read without seeing the
band.

A project with a look names its own column instead (`settings.safe.columnPct`,
centred, one per shape of frame: [Looks](#positions-per-shape-the-safe-frame-and-the-face-floor)),
and `captionBoxRect` reads it in place of `captionSafeColumn`. Still no width control.

The Captions pane itself
([`src/components/ai-edition/CaptionsPane.tsx`](../../src/components/ai-edition/CaptionsPane.tsx))
is the only place that runs `transcribe` from the editor shell, and
proposes removing any "legacy caption annotations" already present on the
document — see the next subsection.

### Render paths

There is **one** render path. The cue list becomes synthetic text regions
that ride the annotation plumbing into the native compositor, which draws
both the preview and the export — so preview and export cannot drift,
because they are the same renderer rather than two implementations kept in
sync.

> Until 2026-07-28 the preview had a second, DOM-based painter
> (`CaptionLayer.tsx`) that mirrored the exporter's box model. Once the
> native compositor took over the preview it became a duplicate: both
> painted the same cue, and because CSS `word-break` and DirectWrite break
> lines differently, the two copies wrapped at different points and the
> caption visibly doubled. The DOM layer was deleted; the native canvas is
> the sole pixel source (see [preview.md](preview.md)).

- **Preview and export** — `captionCuesToTextRegions`
  ([`src/lib/ai-edition/captions/cues.ts`](../../src/lib/ai-edition/captions/cues.ts))
  converts the virtual-ms cue list into synthetic `CaptionTextRegion`s via
  the `captionBoxRect` + `captionBackgroundCss` helpers. Those regions
  ride the existing annotation path through the scene description and onto
  the native compositor; neither surface has a caption path of its own.
  `CaptionTextRegion` is an `AnnotationRegion` plus the `space` marker and
  the caption-only fields (`verticalAlign`, `runs`, `stroke`, `shadow`,
  `fx`, and for a look `fontFallback`, `animationMs` and `animationOutMs`), kept
  separate rather than widening the shared type: an annotation
  must keep tracking the screen rect and keep rendering centred. Captions are
  never stored, so they never meet `annotationRegionSchema`.
  Note that `captionBackgroundCss` emits `rgba(...)` (it recombines the
  inspector's separate colour and opacity fields), so the native colour
  parser has to accept CSS colours and not just hex — that contract is
  pinned by a test on each side. `CAPTION_Z_INDEX_BASE = 100_000`
  (same file)
  gives the export even more clearance above real annotations, and the
  synthetic regions carry no `annotationSource` marker because they are
  not annotations — they are the caption layer rendered through the
  same plumbing. See [preview.md](preview.md) for the caption z-slot in
  the native scene and [export-pipeline.md](export-pipeline.md) for the
  `projectRegionsToSourceTime` half of the round-trip.

### Legacy caption annotations

Documents produced by an older "generate captions" flow, or by
`openscreen captions` before it wrote the transcript, carry caption text
as real `annotations[]` entries with `annotationSource === "auto-caption"`
(`legacyCaptionAnnotations` in
[`src/components/ai-edition/CaptionsPane.tsx`](../../src/components/ai-edition/CaptionsPane.tsx)).
They would now render *on top of* the derived layer, so the Captions pane
explicitly offers a "remove legacy caption annotations" action that
filters them off the document — gated on the user's confirmation, since
it deletes data
(`clearLegacyCaptionAnnotations` in the same file).

### Transcription outside the editor

Two callers run the pipeline with no editor open, and both land the result
as the editor's queue does (`applyTranscriptionResult`: word corrections and
caption edits carried over by time, then the script match):

- **`openscreen captions`** (`src/cli/captionProject.ts`) transcribes the
  primary asset in its runner window through `transcribeAsset` (or keeps the
  transcript the project has), clears the legacy caption annotations and turns
  the captions on with `--min-words` / `--max-words` as `minWordsPerLine` /
  `maxWordsPerLine`. The project is written back in the editor's own format.
- **The MCP `transcribe` tool** calls `SttManager.transcribe` in the main
  process and builds the transcript with the same converter the renderer uses
  (`transcription/fromStt.ts`). On the project an editor holds, it asks that
  editor's queue instead, so a run already under way is waited for. When it lands
  the run itself and replaces a transcript, it reports `correctionsLost` and
  `captionEditsLost` for the work that found no word to land on. See
  [mcp-server.md](mcp-server.md#transcription).

## Known gaps

- **Language selector.** The "Regenerate as" picker offers `"auto"` plus
  every language the `small` multilingual model resolves. There is one
  copy of it — `MediaStage.tsx`'s Media stage panel
  ([`src/components/ai-edition/v4/MediaStage.tsx`](../../src/components/ai-edition/v4/MediaStage.tsx)),
  the one `NewEditorShell` mounts. A second, unreachable copy lived in the
  v3 left panel's transcript modal until it was deleted along with the rest
  of that orphaned surface (see
  [decisions.md](decisions.md)) — it had already absorbed two language
  fixes that never reached a user. `TRANSCRIPT_LANGUAGE_CODES` in
  [`src/lib/ai-edition/schema/index.ts`](../../src/lib/ai-edition/schema/index.ts)
  mirrors whisper.cpp's own `g_lang` table verbatim — a code outside that
  list fails to resolve a language id in `wparams.language`
  (`electron/native/whisper-stt/src/main.cpp`) — and `languageLabel` /
  `sortedLanguageOptions` in
  [`src/lib/ai-edition/transcription/languageLabels.ts`](../../src/lib/ai-edition/transcription/languageLabels.ts)
  are the single place the picker builds its options and labels from, so a
  future second entry point cannot drift from it the way a hand-duplicated
  list would. Option labels come from `Intl.DisplayNames` in the active UI
  locale, falling back to whisper.cpp's own English name for a code that
  locale's ICU data can't resolve. Forcing a language skips detection on the
  first window and slightly improves WER.

  Note that `"auto"` is a *request* value only. The helper used to echo the
  request straight back into `detected_language`, so with no selector the field
  was permanently the literal string `"auto"`: the media stage's "detected
  language" line (`detectedLanguageForTranscript` in
  [`src/components/ai-edition/v4/MediaStage.tsx`](../../src/components/ai-edition/v4/MediaStage.tsx))
  displayed it verbatim, and `transcribe.ts` wrote it onto
  `AxcutTranscript.language`. It now reports `whisper_full_lang_id()` — the
  detected language under `"auto"`, the forced one otherwise.
- **Caption line list, known limits.**
  - The engine has no repeat rule: a phrase Whisper repeats across a chunk
    boundary, which the legacy grouping merged, shows as two lines (pinned on
    purpose in `cues.lineRules.test.ts`; decide after real Greek footage).
  - A line holds up to 1 s past its last word, so after a cut it can cover the
    head of the next clip with a second cue, for a few tenths of a second.
  - The script match's hides are anonymous (no marker): "Match the script" or a
    new transcription undoes an unhide, and a carry-over can put the hide on
    another word. The interior words of a matched sentence are overwritten however
    far off (only the ends are anchored), more than 60 improvised words stop the
    match for the rest of the take, and the cost is linear in the script only
    because a long sentence is chunked: about 0.5 ms a word when it is said, up
    to 1.5 ms a word when none of it is (a 400-word sentence read whole took about
    3 s, and 800 words 15 s).
  - An asset whose words are all hidden has no rows, so its words come back by
    undo or through the agent tools.
  - The spell helper is macOS only, its build script writes `darwin-arm64` only,
    and it has not been run from a packaged, notarized build.
- **Looks (captions part 2), known gaps and behaviours.**
  - **An older build drops the look.** A project that uses a caption look loses the look, its line
    cuts and hidden words, and its emphasis and graphics if an older version opens and saves it
    (decision 13 of the captions design spec: `project.look` is additive, with no
    `schemaVersion` bump, and an older build's project schema strips the key). The release notes
    say so
    (`packaging/publish-release.sh`). The same goes for `looks.json` (an older build's save drops
    what a newer build wrote).
  - **Windows and Linux.** They draw a font that does not ship as the fallback and never use an
    installed font (`drawn_family`; only for text that carries a fallback, which the five looks and every look the app writes do),
    and they draw **no timed entrance**: every cue of an eased look gets the old fade, 700 ms in
    and 300 ms out. The two `drawn_family` call sites were never compiled locally; a Windows and a
    Linux CI build is the only proof.
  - **No unified measurer.** Lines break on a letter-count estimate (`emPerLetter` in `cues.ts`), so
    a font the app does not ship is measured at 0.7 em and breaks early. Part 3's fit rule needs the
    real one.
  - **A Latin-only Mac font is accepted silently.** The "Font on this Mac" field cannot tell a font
    with no Greek from one with it, so Greek would draw through the platform's per-glyph
    substitution. A glyph probe in the compositor, feeding the installed-font question, is a
    follow-up; look at the first real video.
  - **`openscreen captions --min-words` is ignored on a project with a look** (a look keeps no
    minimum); `--max-words` sets the look's copy.
  - **A pill look cannot be authored in the app yet.** No control or tool sets `activeWordPill`,
    `pillSlides`, `activeWordGlow`, `activeWordPop` or `activeWordHold`, and none of the five has a
    pill to start from (the spec's Cosmodata example: the spoken word on a blue pill). An own look is
    a copy of one of the five with colour, font, size and position changed; a pill needs part 3 or
    later, or a hand edit of `looks.json`.
  - **Until part 3, a looked project draws the subtitle only.** The old big-word and key-word
    emphasis is off (`emphasis: "none"`), so the key words glow no longer lights up. "Let Claude read
    the captions" still gives emoji and corrections and stores the key words part 3 will read.
  - **The "My templates" of the old pane** (the browser's local storage) are not converted, have no
    UI and are never deleted: they are reachable only by hand.
  - **Frame limits.** A top-anchored portrait caption can still end below y 1440 (its box is capped
    only by `100 - insetY`; part 4's "Captions up here" owns it). A left or right anchored plate's
    pill reaches past its box by `(padXEm - 0.2) x fontSize x 1.78` px (about 19 px for Plain at
    30), which the box guarantee does not count. On a looked portrait caption the emoji is not drawn
    when its box would end below y 1440. The Position controls read the stored look and the
    renderer draws the resolved one, so Plain at Position 25 is drawn at 26.06.
  - **The face guard ignores camera zooms.** `captionFaceGuard` (`faceSafe.ts`) reads `zoomRanges`
    only; the editor's own zoom on a talking head is a `cameraZoomRanges` entry, so on a
    camera-zoomed head the guard never moves the caption. With a mild camera zoom (about 1.25x) a
    caption at its default place can sit on the mouth. A fix that took the camera zoom into account
    (commit `2151664f`, reverted) was tried and measured with real exports: the guard's face model
    was right (eye line 50% of the frame, chin at 80.7/86.9/95.1% at 1.5/1.8/2.2x) but its decision
    was wrong: it put the caption on the mouth at 1.5x and pushed and shrank it to 0.72x at 1.8x and
    2.2x where it was already clear. A correct fix must decide by overlap of the caption's block
    with the lip band, move only when they overlap, and keep scale 1 when there is no room under the
    mouth (details: the verification notes, `captions-face-guard-verify.md` in the side-session
    notes).
  - **The font answer is read once.** A font installed while the app runs reads missing until the
    app restarts (`useInstalledFonts` never asks again within a session).
  - **Motion, to check by eye.** With 30 fps and a 200 ms exit, the last frame drawn before a
    caption ends sits at about 42 % opacity and the entrance has a blank first frame. After a clip
    seam inside a line, a look that follows the words shows only the second cue's words for the
    rest of the line (`deriveCaptionCues` gives each cue its own words; it was so before looks).
- **Emphasis (captions part 3), known gaps and behaviours.**
  - **No per-entry size, spacing or position.** A kind has one designed size and one place (the
    subtitle's bottom edge); the guard and the floor move the whole stack.
  - **The subtitle's `emPerLetter` is still an estimate.** The new measurer
    (`emphasis/metrics.ts`) serves emphasis only; subtitle lines still break on the letter-count
    estimate, so a font the app does not ship still measures at 0.7 em there.
  - **A one-word line shows its emphasis only as long as the line** (at least 1 s when silence
    follows), so a short word flashes by.
  - **The plugin's neighbours across lines are not taken.** The words before and after a lockup come
    from its own caption line only, never from the line before or after.
  - **Words past the 3-word `after` cap vanish from view.** The block lasts to the end of its line,
    so the words after the cap have no time left to show as a line of their own.
  - **A glued entry longer than the line limits** (3 words or 22 letters, e.g. a 6-word Box) gives
    one over-long line.
  - **The fit threshold and the width differ from the plugin's:** 0.8 against its 0.55 acceptance,
    and 780 px of 1080 against its 865. Fewer big looks result.
  - **Baskerville's widths come from a generator run on a Mac**; the drift test cannot read the
    system font, so a different Baskerville would not turn it red.
  - **Wide rarely fits Greek words longer than 6 letters** at 0.8 of its size. One measure,
    `kindFit` through `sizeForRoom`, serves the menu's greying (under 0.8), the picker and the
    drawing, so a kind is drawn at exactly the share of its design size it was judged at. The
    compositor insets every text box by 0.2 em a side, so the measure sizes a line to
    `limit - 0.4 em` with a 2 % slack. The picker falls back to another kind; a tool that asks for
    Wide gets it drawn smaller (under the subtitle's size if it must), always on one line.
  - **LT Remark draws a final sigma as a sigma.** The font lists ς (U+03C2) among its GPOS mark
    glyphs, so CoreText and HarfBuzz both move it 837 units left onto the letter before
    ("νέους" read "νέω" in the Serif fallback when Baskerville is missing). `text_macos.rs` writes
    the ς as σ for LT Remark runs only: readable, but the wrong form at the end of a word. The
    browser preview was not checked.
  - **A Counter shows `1000`, not `1.000`:** a word written with no separator gets none
    (a word written `1.250` keeps it throughout).
  - **The face guard still ignores camera zooms** (see Looks): a lockup on a camera-zoomed head
    can sit on the mouth.
  - **Lockups follow the caption's vertical anchor, not its horizontal one.** A bottom caption puts
    the block's bottom edge `insetY` up from the bottom (the face guard moves it, as for the
    subtitle); a top caption puts the block's top edge `insetY` down from the top, clamped above the
    safe frame's floor, and the guard is not asked. The position grid has only top and bottom.
    A lockup is always centred in its column: `anchorH` and `insetX` are ignored by design.
  - **`readEmphasis` keeps at most 500 entries** and reads only the fields this build knows;
    overlapping entries are dropped. The first edit rewrites the list from that validated view, so
    what a newer build stored beyond it is lost for good then.
  - **The Filmareto menu lists only Wide, Box and Counter** (the spec's three); Capitals, Serif word
    and Invert are reached through Customize (Strong or All).
  - **A final sigma in the LT Remark fallback is drawn as σ** (see above): known and accepted; it
    shows only on a Mac without Baskerville, and also applies to any other text drawn in LT Remark.
  - **The lockup keeps 6 px above the guard's floor** (`BOTTOM_MARGIN_UNITS`) so a plate edge, a
    stroke and a shadow's blur stay inside y 1440; not re-measured on a render.
  - **Windows and Linux:** Invert is a plain white word, Key word in line has no font of its own,
    and none of the part 3 Rust or TypeScript for them was compiled or run.
  - **Instructions as markers for Claude** («βάλε wide εδώ» typed in the script) is a possible
    later idea; today Claude acts through the four tools.
- **Tutorial graphics (captions part 4), known gaps and behaviours.**
  - **No sizes per graphic.** A kind has one designed size and one place; the fit and the floor move
    the plate. The Steps list holds 4 rows and spans at most 45 s.
  - **The 16:9 positions are unchecked.** They are Decision 14's numbers, not the spec's, and no
    landscape export has been looked at. The width conversion is now aspect-aware: `layOutGraphic`,
    `layOutPiece`, `graphicRegions` (box and image sizes) and `graphicBoxes` all convert units to a
    percent of the width at `aspect x 10.8` (the 438.75-unit limit stays a 9:16 design number; the
    landscape place's width is `limitUnits`, already in units). The 9:16 numbers are unchanged. The
    collision tolerance in `findCollisions` is still 2 px of a 1080-wide frame in width.
  - **The line pitch of mixed sizes is an estimate.** A Lower third or Follow card (a name over a
    smaller role or tag) is spaced by 1.3 x the mean size, and the compositor takes one line height
    multiple for the block: the plate and the pixels can differ by a fraction of a line. Look at a real
    render. After the plate-position correction (see "Where the compositor draws the plate") the
    plate and the model agree to about 1.5 px on a Rust probe; no new export was looked at.
  - **A face-guarded subtitle can pass through the Pill band** and is not flagged: the subtitle is not
    in the collision set.
  - **The collision set leaves out the PiP, the arrow and the blur.** A Pill over a PiP is not
    warned. The warn outline shows only in the paused preview, never in an export.
  - **Legacy and translation lines do not step aside.** A project with a look reads the plugin line
    engine, and the step-aside works on those lines; a line of the old engine or an old translation
    (`settings.language`) that a graphic overlays is not removed from under a Title, Follow or Lower
    third, and its lines ignore `up` (graphics ignore it too, so they place themselves under the
    normal subtitle).
  - **Graphics ignore the face guard.** Their placement and their collision boxes do not know it, so
    a subtitle lowered under a face can overlap a Steps list or a Pill unflagged.
  - **`up` is the first shown word's flag.** A re-wrap after editing can leave a graphic up and its
    line down (or the reverse).
  - **Keycap placement is not re-evaluated when a pill is added later:** only the warn outline shows
    the overlap.
  - **The 1:1, 4:5 and 4:3 formats use the 9:16 percentages** (the places and the floor), as the looks do.
  - **Two pills can show at once** across a voice-over asset and a video asset: the next-of-kind
    clamp that ends a block where the next one starts is per asset.
  - **The total size of the images across entries is not capped:** each is at most 200 000 characters
    and a transcript holds at most 200 entries.
  - **`findCollisions` tolerates 2 px of a 1080-wide frame** in both directions.
  - **The first-shown-word rule of "Captions up here".** A line is up when its first shown word is
    flagged. The pane flags whole rows, but a range chosen in a tool or carried by time that starts
    mid-line moves the next line. Clearing "up" does not clear the flag on hidden words. It has no
    timeline lane.
  - **Entrance and exit only on the first and last piece.** A graphic cut by a seam or a gap in the
    voice-over lane vanishes abruptly at the gap.
  - **Windows and Linux** draw graphics without the plate's outline and without the wide-plate margin
    (`SceneLinePlate.stroke` is ignored there); none of the Rust or the text path was compiled or run
    on them.
  - **The Inter table is Bold-only** (the shipped file): an Inter Regular line measures 4 to 6 % wide.
    The arrow glyph is missing in Baskerville and LT Remark and measures 1 em.
  - **A Title image is a data URL** (at most 512 px and 200 000 characters), and the image region
    fades for the scene's fixed 260 ms, not the look's.
  - **Keycaps made before part 4 are never redrawn** by "Apply look to graphics" (no token); the
    toast counts them as left. When nothing changed the button says "Nothing to change".
  - **Right-click on a word with a graphic and an emphasis** opens the graphic's menu only; the
    emphasis is reached from the row's star or a range.
  - **The word marks keep one graphic per word** (the first): the counts and the "Remove" of a word
    shared by two graphics reach the first one only.
  - **In the Resolve export the subtitle is the plugin's**, so nothing steps aside for a Title,
    Lower third or Follow on V4 (Ruling 20), and **blur is not in the overlay** (it warns).
  - **The website and the blog** still describe Translate and the 63 caption styles; they are
    outside this repository's docs and unchanged.
- **CUDA not built by default.** Vulkan already accelerates NVIDIA on Windows and
  Linux. CMake still accepts `OSC_ENABLE_CUDA=ON`, so a CUDA-enabled
  helper can be built by passing that through to `cmake` — it installs
  under the ordinary `whisper-stt-server` name and reports
  `whispercpp-cuda` at runtime like any other backend. What was removed
  is the build script's `--cuda` flag, which built a SIDE-BY-SIDE
  `whisper-stt-server-cuda` binary: `candidateBinaryPaths()` only ever
  looks for the plain name, so that build could not be selected at
  runtime no matter what the host had. Nothing in the script or the CI
  matrix turns CUDA on today.
- **No CoreML/ANE encoder.** Metal already covers Apple GPU; CoreML is
  a future perf refinement.
- **HTTP integration test not on CI.** `npm run test:whisper-stt` does the
  `POST /inference` round-trip and asserts the contract, but nothing runs it on
  the macOS-ARM/Metal, Ubuntu-x64/Vulkan, Windows-x64/Vulkan matrix. The native
  build matrix (`build-whisper-stt.yml`) is the right place to land it — each
  job already has the freshly built helper on disk, so it only needs a clip and
  the model. Off macOS the harness needs `--wav`, so a committed fixture (or a
  runner-side TTS) is the missing piece. Until then the three GPU paths are
  verified only by whoever runs it locally: **macOS arm64/Metal was verified
  this way on 2026-07-30 (WER 0.0000 on an English and a French clip, rtf
  0.18–0.25 on an M1); Vulkan on Windows and Linux has not been re-checked
  since the backend-detection fix.**
- **One C++ unit test.** The alignment-heads selection
  (`src/dtw_preset.h`) has `tests/dtw_preset_test.cpp`, built with
  `-DOSC_BUILD_TESTS=ON` (`cmake --build <dir> --target dtw-preset-test`, then
  `ctest`); `build-whisper-stt.yml` does not run it. The WAV reader and the
  DTW-inactive guardrail in `electron/native/whisper-stt/src/main.cpp` are
  exercised only at runtime.
- **Word timing without an aligner.** Phrase edges sit on the VAD (step 6),
  and on a GPU English and French words are re-timed on a CTC aligner (step 5).
  Every other language, and every language on the CPU, keeps whisper-small's
  character-level DTW: about 16 ms median and 60 ms P90 on synthetic speech, so
  about two single-word deletes in five are clean. A multilingual CTC model
  (`facebook/omniASR-CTC-300M`) would cover the other languages, at a cost per
  language family nobody has measured yet (issue #948).
- **The aligner is GPU-only.** On the CPU fallback (16 threads, Ryzen 7 5800X)
  it would add 29% in English and 58% in French: the French model is a 24-layer
  wav2vec2 large, about half of whisper-small's cost on its own.
