import { spawn, type ChildProcess } from "node:child_process"
import { findExecutable } from "./which"

export type PlayerName = "auto" | "pw-play" | "paplay" | "aplay" | "ffplay"

interface PlayerSpec {
  command: string
  args: (file: string) => string[]
}

const PLAYERS: Record<Exclude<PlayerName, "auto">, PlayerSpec> = {
  "pw-play": { command: "pw-play", args: (file) => [file] },
  paplay: { command: "paplay", args: (file) => [file] },
  aplay: { command: "aplay", args: (file) => ["-q", file] },
  ffplay: { command: "ffplay", args: (file) => ["-nodisp", "-autoexit", "-loglevel", "error", file] },
}

const AUTO_ORDER: Array<Exclude<PlayerName, "auto">> = ["pw-play", "paplay", "aplay", "ffplay"]

/**
 * Find an audio player that can play WAV files through PipeWire, PulseAudio or
 * ALSA. Returns an absolute path, or undefined when none is installed.
 */
export function resolvePlayer(preferred: PlayerName = "auto"): string | undefined {
  if (preferred !== "auto") {
    const spec = PLAYERS[preferred]
    return findExecutable(spec.command)
  }
  for (const name of AUTO_ORDER) {
    const executable = findExecutable(PLAYERS[name].command)
    if (executable) return executable
  }
  return undefined
}

/** Play WAV files on the Linux sound system, one at a time. */
export class AudioPlayer {
  private readonly children = new Set<ChildProcess>()
  private readonly spec: PlayerSpec

  constructor(
    command: string,
    private readonly timeoutMs: number,
  ) {
    const executable = command.includes("/") ? command : findExecutable(command)
    if (!executable) throw new Error(`audio player not found: ${command}`)

    const known = Object.values(PLAYERS).find((spec) => executable.endsWith(`/${spec.command}`))
    this.spec = known ?? { command: executable, args: (file) => [file] }
    this.command = executable
  }

  private readonly command: string

  play(file: string): Promise<void> {
    return new Promise((resolve, reject) => {
      let child: ChildProcess
      try {
        child = spawn(this.command, this.spec.args(file), { stdio: "ignore" })
      } catch (error) {
        reject(new Error(`could not start audio player (${this.command}): ${errorMessage(error)}`))
        return
      }

      this.children.add(child)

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
          // Race with normal exit.
        }
        finish(new Error(`audio playback timed out after ${this.timeoutMs}ms`))
      }, this.timeoutMs)

      child.once("error", (error) => {
        finish(new Error(`could not run audio player (${this.command}): ${error.message}`))
      })
      child.once("close", (code, signal) => {
        if (code === 0) {
          finish()
        } else {
          const reason = signal ? `signal ${signal}` : `exit code ${code ?? "unknown"}`
          finish(new Error(`audio player failed (${reason})`))
        }
      })
    })
  }

  /** Kill a running playback (used during plugin unload). */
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

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
