import assert from "node:assert/strict"
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import plugin from "../src/index"

/**
 * Exercises the real plugin wiring with fake `piper` and `pw-play`
 * executables, so the event subscription, Markdown cleanup, queue and
 * thought/answer speed profiles are covered without audio hardware.
 */

const SESSION = "ses_test"
const MESSAGE = "msg_test"

interface FakeEvent {
  type: string
  data: Record<string, unknown>
  location?: { directory: string }
}

test("speaks cleaned reasoning and answer sentences in one stream with their own speeds", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "thought-reader-test-"))
  const piperLog = path.join(dir, "piper.log")
  const playerLog = path.join(dir, "player.log")
  const model = path.join(dir, "voice.onnx")
  const tempDir = path.join(dir, "wav")
  const logFile = path.join(dir, "thought-reader.log")
  const oldPath = process.env.PATH
  const oldHome = process.env.HOME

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
    // Isolate the shared runtime state so a muted developer machine does not
    // silence this test.
    process.env.HOME = dir

    const base = { sessionID: SESSION, assistantMessageID: MESSAGE, ordinal: 0 }
    const answerText = "The answer is **seventeen**. It is prime."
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
      // The answer arrives while the reasoning stream is still open. Thoughts
      // and answers share one buffer so the playback order is preserved.
      { type: "session.text.started", data: { ...base } },
      { type: "session.text.delta", data: { ...base, delta: answerText } },
      {
        type: "session.reasoning.delta",
        data: { ...base, delta: "\n```ts\nconst ignored = 1\n```\nDone!\n" },
      },
      { type: "session.text.ended", data: { ...base, text: answerText } },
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
        readAnswers: true,
        answerLengthScale: 1,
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
      await waitFor(async () => (await lines(playerLog)) >= 9)

      const played = await lines(playerLog)
      assert.equal(played, 9, "every thought and answer sentence is played exactly once")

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
          "The answer is seventeen.",
          "It is prime.",
          "Done!",
        ],
      )
      assert.ok(
        syntheses.every((entry) => !entry.text.includes("ignored = 1") && !entry.text.includes("```")),
        "code blocks are not spoken",
      )

      assert.equal(syntheses[0]?.scale, "0.900", "thoughts start slightly faster")
      assert.ok(
        syntheses.some((entry) => Number(entry.scale) < 0.9),
        "queued thoughts speed up",
      )
      assert.equal(
        syntheses.find((entry) => entry.text === "The answer is seventeen.")?.scale,
        "1.000",
        "answers play at normal speed",
      )
      assert.equal(
        syntheses.find((entry) => entry.text === "It is prime.")?.scale,
        "1.000",
        "answers keep normal speed even while thoughts are buffered",
      )
    } finally {
      await cleanup()
      controller.abort()
    }
  } finally {
    process.env.PATH = oldPath
    process.env.HOME = oldHome
    await rm(dir, { recursive: true, force: true })
  }
})

const DUPLICATE_SENTENCES = ["First sentence here.", "Second sentence follows!", "Third one now?"]

test("sounds each sentence only once when setup runs twice for the same events", async () => {
  const { played, texts } = await exerciseDuplicateSetup({ located: false, seed: "broadcast" })
  assert.deepEqual(texts, DUPLICATE_SENTENCES, "each sentence is synthesised exactly once")
  assert.equal(played, 3, "each sentence is played exactly once")
})

test("ignores events located elsewhere when setup runs twice", async () => {
  const { played, texts } = await exerciseDuplicateSetup({ located: true, seed: "located" })
  assert.deepEqual(texts, DUPLICATE_SENTENCES, "only the owning location synthesises")
  assert.equal(played, 3, "each sentence is played exactly once")
})

/**
 * Runs setup() twice in one process — as OpenCode does once per location —
 * and delivers the same event stream to both subscriptions. Returns how many
 * times playback started and which texts were synthesised.
 */
async function exerciseDuplicateSetup(options: {
  located: boolean
  seed: string
}): Promise<{ played: number; texts: string[] }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "thought-reader-dupe-test-"))
  const piperLog = path.join(dir, "piper.log")
  const playerLog = path.join(dir, "player.log")
  const model = path.join(dir, "voice.onnx")
  const oldPath = process.env.PATH
  const oldHome = process.env.HOME
  const cleanups: Array<() => Promise<void> | void> = []

  try {
    await writeFile(model, "")
    await writeFile(
      path.join(dir, "piper"),
      `#!/bin/sh
out=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    -f) out="$2"; shift 2 ;;
    *) shift ;;
  esac
done
text=$(cat)
printf '%s\\n' "$text" >> "${piperLog}"
printf 'RIFF' > "$out"
`,
    )
    await writeFile(
      path.join(dir, "pw-play"),
      `#!/bin/sh
printf '%s\\n' "$1" >> "${playerLog}"
sleep 0.2
`,
    )
    await chmod(path.join(dir, "piper"), 0o755)
    await chmod(path.join(dir, "pw-play"), 0o755)
    process.env.PATH = `${dir}${path.delimiter}${oldPath ?? ""}`
    process.env.HOME = dir

    const base = {
      sessionID: `ses_${options.seed}`,
      assistantMessageID: `msg_${options.seed}`,
      ordinal: 0,
    }
    const delta = DUPLICATE_SENTENCES.join(" ")
    const located = (event: FakeEvent): FakeEvent =>
      options.located ? { ...event, location: { directory: "/work/b" } } : event
    const events: FakeEvent[] = [
      located({ type: "session.reasoning.started", data: { ...base, native: {} } }),
      located({ type: "session.reasoning.delta", data: { ...base, delta } }),
      located({ type: "session.reasoning.ended", data: { ...base, text: delta } }),
    ]
    const makeContext = (directory?: string) => ({
      options: {
        piperBin: path.join(dir, "piper"),
        model,
        player: "auto",
        tempDir: path.join(dir, "wav"),
        logFile: path.join(dir, "thought-reader.log"),
      },
      ...(directory ? { location: { directory } } : {}),
      event: {
        async *subscribe() {
          for (const event of events) yield event
        },
      },
    })

    const contexts = options.located
      ? [makeContext("/work/a"), makeContext("/work/b")]
      : [makeContext(), makeContext()]
    for (const ctx of contexts) {
      const cleanup = await plugin.setup(ctx as unknown as Parameters<typeof plugin.setup>[0])
      if (typeof cleanup === "function") cleanups.push(cleanup)
    }

    await waitFor(async () => (await lines(playerLog)) >= 3)
    // Give a duplicate second instance time to also start playing.
    await new Promise((resolve) => setTimeout(resolve, 800))

    const texts = (await readFile(piperLog, "utf8")).split("\n").filter(Boolean)
    return { played: await lines(playerLog), texts }
  } finally {
    for (const cleanup of cleanups) await cleanup()
    process.env.PATH = oldPath
    process.env.HOME = oldHome
    await rm(dir, { recursive: true, force: true })
  }
}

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
