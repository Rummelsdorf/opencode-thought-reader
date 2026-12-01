import assert from "node:assert/strict"
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import plugin from "../src/index"

/**
 * Exercises the real plugin wiring with fake `piper` and `pw-play`
 * executables, so the event subscription, Markdown cleanup, queue and
 * adaptive speed are covered without audio hardware.
 */

const SESSION = "ses_test"
const MESSAGE = "msg_test"

interface FakeEvent {
  type: string
  data: Record<string, unknown>
}

test("speaks cleaned reasoning sentences through the queue", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "thought-reader-test-"))
  const binDir = path.join(dir, "bin")
  const piperLog = path.join(dir, "piper.log")
  const playerLog = path.join(dir, "player.log")
  const model = path.join(dir, "voice.onnx")
  const tempDir = path.join(dir, "wav")
  const logFile = path.join(dir, "thought-reader.log")
  const oldPath = process.env.PATH

  try {
    await writeFile(model, "")

    await writeFile(
      path.join(dir, "piper"),
      `#!/bin/sh
out=""
scale=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    -f) out="$2"; shift 2 ;;
    --length-scale) scale="$2"; shift 2 ;;
    *) shift 2 ;;
  esac
done
text=$(cat)
printf '%s\\t%s\\n' "$scale" "$text" >> "${piperLog}"
printf 'RIFF' > "$out"
`,
    )
    await writeFile(
      path.join(dir, "pw-play"),
      `#!/bin/sh
printf '%s\\n' "$1" >> "${playerLog}"
`,
    )
    await chmod(path.join(dir, "piper"), 0o755)
    await chmod(path.join(dir, "pw-play"), 0o755)

    // Prepend the fake player so auto-detection picks it over the real one.
    process.env.PATH = `${dir}${path.delimiter}${oldPath ?? ""}`

    const base = { sessionID: SESSION, assistantMessageID: MESSAGE, ordinal: 0 }
    const events: FakeEvent[] = [
      { type: "session.reasoning.started", data: { ...base, native: {} } },
      {
        type: "session.reasoning.delta",
        data: {
          ...base,
          delta:
            "The user wants a plugin. It should listen to the stream. " +
            "The code is ignored. The voice speaks English. " +
            "Playback stays local. Final check!",
        },
      },
      {
        type: "session.reasoning.delta",
        data: { ...base, delta: "\n```ts\nconst ignored = 1\n```\nDone!\n" },
      },
      { type: "session.reasoning.ended", data: { ...base, text: "Done!" } },
    ]

    const controller = new AbortController()
    const ctx = {
      options: {
        piperBin: path.join(dir, "piper"),
        model,
        player: "auto",
        tempDir,
        logFile,
        baseLengthScale: 0.9,
        fastLengthScale: 0.6,
        bufferLow: 1,
        bufferHigh: 3,
        synthesisTimeoutMs: 5_000,
        playbackTimeoutMs: 5_000,
      },
      event: {
        async *subscribe() {
          for (const event of events) yield event
        },
      },
    }

    const cleanup = await plugin.setup(ctx as unknown as Parameters<typeof plugin.setup>[0])
    if (typeof cleanup !== "function") throw new Error("plugin did not return a cleanup function")

    try {
      await waitFor(async () => (await lines(playerLog)) >= 7)

      const played = await lines(playerLog)
      assert.equal(played, 7, "every sentence is played exactly once")

      const syntheses = (await readFile(piperLog, "utf8"))
        .split("\n")
        .filter(Boolean)
        .map((line) => {
          const tab = line.indexOf("\t")
          return { scale: line.slice(0, tab), text: line.slice(tab + 1) }
        })

      assert.deepEqual(
        syntheses.map((entry) => entry.text),
        [
          "The user wants a plugin.",
          "It should listen to the stream.",
          "The code is ignored.",
          "The voice speaks English.",
          "Playback stays local.",
          "Final check!",
          "Done!",
        ],
      )
      assert.ok(
        syntheses.every((entry) => !entry.text.includes("ignored = 1") && !entry.text.includes("```")),
        "code blocks are not spoken",
      )

      assert.equal(syntheses[0]?.scale, "0.900", "the first sentence uses the base speed")
      assert.ok(
        syntheses.some((entry) => Number(entry.scale) < 0.9),
        "queued sentences speed up",
      )
    } finally {
      await cleanup()
      controller.abort()
    }
  } finally {
    process.env.PATH = oldPath
    await rm(dir, { recursive: true, force: true })
  }
})

async function lines(file: string): Promise<number> {
  try {
    const text = await readFile(file, "utf8")
    return text.split("\n").filter(Boolean).length
  } catch {
    return 0
  }
}

async function waitFor(predicate: () => Promise<boolean>, timeoutMs = 10_000): Promise<void> {
  const start = Date.now()
  while (!(await predicate())) {
    if (Date.now() - start > timeoutMs) throw new Error("timed out waiting for playback")
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}
