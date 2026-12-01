import { Plugin } from "@opencode/plugin"
import { AudioPlayer, resolvePlayer } from "./audio"
import { loadConfig } from "./config"
import { Logger, defaultLogFile } from "./logger"
import { PiperSynthesizer } from "./piper"
import { SpeechQueue } from "./queue"
import { ThoughtStream } from "./sentence"

const PLUGIN_ID = "thought-reader"

interface StreamEntry {
  stream: ThoughtStream
  lastUsed: number
}

/**
 * Thought Reader
 *
 * Listens to `session.reasoning.delta` events, turns the stream into whole
 * sentences, removes Markdown and code, synthesises each sentence with a local
 * Piper process and plays the WAV file through the Linux sound system.
 *
 * The sentence buffer adapts the Piper `length_scale`: the more sentences are
 * waiting, the faster the voice speaks so playback catches up.
 */
export default Plugin.define({
  id: PLUGIN_ID,
  async setup(ctx) {
    const { config, warnings } = loadConfig(ctx.options)
    const log = new Logger({
      debug: config.debug,
      file: config.logFile ?? (config.debug ? defaultLogFile() : undefined),
    })

    for (const warning of warnings) log.warn(warning)

    if (!config.enabled) {
      log.info("disabled by configuration")
      return
    }
    if (!config.model) {
      log.error("no Piper model configured; thought reading is disabled")
      return
    }

    const player = resolvePlayer(config.player)
    if (!player) {
      log.error("no audio player found (tried pw-play, paplay, aplay, ffplay); disabled")
      return
    }

    const synthesizer = new PiperSynthesizer({
      bin: config.piperBin,
      model: config.model,
      modelConfig: config.modelConfig,
      volume: config.volume,
      sentenceSilence: config.sentenceSilence,
      timeoutMs: config.synthesisTimeoutMs,
      tempDir: config.tempDir,
    })
    const audio = new AudioPlayer(player, config.playbackTimeoutMs)

    const queue = new SpeechQueue(
      {
        baseLengthScale: config.baseLengthScale,
        fastLengthScale: config.fastLengthScale,
        bufferLow: config.bufferLow,
        bufferHigh: config.bufferHigh,
        maxQueue: config.maxQueue,
        onDrop: (text) => log.warn(`buffer full, dropped: "${truncate(text)}"`),
        onError: (error, text) => log.error(`speech failed for "${truncate(text)}"`, error),
      },
      {
        synthesize: (text, lengthScale) => synthesizer.synthesize(text, lengthScale),
        play: (wav) => audio.play(wav),
        cleanup: (wav) => synthesizer.remove(wav),
      },
    )

    const sentenceOptions = {
      maxSentenceChars: config.maxSentenceChars,
      minSentenceChars: config.minSentenceChars,
    }
    const streams = new Map<string, StreamEntry>()
    const controller = new AbortController()

    const enqueue = (sentences: string[]): void => {
      for (const sentence of sentences) {
        log.debug(`enqueue: "${truncate(sentence)}"`)
        queue.enqueue(sentence)
      }
    }

    const flushAll = (): void => {
      for (const [key, entry] of streams) {
        enqueue(entry.stream.flush())
        streams.delete(key)
      }
    }

    log.info(
      `started (model=${config.model}, player=${player}, base=${config.baseLengthScale}, fast=${config.fastLengthScale})`,
    )

    void (async () => {
      try {
        for await (const event of ctx.event.subscribe({
          types: [
            "session.reasoning.started",
            "session.reasoning.delta",
            "session.reasoning.ended",
            "session.idle",
          ] as const,
          signal: controller.signal,
        })) {
          try {
            if (event.type === "session.idle") {
              flushAll()
              continue
            }

            const key = streamKey(event.data)
            const now = Date.now()

            if (event.type === "session.reasoning.started") {
              const existing = streams.get(key)
              if (existing) enqueue(existing.stream.flush())
              streams.set(key, { stream: new ThoughtStream(sentenceOptions), lastUsed: now })
              continue
            }

            if (event.type === "session.reasoning.delta") {
              let entry = streams.get(key)
              if (!entry) {
                entry = { stream: new ThoughtStream(sentenceOptions), lastUsed: now }
                streams.set(key, entry)
              }
              entry.lastUsed = now
              enqueue(entry.stream.push(event.data.delta))
              continue
            }

            // session.reasoning.ended
            const entry = streams.get(key)
            if (entry) {
              enqueue(entry.stream.flush())
              streams.delete(key)
            } else if (event.data.text) {
              // Joined after the part started: speak the complete text once.
              const late = new ThoughtStream(sentenceOptions)
              enqueue(late.push(event.data.text))
              enqueue(late.flush())
            }
          } catch (error) {
            log.error("failed to handle event", error)
          }
        }
      } catch (error) {
        if (!controller.signal.aborted) log.error("event subscription failed", error)
      }
    })()

    return () => {
      log.info("stopping")
      controller.abort()
      flushAll()
      queue.dispose()
      synthesizer.killAll()
      audio.killAll()
    }
  },
})

function streamKey(data: { sessionID: string; assistantMessageID: string; ordinal: number }): string {
  return `${data.sessionID}\u0000${data.assistantMessageID}\u0000${data.ordinal}`
}

function truncate(text: string, max = 80): string {
  const single = text.replace(/\s+/g, " ").trim()
  return single.length <= max ? single : `${single.slice(0, max)}…`
}
