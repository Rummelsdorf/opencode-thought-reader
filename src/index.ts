import { Plugin } from "@opencode/plugin"
import { AudioPlayer, resolvePlayer } from "./audio"
import { loadConfig } from "./config"
import { Logger, defaultLogFile } from "./logger"
import { PiperSynthesizer } from "./piper"
import { readRuntimeState } from "./runtime-state"
import { SpeechQueue } from "./queue"
import { ThoughtStream } from "./sentence"

const PLUGIN_ID = "thought-reader"

type StreamKind = "thought" | "answer"

interface StreamEntry {
  stream: ThoughtStream
  kind: StreamKind
  lastUsed: number
}

/**
 * Thought Reader
 *
 * Listens to the model's reasoning (`session.reasoning.*`) and answer
 * (`session.text.*`) streams, turns them into whole sentences, removes
 * Markdown and code, synthesises each sentence with a local Piper process and
 * plays the WAV file through the Linux sound system.
 *
 * Thoughts start slightly faster than normal and accelerate when the sentence
 * buffer grows. Answers always play at the normal voice speed.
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
      log.error("no Piper model configured; thought and answer reading is disabled")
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
        synthesize: async (text, lengthScale) => {
          const state = await readRuntimeState()
          synthesizer.setVolume(state.volume)
          return synthesizer.synthesize(text, lengthScale)
        },
        play: async (wav) => {
          // A sentence may have been synthesised before the user hit mute.
          if ((await readRuntimeState()).muted) return
          return audio.play(wav)
        },
        cleanup: (wav) => synthesizer.remove(wav),
        isMuted: async () => (await readRuntimeState()).muted,
      },
    )

    const sentenceOptions = {
      maxSentenceChars: config.maxSentenceChars,
      minSentenceChars: config.minSentenceChars,
    }
    const streams = new Map<string, StreamEntry>()
    const ended = new Set<string>()
    const controller = new AbortController()

    const enqueue = (kind: StreamKind, sentences: string[]): void => {
      for (const sentence of sentences) {
        log.debug(`enqueue ${kind}: "${truncate(sentence)}"`)
        if (kind === "answer") {
          queue.enqueue(sentence, { lengthScale: config.answerLengthScale })
        } else {
          queue.enqueue(sentence)
        }
      }
    }

    const flushAll = (): void => {
      for (const [key, entry] of streams) {
        enqueue(entry.kind, entry.stream.flush())
        streams.delete(key)
      }
      ended.clear()
    }

    log.info(
      `started (model=${config.model}, player=${player}, base=${config.baseLengthScale}, fast=${config.fastLengthScale}, answer=${
        config.readAnswers ? config.answerLengthScale : "off"
      })`,
    )

    void (async () => {
      try {
        for await (const event of ctx.event.subscribe({
          types: [
            "session.reasoning.started",
            "session.reasoning.delta",
            "session.reasoning.ended",
            "session.text.started",
            "session.text.delta",
            "session.text.ended",
            "session.idle",
          ] as const,
          signal: controller.signal,
        })) {
          try {
            if (event.type === "session.idle") {
              flushAll()
              continue
            }

            const isAnswer = event.type.startsWith("session.text.")
            if (isAnswer && !config.readAnswers) continue

            const kind: StreamKind = isAnswer ? "answer" : "thought"
            const key = streamKey(kind, event.data)
            const now = Date.now()

            if (
              event.type === "session.reasoning.started" ||
              event.type === "session.text.started"
            ) {
              const existing = streams.get(key)
              if (existing) enqueue(existing.kind, existing.stream.flush())
              ended.delete(key)
              streams.set(key, {
                stream: new ThoughtStream(sentenceOptions),
                kind,
                lastUsed: now,
              })
              continue
            }

            if (event.type === "session.reasoning.delta" || event.type === "session.text.delta") {
              let entry = streams.get(key)
              if (!entry) {
                ended.delete(key)
                entry = { stream: new ThoughtStream(sentenceOptions), kind, lastUsed: now }
                streams.set(key, entry)
              }
              entry.lastUsed = now
              enqueue(kind, entry.stream.push(event.data.delta))
              continue
            }

            // session.reasoning.ended / session.text.ended
            const entry = streams.get(key)
            if (entry) {
              enqueue(entry.kind, entry.stream.flush())
              streams.delete(key)
            } else if (event.data.text && !ended.has(key)) {
              // Joined after the part started: speak the complete text once.
              const late = new ThoughtStream(sentenceOptions)
              enqueue(kind, late.push(event.data.text))
              enqueue(kind, late.flush())
            }
            ended.add(key)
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

function streamKey(
  _kind: StreamKind,
  data: { sessionID: string; assistantMessageID: string; ordinal: number },
): string {
  return `${data.sessionID}\u0000${data.assistantMessageID}\u0000${data.ordinal}`
}

function truncate(text: string, max = 80): string {
  const single = text.replace(/\s+/g, " ").trim()
  return single.length <= max ? single : `${single.slice(0, max)}…`
}
