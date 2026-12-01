/**
 * Manual end-to-end demo: feeds sample reasoning and answer streams through the
 * real splitter, Piper and audio player. Run with `npm run demo`.
 */
import { AudioPlayer, resolvePlayer } from "../src/audio"
import { loadConfig } from "../src/config"
import { PiperSynthesizer } from "../src/piper"
import { SpeechQueue } from "../src/queue"
import { ThoughtStream } from "../src/sentence"

const THOUGHT = `Let me think about this task. The user wants a plugin that listens
to the reasoning stream and reads it aloud.

I should first check the event API and then verify the audio path.

\`\`\`ts
const ignored = "fenced code is never spoken"
\`\`\`

- Does this work?
- Yes! It should sound natural...
- And when the buffer grows, the voice speeds up.
`

const ANSWER = `The answer is **seventeen**. It is a prime number.

\`\`\`text
This code block is ignored, too.
\`\`\`

That means 17 has no divisors other than 1 and itself.
`

const CHUNK = 17

async function main(): Promise<void> {
  const { config, warnings } = loadConfig({ debug: true })
  for (const warning of warnings) console.warn(`warning: ${warning}`)

  if (!config.model) throw new Error("no Piper model found")
  const playerCommand = resolvePlayer(config.player)
  if (!playerCommand) throw new Error("no audio player found")

  console.log(`model:  ${config.model}`)
  console.log(`player: ${playerCommand}`)

  const synthesizer = new PiperSynthesizer({
    bin: config.piperBin,
    model: config.model,
    modelConfig: config.modelConfig,
    volume: config.volume,
    sentenceSilence: config.sentenceSilence,
    timeoutMs: config.synthesisTimeoutMs,
    tempDir: config.tempDir,
  })
  const audio = new AudioPlayer(playerCommand, config.playbackTimeoutMs)
  const kinds = new Map<string, "thought" | "answer">()

  const queue = new SpeechQueue(
    {
      baseLengthScale: config.baseLengthScale,
      fastLengthScale: config.fastLengthScale,
      bufferLow: config.bufferLow,
      bufferHigh: config.bufferHigh,
      maxQueue: config.maxQueue,
      onError: (error, text) => console.error(`error for "${text}"`, error),
    },
    {
      synthesize: async (text, scale) => {
        const kind = kinds.get(text) ?? "thought"
        console.log(`synthesize [${kind} length_scale=${scale.toFixed(3)}] ${text}`)
        return synthesizer.synthesize(text, scale)
      },
      play: (wav) => audio.play(wav),
      cleanup: (wav) => synthesizer.remove(wav),
    },
  )

  const enqueue = (kind: "thought" | "answer", sentences: string[]): void => {
    for (const sentence of sentences) {
      kinds.set(sentence, kind)
      if (kind === "answer") {
        queue.enqueue(sentence, { lengthScale: config.answerLengthScale })
      } else {
        queue.enqueue(sentence)
      }
    }
  }

  const feed = (kind: "thought" | "answer", text: string): void => {
    const stream = new ThoughtStream({
      maxSentenceChars: config.maxSentenceChars,
      minSentenceChars: config.minSentenceChars,
    })

    for (let i = 0; i < text.length; i += CHUNK) {
      enqueue(kind, stream.push(text.slice(i, i + CHUNK)))
    }
    enqueue(kind, stream.flush())
  }

  console.log(`answer length_scale: ${config.answerLengthScale} (normal speed)`)

  feed("thought", THOUGHT)
  feed("answer", ANSWER)

  await queue.idle()
  console.log("done")
}

void main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
