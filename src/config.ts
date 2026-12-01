import { existsSync, readdirSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { findExecutable, userBinDir } from "./which"

export type PlayerName = "auto" | "pw-play" | "paplay" | "aplay" | "ffplay"

export interface ThoughtReaderConfig {
  /** Master switch. */
  enabled: boolean
  /** Piper executable (name or absolute path). */
  piperBin: string
  /** Piper ONNX voice model. */
  model: string
  /** Optional Piper model config (`.onnx.json`). */
  modelConfig?: string
  /** Audio player to use, or `auto` to detect one. */
  player: PlayerName
  /** Piper `--volume` multiplier. */
  volume: number
  /** Seconds of silence Piper inserts after each sentence. */
  sentenceSilence: number
  /** Read assistant answers (`session.text.*`) in addition to reasoning. */
  readAnswers: boolean
  /**
   * Piper `--length-scale` for answers. 1.0 is the voice's natural speed.
   * Answers are always spoken at this fixed speed.
   */
  answerLengthScale: number
  /**
   * Piper `--length-scale` with an empty queue. Lower values speak faster.
   * 1.0 is the voice's natural speed.
   */
  baseLengthScale: number
  /** `--length-scale` reached when the queue is at `bufferHigh`. */
  fastLengthScale: number
  /** Queue depth at which speed starts increasing. */
  bufferLow: number
  /** Queue depth at which the fastest speed is reached. */
  bufferHigh: number
  /** Force a cut for otherwise endless sentences. */
  maxSentenceChars: number
  /** Ignore "sentences" shorter than this. */
  minSentenceChars: number
  /** Drop the oldest queued sentences beyond this depth (0 = unlimited). */
  maxQueue: number
  /** Kill a Piper synthesis after this many milliseconds. */
  synthesisTimeoutMs: number
  /** Kill a playback process after this many milliseconds. */
  playbackTimeoutMs: number
  /** Directory for temporary WAV files. */
  tempDir: string
  /** Append diagnostics to this file. */
  logFile?: string
  /** Print diagnostics to stderr. */
  debug: boolean
}

export interface ConfigResult {
  config: ThoughtReaderConfig
  warnings: string[]
}

const ENV_PREFIX = "OPENCODE_THOUGHT_READER_"

const DEFAULT_MODEL_DIRS = [
  path.join(os.homedir(), "models"),
  path.join(os.homedir(), "projects", "voice-assistant", "voices"),
  path.join(os.homedir(), "projects", "read_aloud_test", "voices"),
  path.join(os.homedir(), ".local", "share", "piper"),
  path.join(os.homedir(), ".config", "piper"),
  "/usr/share/piper",
  "/usr/local/share/piper",
]

const PREFERRED_MODEL_FRAGMENTS = [
  "en_US-lessac-medium",
  "en_US-lessac",
  "en_US-amy-medium",
  "en_US-amy",
  "en_US",
  "de_DE-thorsten-medium",
  "de_DE-thorsten",
]

export function defaults(): ThoughtReaderConfig {
  return {
    enabled: true,
    piperBin: process.env[`${ENV_PREFIX}PIPER_BIN`] ?? "piper",
    model: "",
    modelConfig: undefined,
    player: "auto",
    volume: 1,
    sentenceSilence: 0.08,
    readAnswers: true,
    answerLengthScale: 1,
    baseLengthScale: 0.92,
    fastLengthScale: 0.62,
    bufferLow: 1,
    bufferHigh: 8,
    maxSentenceChars: 420,
    minSentenceChars: 2,
    maxQueue: 64,
    synthesisTimeoutMs: 30_000,
    playbackTimeoutMs: 120_000,
    tempDir: path.join(os.tmpdir(), "opencode-thought-reader"),
    logFile: undefined,
    debug: false,
  }
}

/**
 * Merge defaults, environment variables and plugin options into a config.
 * Plugin options win over environment variables, which win over defaults.
 */
export function loadConfig(options: Record<string, unknown> = {}): ConfigResult {
  const warnings: string[] = []
  const config = defaults()

  config.enabled = readBool(config.enabled, options.enabled, "enabled")
  config.volume = readNumber(config.volume, options.volume, "volume", warnings, { min: 0, max: 4 })
  config.sentenceSilence = readNumber(
    config.sentenceSilence,
    options.sentenceSilence,
    "sentenceSilence",
    warnings,
    { min: 0, max: 5 },
  )
  config.readAnswers = readBool(config.readAnswers, options.readAnswers, "readAnswers")
  config.answerLengthScale = readNumber(
    config.answerLengthScale,
    options.answerLengthScale,
    "answerLengthScale",
    warnings,
    { min: 0.3, max: 2 },
  )
  config.baseLengthScale = readNumber(
    config.baseLengthScale,
    options.baseLengthScale,
    "baseLengthScale",
    warnings,
    { min: 0.3, max: 2 },
  )
  config.fastLengthScale = readNumber(
    config.fastLengthScale,
    options.fastLengthScale,
    "fastLengthScale",
    warnings,
    { min: 0.3, max: 2 },
  )
  config.bufferLow = readNumber(config.bufferLow, options.bufferLow, "bufferLow", warnings, { min: 0, max: 1000 })
  config.bufferHigh = readNumber(config.bufferHigh, options.bufferHigh, "bufferHigh", warnings, {
    min: 1,
    max: 1000,
  })
  config.maxSentenceChars = readNumber(
    config.maxSentenceChars,
    options.maxSentenceChars,
    "maxSentenceChars",
    warnings,
    { min: 40, max: 5000 },
  )
  config.minSentenceChars = readNumber(
    config.minSentenceChars,
    options.minSentenceChars,
    "minSentenceChars",
    warnings,
    { min: 1, max: 100 },
  )
  config.maxQueue = readNumber(config.maxQueue, options.maxQueue, "maxQueue", warnings, { min: 0, max: 100_000 })
  config.synthesisTimeoutMs = readNumber(
    config.synthesisTimeoutMs,
    options.synthesisTimeoutMs,
    "synthesisTimeoutMs",
    warnings,
    { min: 1_000, max: 600_000 },
  )
  config.playbackTimeoutMs = readNumber(
    config.playbackTimeoutMs,
    options.playbackTimeoutMs,
    "playbackTimeoutMs",
    warnings,
    { min: 1_000, max: 3_600_000 },
  )
  config.debug = readBool(config.debug, options.debug, "debug")

  if (config.bufferHigh <= config.bufferLow) {
    warnings.push(
      `bufferHigh (${config.bufferHigh}) must be greater than bufferLow (${config.bufferLow}); using ${config.bufferLow + 1}`,
    )
    config.bufferHigh = config.bufferLow + 1
  }
  if (config.fastLengthScale > config.baseLengthScale) {
    warnings.push(
      `fastLengthScale (${config.fastLengthScale}) is slower than baseLengthScale (${config.baseLengthScale}); swapping`,
    )
    const swap = config.fastLengthScale
    config.fastLengthScale = config.baseLengthScale
    config.baseLengthScale = swap
  }

  config.piperBin = readString(config.piperBin, options.piperBin, "piperBin")
  config.tempDir = readString(config.tempDir, options.tempDir, "tempDir")
  config.modelConfig = readOptionalString(options.modelConfig, "modelConfig", warnings)
  config.logFile = readOptionalString(options.logFile, "logFile", warnings)

  const configuredModel = readString("", options.model, "model") || process.env[`${ENV_PREFIX}MODEL`] || ""
  config.model = resolveModel(configuredModel, warnings)

  config.player = readPlayer(options.player, warnings)

  // Resolve piper once so a bad path fails loudly at setup instead of per sentence.
  const piper = findExecutable(config.piperBin, [userBinDir()])
  if (!piper) {
    warnings.push(`piper executable not found: ${config.piperBin}`)
  } else {
    config.piperBin = piper
  }

  return { config, warnings }
}

function resolveModel(configured: string, warnings: string[]): string {
  if (configured) {
    if (existsSync(configured)) return configured
    // A bare model name is resolved next to a known model directory.
    for (const dir of modelDirs()) {
      const candidate = path.join(dir, configured)
      if (existsSync(candidate)) return candidate
      const withExt = path.join(dir, `${configured}.onnx`)
      if (existsSync(withExt)) return withExt
    }
    warnings.push(`configured model does not exist: ${configured}`)
    return configured
  }

  const discovered = discoverModel()
  if (!discovered) {
    warnings.push(
      "no Piper model found; set OPENCODE_THOUGHT_READER_MODEL or the `model` plugin option",
    )
    return ""
  }
  return discovered
}

function modelDirs(): string[] {
  const dirs = [process.env.PIPER_MODEL_DIR, ...DEFAULT_MODEL_DIRS]
  return dirs.filter((dir): dir is string => Boolean(dir))
}

/** Find an ONNX voice model in the usual Piper locations. */
export function discoverModel(): string | undefined {
  const found: string[] = []
  for (const dir of modelDirs()) {
    collectModels(dir, 3, found)
  }
  if (found.length === 0) return undefined

  for (const fragment of PREFERRED_MODEL_FRAGMENTS) {
    const match = found.find((file) => path.basename(file).includes(fragment))
    if (match) return match
  }
  return found[0]
}

function collectModels(dir: string, depth: number, out: string[]): void {
  if (depth < 0) return
  let entries: import("node:fs").Dirent[]
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }

  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      collectModels(full, depth - 1, out)
    } else if (entry.isFile() && entry.name.endsWith(".onnx") && !entry.name.endsWith(".onnx.json")) {
      out.push(full)
    }
  }
}

