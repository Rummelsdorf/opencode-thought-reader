/**
 * Manual end-to-end demo: feeds a sample reasoning stream through the real
 * splitter, Piper and audio player. Run with `npm run demo`.
 */
import { AudioPlayer, resolvePlayer } from "../src/audio"
import { loadConfig } from "../src/config"
import { PiperSynthesizer } from "../src/piper"
import { SpeechQueue } from "../src/queue"
import { ThoughtStream } from "../src/sentence"

const SAMPLE = `Let me think about this task. The user wants a plugin that listens
to the reasoning stream and reads it aloud.

I should first check the event API and then verify the audio path.

\`\`\`ts
const ignored = "fenced code is never spoken"
\`\`\`

- Does this work?
- Yes! It should sound natural...
- And when the buffer grows, the voice speeds up.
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
        console.log(`synthesize [length_scale=${scale.toFixed(3)}] ${text}`)
        return synthesizer.synthesize(text, scale)
      },
      play: (wav) => audio.play(wav),
      cleanup: (wav) => synthesizer.remove(wav),
    },
  )

  const stream = new ThoughtStream({
    maxSentenceChars: config.maxSentenceChars,
    minSentenceChars: config.minSentenceChars,
  })

  for (let i = 0; i < SAMPLE.length; i += CHUNK) {
    for (const sentence of stream.push(SAMPLE.slice(i, i + CHUNK))) {
      queue.enqueue(sentence)
    }
  }
  for (const sentence of stream.flush()) queue.enqueue(sentence)

  await queue.idle()
  console.log("done")
}

void main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
