import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

export interface RuntimeState {
  muted: boolean
  volume: number
}

// Resolved per call so tests can point HOME at a temporary directory.
function stateDir(): string {
  return path.join(os.homedir(), ".cache", "opencode-thought-reader")
}

function stateFile(): string {
  return path.join(stateDir(), "state.json")
}

const DEFAULT_STATE: RuntimeState = {
  muted: false,
  volume: 1,
}

export async function readRuntimeState(): Promise<RuntimeState> {
  try {
    const raw = await readFile(stateFile(), "utf8")
    const parsed = JSON.parse(raw) as Partial<RuntimeState>
    return {
      muted: typeof parsed.muted === "boolean" ? parsed.muted : DEFAULT_STATE.muted,
      volume:
        typeof parsed.volume === "number" && Number.isFinite(parsed.volume)
          ? clampVolume(parsed.volume)
          : DEFAULT_STATE.volume,
    }
  } catch {
    return { ...DEFAULT_STATE }
  }
}

export async function writeRuntimeState(state: RuntimeState): Promise<void> {
  await mkdir(stateDir(), { recursive: true })
  // Write and rename so the server never reads a half-written file.
  const temporary = `${stateFile()}.${process.pid}.tmp`
  await writeFile(temporary, JSON.stringify(state), "utf8")
  await rename(temporary, stateFile())
}

export function clampVolume(volume: number): number {
  return Math.min(4, Math.max(0, volume))
}
