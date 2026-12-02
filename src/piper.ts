import { spawn, type ChildProcess } from "node:child_process"
import { mkdir, unlink } from "node:fs/promises"
import path from "node:path"

export interface PiperOptions {
  /** Piper executable. */
  bin: string
  /** Path to the ONNX voice model. */
  model: string
  /** Optional path to the model `.onnx.json`. */
  modelConfig?: string
  /** `--volume` multiplier. */
  volume: number
  /** `--sentence-silence` in seconds. */
  sentenceSilence: number
  /** Kill a stuck synthesis after this many milliseconds. */
  timeoutMs: number
  /** Directory for temporary WAV files. */
  tempDir: string
}

/**
 * Runs the local Piper CLI for one sentence at a time and returns the WAV path.
 * Piper accepts text on stdin and writes a complete WAV file, which is the most
 * reliable interface for the small sentences produced by the splitter.
 */
export class PiperSynthesizer {
  private counter = 0
  private readonly children = new Set<ChildProcess>()
  private volume: number

  constructor(private readonly options: PiperOptions) {
    this.volume = options.volume
  }

  /** Change the volume used for subsequent syntheses. */
  setVolume(volume: number): void {
    this.volume = Math.min(4, Math.max(0, volume))
  }

  async synthesize(text: string, lengthScale: number): Promise<string> {
    await mkdir(this.options.tempDir, { recursive: true })

    const output = path.join(
      this.options.tempDir,
      `thought-${process.pid}-${Date.now()}-${this.counter++}.wav`,
    )

    const args = [
      "-m",
      this.options.model,
      "-f",
      output,
      "--length-scale",
      clampLengthScale(lengthScale).toFixed(3),
      "--volume",
      String(this.volume),
      "--sentence-silence",
      String(this.options.sentenceSilence),
    ]
    if (this.options.modelConfig) args.push("-c", this.options.modelConfig)

    let child: ChildProcess
    try {
      child = spawn(this.options.bin, args, { stdio: ["pipe", "ignore", "pipe"] })
    } catch (error) {
      throw new Error(`could not start piper (${this.options.bin}): ${errorMessage(error)}`)
    }

    this.children.add(child)

    let stderr = ""
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderr.length < 8192) stderr += chunk.toString("utf8")
    })
    child.stdin?.on("error", () => undefined)

    const result = new Promise<void>((resolve, reject) => {
      let settled = false
      const finish = (error?: Error): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        this.children.delete(child)
        if (error) reject(error)
        else resolve()
      }

      const timer = setTimeout(() => {
        try {
          child.kill("SIGKILL")
        } catch {
          // Ignore a race with normal process exit.
        }
        finish(new Error(`piper timed out after ${this.options.timeoutMs}ms`))
      }, this.options.timeoutMs)

      child.once("error", (error) => {
        finish(new Error(`could not run piper (${this.options.bin}): ${error.message}`))
      })
      child.once("close", (code, signal) => {
        if (code === 0) {
          finish()
        } else {
          const reason = signal ? `signal ${signal}` : `exit code ${code ?? "unknown"}`
          finish(new Error(`piper failed (${reason})${stderr ? `: ${stderr.trim()}` : ""}`))
        }
      })
    })

    child.stdin?.end(text.endsWith("\n") ? text : `${text}\n`)

    try {
      await result
      return output
    } catch (error) {
      await this.remove(output)
      throw error
    }
  }

  /** Delete a temporary WAV file, ignoring missing files. */
  async remove(file: string): Promise<void> {
    try {
      await unlink(file)
    } catch {
      // Already gone or never written.
    }
  }

  /** Kill all running Piper processes (used during plugin unload). */
  killAll(): void {
    for (const child of this.children) {
      try {
        child.kill("SIGKILL")
      } catch {
        // Ignore.
      }
    }
    this.children.clear()
  }
}

function clampLengthScale(value: number): number {
  if (!Number.isFinite(value)) return 1
  return Math.min(2, Math.max(0.3, value))
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
