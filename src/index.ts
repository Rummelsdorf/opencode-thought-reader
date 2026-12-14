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
  key: string
  lastUsed: number
}

/**
 * Sentences already claimed for speech in this process, shared by every
 * `setup()` instance. OpenCode runs setup once per location, so several
 * instances can be subscribed to the same event stream at the same time;
 * without this registry each instance would synthesise and play the same
 * sentence and the copies would talk over each other on the speaker.
 *
 * The key is the stream identity plus kind, sentence text and the occurrence
 * of that text within the stream, so a sentence the model legitimately
 * repeats is still spoken every time it occurs.
 */
const claimedSentences = new Set<string>()
const CLAIMED_LIMIT = 16384

function claimSentence(id: string): boolean {
  if (claimedSentences.has(id)) return false
  claimedSentences.add(id)
  while (claimedSentences.size > CLAIMED_LIMIT) {
    const oldest = claimedSentences.values().next().value
    if (oldest === undefined) break
    claimedSentences.delete(oldest)
  }
  return true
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

    // Occurrences of each sentence seen by this instance. Two instances that
    // receive the same stream count identically, so their claim keys match
    // and only the first one to enqueue a sentence is heard.
    const seenSentences = new Map<string, number>()
    const claim = (key: string, kind: StreamKind, sentence: string): boolean => {
      const base = `${key}\u0000${kind}\u0000${sentence}`
      const occurrence = seenSentences.get(base) ?? 0
      seenSentences.set(base, occurrence + 1)
      if (seenSentences.size > CLAIMED_LIMIT) {
        const oldest = seenSentences.keys().next().value
        if (oldest !== undefined) seenSentences.delete(oldest)
      }
      return claimSentence(`${base}\u0000${occurrence}`)
    }

    const enqueue = (kind: StreamKind, sentences: string[], key: string): void => {
      for (const sentence of sentences) {
        if (!claim(key, kind, sentence)) {
          log.debug(`skip duplicate ${kind}: "${truncate(sentence)}"`)
          continue
        }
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
        enqueue(entry.kind, entry.stream.flush(), entry.key)
        streams.delete(key)
      }
      ended.clear()
    }

    const ownLocation = {
      directory: ctx.location?.directory,
      workspaceID: ctx.location?.workspaceID,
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
            // Setup runs once per location and every instance may receive
            // every event. Only speak for this instance's own location;
            // events without a location cannot be attributed and are kept.
            if (!eventBelongsToLocation(event, ownLocation)) continue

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
              if (existing) enqueue(existing.kind, existing.stream.flush(), existing.key)
              ended.delete(key)
              streams.set(key, {
                stream: new ThoughtStream(sentenceOptions),
                kind,
                key,
                lastUsed: now,
              })
              continue
            }

            if (event.type === "session.reasoning.delta" || event.type === "session.text.delta") {
              let entry = streams.get(key)
              if (!entry) {
                ended.delete(key)
                entry = { stream: new ThoughtStream(sentenceOptions), kind, key, lastUsed: now }
                streams.set(key, entry)
              }
              entry.lastUsed = now
              enqueue(kind, entry.stream.push(event.data.delta), key)
              continue
            }

            // session.reasoning.ended / session.text.ended
            const entry = streams.get(key)
            if (entry) {
              enqueue(entry.kind, entry.stream.flush(), entry.key)
              streams.delete(key)
            } else if (event.data.text && !ended.has(key)) {
              // Joined after the part started: speak the complete text once.
              const late = new ThoughtStream(sentenceOptions)
              enqueue(kind, late.push(event.data.text), key)
              enqueue(kind, late.flush(), key)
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

/**
 * True when an event belongs to this setup instance's location. Events that
 * carry no location, or instances whose location is unknown, always pass so
 * speech is never lost just because a host omits the field.
 */
function eventBelongsToLocation(
  event: unknown,
  own: { directory?: string; workspaceID?: string },
): boolean {
  const location = (event as { location?: { directory?: unknown; workspaceID?: unknown } } | null)
    ?.location
  if (!location || typeof location !== "object") return true
  if (
    typeof location.directory === "string" &&
    own.directory &&
    normalizeDirectory(location.directory) !== normalizeDirectory(own.directory)
  ) {
    return false
  }
  if (
    typeof location.workspaceID === "string" &&
    own.workspaceID &&
    location.workspaceID !== own.workspaceID
  ) {
    return false
  }
  return true
}

function normalizeDirectory(directory: string): string {
  return directory.replace(/\/+$/, "") || "/"
}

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
