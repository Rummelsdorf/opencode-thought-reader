import { accessSync, constants } from "node:fs"
import os from "node:os"
import path from "node:path"

/**
 * Return the absolute path of an executable, or undefined when it cannot be
 * found. `name` may be a plain command name (looked up in PATH) or a path.
 */
export function findExecutable(
  name: string,
  extraDirs: readonly string[] = [],
): string | undefined {
  if (name.includes(path.sep)) return isExecutable(name) ? name : undefined

  const dirs = [
    ...(process.env.PATH ?? "").split(path.delimiter),
    ...extraDirs,
    path.join(os.homedir(), ".local", "bin"),
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
  ]

  for (const dir of dirs) {
    if (!dir) continue
    const candidate = path.join(dir, name)
    if (isExecutable(candidate)) return candidate
  }
  return undefined
}

function isExecutable(file: string): boolean {
  try {
    accessSync(file, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/** Directory that holds the current user's binaries. */
export function userBinDir(): string {
  return path.join(os.homedir(), ".local", "bin")
}
