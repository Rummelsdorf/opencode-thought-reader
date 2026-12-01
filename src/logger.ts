import { appendFile, mkdir } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

export type LogLevel = "debug" | "info" | "warn" | "error"

export interface LoggerOptions {
  /** Emit debug/info messages to stderr. */
  debug?: boolean
  /** Append every message to this file. */
  file?: string
}

const PREFIX = "[thought-reader]"

/**
 * Small logger that never throws. When a log file is configured messages are
 * appended there; otherwise debug/info are dropped unless `debug` is set.
 */
export class Logger {
  private readonly debugEnabled: boolean
  private readonly file?: string

  constructor(options: LoggerOptions = {}) {
    this.debugEnabled = options.debug === true
    this.file = options.file
  }

  debug(message: string, detail?: unknown): void {
    if (!this.debugEnabled && !this.file) return
    this.write("debug", message, detail)
  }

  info(message: string, detail?: unknown): void {
    if (!this.debugEnabled && !this.file) return
    this.write("info", message, detail)
  }

  warn(message: string, detail?: unknown): void {
    this.write("warn", message, detail)
  }

  error(message: string, detail?: unknown): void {
    this.write("error", message, detail)
  }

  private write(level: LogLevel, message: string, detail?: unknown): void {
    const suffix = detail === undefined ? "" : ` ${formatDetail(detail)}`
    const line = `${new Date().toISOString()} ${level.toUpperCase()} ${message}${suffix}`

    if (level === "error" || level === "warn" || this.debugEnabled) {
      console.error(`${PREFIX} ${line}`)
    }

    if (this.file) {
      const file = this.file
      void mkdir(path.dirname(file), { recursive: true })
        .then(() => appendFile(file, `${line}\n`, "utf8"))
        .catch(() => undefined)
    }
  }
}

function formatDetail(detail: unknown): string {
  if (detail instanceof Error) return `${detail.name}: ${detail.message}`
  if (typeof detail === "string") return detail
  try {
    return JSON.stringify(detail)
  } catch {
    return String(detail)
  }
}

/** Default log location used by the README and config. */
export function defaultLogFile(): string {
  return path.join(os.homedir(), ".local", "share", "opencode-thought-reader", "thought-reader.log")
}
