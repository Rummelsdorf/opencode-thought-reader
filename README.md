# OpenCode Thought Reader

An [OpenCode](https://opencode.ai) V2 plugin that reads the model's reasoning stream aloud using a local [Piper](https://github.com/rhasspy/piper) voice.

The plugin listens to `session.reasoning.delta`, waits for whole sentences, removes Markdown and code, synthesises each sentence with Piper and plays the WAV file through the Linux sound system. Everything runs locally — no text leaves the machine.

## Features

- **Sentence-accurate speech** — streams are cut at real sentence boundaries, never mid-sentence.
- **Clean input** — fenced code blocks are dropped; headings, lists, links, tables, HTML, URLs and emphasis markers are stripped.
- **Adaptive speed** — the more sentences are buffered, the faster Piper speaks, so playback catches up with a fast reasoning model.
- **Pipelined playback** — the next sentence is synthesised while the current one is playing.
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
        "baseLengthScale": 0.92,
        "fastLengthScale": 0.62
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
| `sentenceSilence` | number | `0.08` | `OPENCODE_THOUGHT_READER_SENTENCE_SILENCE` | Seconds of silence Piper inserts after each sentence, 0–5. |
| `baseLengthScale` | number | `0.92` | `OPENCODE_THOUGHT_READER_BASE_LENGTH_SCALE` | Piper `--length-scale` at an empty buffer. Lower is faster; `1.0` is natural speed. |
| `fastLengthScale` | number | `0.62` | `OPENCODE_THOUGHT_READER_FAST_LENGTH_SCALE` | Speed reached when the buffer is full. Must not be slower than `baseLengthScale`. |
| `bufferLow` | number | `1` | `OPENCODE_THOUGHT_READER_BUFFER_LOW` | Queue depth at which speed-up starts. |
| `bufferHigh` | number | `8` | `OPENCODE_THOUGHT_READER_BUFFER_HIGH` | Queue depth at which `fastLengthScale` is reached. |
| `maxSentenceChars` | number | `420` | `OPENCODE_THOUGHT_READER_MAX_SENTENCE_CHARS` | Force a cut for endless sentences, 40–5000. |
| `minSentenceChars` | number | `2` | `OPENCODE_THOUGHT_READER_MIN_SENTENCE_CHARS` | Ignore fragments shorter than this, 1–100. |
| `maxQueue` | number | `64` | `OPENCODE_THOUGHT_READER_MAX_QUEUE` | Drop the oldest sentences beyond this depth. `0` means unlimited. |
| `synthesisTimeoutMs` | number | `30000` | `OPENCODE_THOUGHT_READER_SYNTHESIS_TIMEOUT_MS` | Kill a stuck Piper process after this long. |
| `playbackTimeoutMs` | number | `120000` | `OPENCODE_THOUGHT_READER_PLAYBACK_TIMEOUT_MS` | Kill a stuck player after this long. |
| `tempDir` | string | `$TMPDIR/opencode-thought-reader` | `OPENCODE_THOUGHT_READER_TEMP_DIR` | Where WAV files are written before playback. |
| `logFile` | string | — | `OPENCODE_THOUGHT_READER_LOG_FILE` | Append diagnostics to this file. |
| `debug` | boolean | `false` | `OPENCODE_THOUGHT_READER_DEBUG` | Print diagnostics to stderr and log to the default file when `logFile` is unset. |

When `debug` is enabled and no `logFile` is set, the log is written to
`~/.local/share/opencode-thought-reader/thought-reader.log`.

### Adaptive speed

`lengthScaleFor(depth)` maps the number of waiting sentences linearly from
`baseLengthScale` at `bufferLow` to `fastLengthScale` at `bufferHigh`:

```text
depth <= 1                 → 0.920
depth  2                   → 0.877
depth  4                   → 0.791
depth  8 and above         → 0.620
```

This keeps normal speech natural while a burst of reasoning is being read, and
speeds up only when the reader falls behind. The next sentence is synthesised
while the current one plays, and the speed is chosen when a sentence is taken
from the buffer, based on how many sentences are still waiting.

## How it works

```text
session.reasoning.delta
        │
        ▼
  ThoughtStream            streaming Markdown cleanup
  (sentence.ts)            + sentence segmentation
        │
        ▼
  SpeechQueue              buffer + adaptive length scale
  (queue.ts)               + pipelined synth/play
        │
        ├──▶ PiperSynthesizer  (piper.ts)  → temporary WAV
        └──▶ AudioPlayer       (audio.ts)  → pw-play/paplay/aplay/ffplay
```

- `src/index.ts` subscribes to `session.reasoning.started`, `session.reasoning.delta`, `session.reasoning.ended` and `session.idle`, keeps one splitter per reasoning part, and flushes on end or idle.
- `src/sentence.ts` handles partial deltas safely: incomplete code spans, links and block markers are held back until they are complete, so a bullet like `-` is never spoken and no word is lost.
- `src/piper.ts` runs Piper once per sentence with `--length-scale`, `--volume` and `--sentence-silence`, writing a temporary WAV.
- `src/audio.ts` resolves a player once at startup and plays WAVs serially.
- `src/queue.ts` owns ordering, adaptive speed, overflow dropping, timeouts and cleanup.

## Testing

```bash
cd ~/projects/OpenCode_ThoughtReader

npm test              # splitter/Markdown/queue tests, plus plugin wiring with fake piper/player
npm run typecheck     # tsc --noEmit
npm run demo          # real Piper + real audio; speaks a sample reasoning stream
```

`npm run demo` is the quickest way to validate voice, player and adaptive speed
without starting OpenCode. It prints the resolved model, player and the
`length_scale` used for every sentence.

## Troubleshooting

**Nothing is spoken.**

1. Enable `debug` and check the log. A working startup looks like:
   ```text
   INFO started (model=/…/en_US-lessac-medium.onnx, player=/usr/bin/pw-play, base=0.92, fast=0.62)
   ```
   If you see `no Piper model configured`, set `model` or install a voice. If you
   see `no audio player found`, install `pipewire`/`pulseaudio-utils`/`alsa-utils`.
2. Run `npm run demo`. If it stays silent too, the problem is Piper or the audio
   device, not OpenCode.
3. Make sure the reasoning stream is actually active. The plugin only speaks
   `session.reasoning.*` events, so a model or mode without reasoning output
   produces no speech. With `debug` on, each spoken sentence is logged as
   `enqueue: "…"`.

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
