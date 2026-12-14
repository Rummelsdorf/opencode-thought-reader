# OpenCode Thought Reader

An [OpenCode](https://opencode.ai) V2 plugin that reads the model's reasoning and final answers aloud using a local [Piper](https://github.com/rhasspy/piper) voice.

The plugin listens to `session.reasoning.*` and `session.text.*`, waits for whole sentences, removes Markdown and code, synthesises each sentence with Piper and plays the WAV file through the Linux sound system. Everything runs locally — no text leaves the machine.

## Features

- **Reasoning and answers** — speaks both the thought stream and the model's final response.
- **Sentence-accurate speech** — streams are cut at real sentence boundaries, never mid-sentence.
- **Clean input** — fenced code blocks are dropped; headings, lists, links, tables, HTML, URLs and emphasis markers are stripped.
- **Normal answer speed** — answers always play at the voice's natural speed (`length_scale` 1.0).
- **Adaptive thought speed** — thoughts start much faster (0.5) and accelerate as the buffer grows, so playback catches up with a fast reasoning model.
- **On-screen controls** — mute, volume down and volume up directly above the composer, plus keyboard shortcuts.
- **Pipelined playback** — the next sentence is synthesised while the current one is playing.
- **Each sentence sounded once** — OpenCode sets the plugin up once per location, so several instances can receive the same event stream. Events belonging to another location are ignored, and a sentence already claimed by one instance in the same process is never synthesised or played again by another — no overlapping duplicate speech.
- **English by default** — automatically prefers `en_US-lessac-medium`, then `en_US-amy-medium`, then other English voices.
- **Automatic audio detection** — uses `pw-play`, `paplay`, `aplay` or `ffplay`, whichever is installed.
- **Never blocks OpenCode** — all work runs asynchronously; failures are logged and skipped.

## Requirements

| Component | Notes |
| --- | --- |
| OpenCode | v2.2.5 or newer (the V2 plugin API with `Plugin.define`) |
| Node.js | 20+ (OpenCode bundles a modern runtime) |
| Piper | `piper` on `PATH`, or set `piperBin` |
| Voice model | a `.onnx` file plus its `.onnx.json` config |
| Audio player | one of `pw-play`, `paplay`, `aplay`, `ffplay` |

If you do not have an English voice yet, download one from the
[Piper voices repository](https://huggingface.co/rhasspy/piper-voices). For
`en_US-lessac-medium` you need both files:

```text
en/en_US/lessac/medium/en_US-lessac-medium.onnx
en/en_US/lessac/medium/en_US-lessac-medium.onnx.json
```

Put them in the same directory. The plugin searches these locations:

```text
~/models
~/projects/voice-assistant/voices
~/projects/read_aloud_test/voices
~/.local/share/piper
~/.config/piper
/usr/share/piper
/usr/local/share/piper
$PIPER_MODEL_DIR
```

Within those locations it prefers, in order: `en_US-lessac-medium`,
`en_US-lessac`, `en_US-amy-medium`, `en_US-amy`, any `en_US` voice, then
`de_DE-thorsten-medium` as a fallback.

## Installation

1. Clone or copy this repository somewhere permanent, for example
   `~/projects/OpenCode_ThoughtReader`.
2. Reference the directory from your OpenCode config. Use the global config
   (`~/.config/opencode/opencode.json`) to enable it everywhere, or a project
   `opencode.json` to enable it per project.

Minimal setup (automatic model and player discovery):

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["/absolute/path/to/OpenCode_ThoughtReader"]
}
```

With explicit options:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "/absolute/path/to/OpenCode_ThoughtReader",
      "options": {
        "model": "/absolute/path/to/en_US-lessac-medium.onnx",
        "player": "pw-play",
        "readAnswers": true,
        "answerLengthScale": 1,
        "baseLengthScale": 0.5,
        "fastLengthScale": 0.35
      }
    }
  ]
}
```

A copy of the second form is available in [`examples/opencode.json`](examples/opencode.json).
Restart OpenCode after changing the config.

## Configuration

Plugin `options` win over environment variables, which win over the defaults.
Numeric options are clamped to their allowed range, and invalid values produce
a warning instead of crashing the plugin.

| Option | Type | Default | Env var | Description |
| --- | --- | --- | --- | --- |
| `enabled` | boolean | `true` | `OPENCODE_THOUGHT_READER_ENABLED` | Master switch. |
| `piperBin` | string | `piper` | `OPENCODE_THOUGHT_READER_PIPER_BIN` | Piper executable name or path. |
| `model` | string | auto | `OPENCODE_THOUGHT_READER_MODEL` | Path to the `.onnx` voice; a bare name is resolved in the voice directories. |
| `modelConfig` | string | auto | `OPENCODE_THOUGHT_READER_MODEL_CONFIG` | Path to the `.onnx.json`; Piper finds it automatically when it sits next to the model. |
| `player` | string | `auto` | `OPENCODE_THOUGHT_READER_PLAYER` | `auto`, `pw-play`, `paplay`, `aplay` or `ffplay`. |
| `volume` | number | `1` | `OPENCODE_THOUGHT_READER_VOLUME` | Piper `--volume`, 0–4. |
| `sentenceSilence` | number | `0` | `OPENCODE_THOUGHT_READER_SENTENCE_SILENCE` | Seconds of silence Piper inserts after each sentence, 0–5. |
| `readAnswers` | boolean | `true` | `OPENCODE_THOUGHT_READER_READ_ANSWERS` | Read the model's final answers (`session.text.*`) in addition to reasoning. |
| `answerLengthScale` | number | `1` | `OPENCODE_THOUGHT_READER_ANSWER_LENGTH_SCALE` | Fixed Piper `--length-scale` for answers, 0.3–2. `1.0` is natural speed. |
| `baseLengthScale` | number | `0.5` | `OPENCODE_THOUGHT_READER_BASE_LENGTH_SCALE` | Piper `--length-scale` for thoughts at an empty buffer. Lower is faster; `1.0` is natural speed. |
| `fastLengthScale` | number | `0.35` | `OPENCODE_THOUGHT_READER_FAST_LENGTH_SCALE` | Speed reached when the buffer is full. Must not be slower than `baseLengthScale`. |
| `bufferLow` | number | `0` | `OPENCODE_THOUGHT_READER_BUFFER_LOW` | Queue depth at which speed-up starts. |
| `bufferHigh` | number | `6` | `OPENCODE_THOUGHT_READER_BUFFER_HIGH` | Queue depth at which `fastLengthScale` is reached. |
| `maxSentenceChars` | number | `420` | `OPENCODE_THOUGHT_READER_MAX_SENTENCE_CHARS` | Force a cut for endless sentences, 40–5000. |
| `minSentenceChars` | number | `2` | `OPENCODE_THOUGHT_READER_MIN_SENTENCE_CHARS` | Ignore fragments shorter than this, 1–100. |
| `maxQueue` | number | `128` | `OPENCODE_THOUGHT_READER_MAX_QUEUE` | Drop the oldest sentences beyond this depth. `0` means unlimited. |
| `synthesisTimeoutMs` | number | `60000` | `OPENCODE_THOUGHT_READER_SYNTHESIS_TIMEOUT_MS` | Kill a stuck Piper process after this long. |
| `playbackTimeoutMs` | number | `180000` | `OPENCODE_THOUGHT_READER_PLAYBACK_TIMEOUT_MS` | Kill a stuck player after this long. |
| `tempDir` | string | `$TMPDIR/opencode-thought-reader` | `OPENCODE_THOUGHT_READER_TEMP_DIR` | Where WAV files are written before playback. |
| `logFile` | string | — | `OPENCODE_THOUGHT_READER_LOG_FILE` | Append diagnostics to this file. |
| `debug` | boolean | `false` | `OPENCODE_THOUGHT_READER_DEBUG` | Print diagnostics to stderr and log to the default file when `logFile` is unset. |

When `debug` is enabled and no `logFile` is set, the log is written to
`~/.local/share/opencode-thought-reader/thought-reader.log`.

### Controls

While a session is open, Thought Reader renders a control row above the prompt:

```text
[mute]  [vol-]  [vol+]  100%
```

- Click a control, or use one of the keyboard shortcuts below.
- `[mute]` / `[muted]` toggles speech. While muted new sentences are skipped and a sentence that was already synthesised is not played.
- `[vol-]` / `[vol+]` change the Piper volume in steps of `0.1` (range `0`–`4`, shown as a percentage). The new volume takes effect within a sentence or two, because the next sentence may already be synthesised.
- The state lives in `~/.cache/opencode-thought-reader/state.json`, so it survives restarts and is shared between the TUI and the server process.

| Action | Shortcut |
| --- | --- |
| Toggle mute | `Ctrl+Alt+M` |
| Volume up | `Ctrl+Alt+Up` |
| Volume down | `Ctrl+Alt+Down` |

The controls come from the plugin's TUI part (`./tui` export), which OpenCode
loads automatically beside the server part.

### Speed profiles

**Thoughts** use an adaptive curve. `lengthScaleFor(depth)` maps the number of
waiting sentences linearly from `baseLengthScale` at `bufferLow` to
`fastLengthScale` at `bufferHigh`:

```text
depth <= 0                 → 0.500
depth  1                   → 0.475
depth  3                   → 0.425
depth  6 and above         → 0.350
```

This starts much faster than natural speech and accelerates further only when the
reader falls behind.

**Answers** use a fixed `answerLengthScale` (default `1.0`), so the final
response always plays at normal speed even while thoughts are buffered. Set
`readAnswers: false` to disable answer playback entirely.

Both kinds share one queue, so speech follows the order in which the model
produced it. The next sentence is synthesised while the current one plays, and
an adaptive speed is chosen when a thought is taken from the buffer based on how
many sentences are still waiting.

## How it works

```text
session.reasoning.delta / session.text.delta
        │
        ▼
  ThoughtStream            streaming Markdown cleanup
  (sentence.ts)            + sentence segmentation
        │
        ▼
  SpeechQueue              buffer + thought/answer speeds
  (queue.ts)               + pipelined synth/play
        │
        ├──▶ PiperSynthesizer  (piper.ts)  → temporary WAV
        └──▶ AudioPlayer       (audio.ts)  → pw-play/paplay/aplay/ffplay
```

- `src/index.ts` subscribes to `session.reasoning.*` and `session.text.*`, keeps one splitter per part (keyed by session, message and ordinal so thoughts and answers share one ordered buffer), and flushes on end or idle.
- `src/sentence.ts` handles partial deltas safely: incomplete code spans, links and block markers are held back until they are complete, so a bullet like `-` is never spoken and no word is lost.
- `src/piper.ts` runs Piper once per sentence with `--length-scale`, `--volume` and `--sentence-silence`, writing a temporary WAV.
- `src/audio.ts` resolves a player once at startup and plays WAVs serially.
- `src/queue.ts` owns ordering, adaptive thought speed, fixed answer speed, overflow dropping, timeouts and cleanup.
- `src/runtime-state.ts` shares `{ muted, volume }` between the TUI controls and the server process through a small JSON file.
- `src/tui.tsx` renders the on-screen controls and registers the keyboard commands in the OpenCode TUI.

## Testing

```bash
cd ~/projects/OpenCode_ThoughtReader

npm test              # splitter/Markdown/queue tests, plus plugin wiring with fake piper/player
npm run typecheck     # tsc --noEmit
npm run demo          # real Piper + real audio; speaks a sample reasoning and answer stream
```

`npm run demo` is the quickest way to validate voice, player and both speed
profiles without starting OpenCode. It prints the resolved model, player and the
`length_scale` used for every sentence, labelled `thought` or `answer`.

## Troubleshooting

**Nothing is spoken.**

1. Enable `debug` and check the log. A working startup looks like:
   ```text
   INFO started (model=/…/en_US-lessac-low.onnx, player=/usr/bin/pw-play, base=0.5, fast=0.35, answer=1)
   ```
   If you see `no Piper model configured`, set `model` or install a voice. If you
   see `no audio player found`, install `pipewire`/`pulseaudio-utils`/`alsa-utils`.
2. Run `npm run demo`. If it stays silent too, the problem is Piper or the audio
   device, not OpenCode.
3. Make sure the model is producing reasoning or answer text. The plugin speaks
   `session.reasoning.*` and `session.text.*` events; set `readAnswers: false` if
   you only want thoughts. With `debug` on, each spoken sentence is logged as
   `enqueue thought: "…"` or `enqueue answer: "…"`.

**Piper errors such as `Unable to find voice config`.**

The `.onnx.json` file must sit next to the `.onnx` file and share its name
(`en_US-lessac-medium.onnx.json`). Alternatively set `modelConfig` explicitly.

**Speech starts but the audio is garbled or there is no sound.**

Check the default sink with `pactl info` or `wpctl status`. Test the player
directly: `pw-play some.wav` (or `paplay some.wav`). Select a working player
with the `player` option.

**The plugin does not load at all.**

Thought Reader uses the OpenCode V2 plugin API (`Plugin.define`). Older
V1-style plugins using `{ id, setup }` hooks do not run on V2. Confirm with
`opencode --version` and use OpenCode v2.2.5 or newer.

**Speech lags behind a very fast model.**

Lower `baseLengthScale`/`fastLengthScale`, or lower `bufferLow` so the voice
accelerates sooner. `maxQueue` bounds memory: once full, the oldest waiting
sentences are dropped (and logged).

## Privacy

All processing is local. The plugin sends text only to the Piper process on the
same machine and plays the result through the local sound system; it makes no
network requests. Code blocks and inline code are removed before synthesis, so
implementation details are not read aloud.

## License

MIT