function readPlayer(value: unknown, warnings: string[]): PlayerName {
  const allowed: PlayerName[] = ["auto", "pw-play", "paplay", "aplay", "ffplay"]
  const env = process.env[`${ENV_PREFIX}PLAYER`]
  const raw = typeof value === "string" ? value : env
  if (!raw) return "auto"
  if ((allowed as string[]).includes(raw)) return raw as PlayerName
  warnings.push(`unknown player "${raw}", falling back to auto`)
  return "auto"
}

function readBool(fallback: boolean, value: unknown, key: string): boolean {
  const env = process.env[`${ENV_PREFIX}${envKey(key)}`]
  if (typeof value === "boolean") return value
  if (typeof value === "string") return value.toLowerCase() === "true"
  if (env !== undefined) return env.toLowerCase() === "true"
  return fallback
}

function readString(fallback: string, value: unknown, key: string): string {
  const env = process.env[`${ENV_PREFIX}${envKey(key)}`]
  if (typeof value === "string" && value.length > 0) return value
  if (env) return env
  return fallback
}

function readOptionalString(value: unknown, key: string, warnings: string[]): string | undefined {
  const env = process.env[`${ENV_PREFIX}${envKey(key)}`]
  const raw = typeof value === "string" ? value : env
  if (raw === undefined || raw === "") return undefined
  if (typeof raw !== "string") {
    warnings.push(`${key} must be a string`)
    return undefined
  }
  return raw
}

function readNumber(
  fallback: number,
  value: unknown,
  key: string,
  warnings: string[],
  bounds: { min?: number; max?: number } = {},
): number {
  const env = process.env[`${ENV_PREFIX}${envKey(key)}`]
  const candidate = value !== undefined ? value : env
  if (candidate === undefined) return fallback
  const number = typeof candidate === "number" ? candidate : Number(candidate)
  if (!Number.isFinite(number)) {
    warnings.push(`${key} is not a number: ${String(candidate)}`)
    return fallback
  }
  if (bounds.min !== undefined && number < bounds.min) {
    warnings.push(`${key} (${number}) is below ${bounds.min}`)
    return bounds.min
  }
  if (bounds.max !== undefined && number > bounds.max) {
    warnings.push(`${key} (${number}) is above ${bounds.max}`)
    return bounds.max
  }
  return number
}

function envKey(key: string): string {
  return key.replace(/[A-Z]/g, (char) => `_${char}`).toUpperCase()
}
