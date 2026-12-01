/**
 * Streaming Markdown cleanup and sentence segmentation.
 *
 * `ThoughtStream` consumes incremental reasoning deltas and yields whole,
 * speakable sentences. Fenced code blocks are dropped, Markdown decorations
 * are removed, and only complete sentences are emitted so that Piper never has
 * to speak a half-finished sentence.
 */

export interface SentenceOptions {
  /** Force a cut for otherwise endless sentences. */
  maxSentenceChars: number
  /** Ignore fragments shorter than this many characters. */
  minSentenceChars: number
}

export const DEFAULT_SENTENCE_OPTIONS: SentenceOptions = {
  maxSentenceChars: 420,
  minSentenceChars: 2,
}

const FENCE_START = /^\s{0,3}(`{3,}|~{3,})/
const HORIZONTAL_RULE = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/
const TABLE_SEPARATOR = /^\s*\|?[\s:|-]+\|[\s:|-]*$/

const ABBREVIATIONS = new Set([
  // English
  "mr",
  "mrs",
  "ms",
  "dr",
  "prof",
  "sr",
  "jr",
  "st",
  "vs",
  "etc",
  "e.g",
  "i.e",
  "cf",
  "al",
  "fig",
  "inc",
  "ltd",
  "co",
  "dept",
  "approx",
  "no",
  "nos",
  "vol",
  "pp",
  "p",
  "e.g",
  "u.s",
  "u.k",
  // German
  "z.b",
  "d.h",
  "u.a",
  "bzw",
  "usw",
  "ggf",
  "vgl",
  "sog",
  "nr",
  "abs",
  "art",
  "kap",
  "tel",
  "evtl",
  "inkl",
  "exkl",
  "ca",
  "max",
  "min",
  "std",
  "mio",
  "mrd",
])

const LETTER_OR_NUMBER = /[\p{L}\p{N}]/u

/** Remove Markdown syntax and fenced code blocks from a complete string. */
export function cleanMarkdown(text: string): string {
  const lines = text.split(/\r?\n/)
  const output: string[] = []
  let fence: string | null = null

  for (const line of lines) {
    const match = FENCE_START.exec(line)
    if (fence !== null) {
      if (match && match[1]![0] === fence) fence = null
      continue
    }
    if (match) {
      fence = match[1]![0]!
      continue
    }
    const cleaned = cleanLine(line)
    if (cleaned) output.push(cleaned)
  }

  return collapse(output.join(" "))
}

/** Split a complete string into speakable sentences. */
export function splitSentences(text: string, options: Partial<SentenceOptions> = {}): string[] {
  const stream = new ThoughtStream({ ...DEFAULT_SENTENCE_OPTIONS, ...options })
  return [...stream.push(text), ...stream.flush()]
}

/**
 * Stateful splitter. Feed it raw reasoning deltas with `push`, call `flush`
 * when the reasoning part or session ends.
 */
export class ThoughtStream {
  private readonly options: SentenceOptions
  private rawLine = ""
  private pending = ""
  private partialConsumed = 0
  private inFence = false
  private fenceChar: "`" | "~" | null = null

  constructor(options: Partial<SentenceOptions> = {}) {
    this.options = { ...DEFAULT_SENTENCE_OPTIONS, ...options }
  }

  get insideCodeBlock(): boolean {
    return this.inFence
  }

  push(delta: string): string[] {
    const out: string[] = []
    if (!delta) return out

    this.rawLine += delta

    let newline = this.rawLine.indexOf("\n")
    while (newline !== -1) {
      const line = this.rawLine.slice(0, newline)
      this.rawLine = this.rawLine.slice(newline + 1)
      this.consumeCompleteLine(line, out)
      newline = this.rawLine.indexOf("\n")
    }

    this.consumePartialLine(out)
    return out
  }

  flush(): string[] {
    const out: string[] = []

    if (this.rawLine.length > 0) {
      this.consumeCompleteLine(this.rawLine, out)
      this.rawLine = ""
    }
    this.consumePartialLine(out)

    const remainder = collapse(this.pending)
    this.pending = ""
    this.partialConsumed = 0
    this.emit(remainder, out)

    this.inFence = false
    this.fenceChar = null
    return out
  }

  reset(): void {
    this.rawLine = ""
    this.pending = ""
    this.partialConsumed = 0
    this.inFence = false
    this.fenceChar = null
  }

  private consumeCompleteLine(line: string, out: string[]): void {
    const fenceMatch = FENCE_START.exec(line)

    if (this.inFence) {
      if (fenceMatch && fenceMatch[1]![0] === this.fenceChar) {
        this.inFence = false
        this.fenceChar = null
        this.partialConsumed = 0
      }
      return
    }

    if (fenceMatch) {
      this.inFence = true
      this.fenceChar = fenceMatch[1]![0] as "`" | "~"
      this.partialConsumed = 0
      return
    }

    if (line.trim() === "") {
      // A blank line ends a paragraph. Flush any fragment that was waiting
      // for the next line instead of letting it grow indefinitely.
      this.flushPending(out)
      this.partialConsumed = 0
      return
    }

    const cleaned = cleanLine(line)
    if (!cleaned) {
      this.drainPending(out)
      return
    }

    const consumed = Math.min(this.partialConsumed, cleaned.length)
    const rest = cleaned.slice(consumed)
    this.partialConsumed = 0

    if (rest) this.pending = appendText(this.pending, rest)
    this.drainPending(out)
  }

  private consumePartialLine(out: string[]): void {
    if (this.inFence) return
    if (!this.rawLine.trim()) return
    if (this.pending.trim()) return // wait until the completed-line backlog drains
    if (isPartialBlockMarker(this.rawLine)) return
    if (FENCE_START.test(this.rawLine)) return

    const live = safeCleanPartial(this.rawLine)
    if (!live) return
    if (live.length < this.partialConsumed) this.partialConsumed = 0

    let index = this.partialConsumed
    while (index < live.length) {
      const end = findSentenceEnd(live, index)
      if (end < 0) break
      this.emit(live.slice(index, end), out)
      index = end
      while (index < live.length && /\s/.test(live[index]!)) index += 1
    }
    this.partialConsumed = index
  }

  private drainPending(out: string[]): void {
    while (this.pending.length > 0) {
      const end = findSentenceEnd(this.pending, 0)
      if (end < 0) break
      this.emit(this.pending.slice(0, end), out)
      this.pending = this.pending.slice(end).replace(/^\s+/, "")
    }

    while (this.pending.length > this.options.maxSentenceChars) {
      const cut = lastWordBoundary(this.pending, this.options.maxSentenceChars)
      this.emit(this.pending.slice(0, cut), out)
      this.pending = this.pending.slice(cut).replace(/^\s+/, "")
    }
  }

  private flushPending(out: string[]): void {
    if (!this.pending.trim()) {
      this.pending = ""
      return
    }
    this.emit(this.pending, out)
    this.pending = ""
  }

  private emit(fragment: string, out: string[]): void {
    const sentence = collapse(fragment)
    if (sentence.length < this.options.minSentenceChars) return
    if (!LETTER_OR_NUMBER.test(sentence)) return

    let rest = sentence
    while (rest.length > this.options.maxSentenceChars) {
      const cut = lastWordBoundary(rest, this.options.maxSentenceChars)
      const piece = rest.slice(0, cut).trim()
      rest = rest.slice(cut).trim()
      if (piece.length >= this.options.minSentenceChars && LETTER_OR_NUMBER.test(piece)) {
        out.push(piece)
      }
    }
    if (rest.length > 0) out.push(rest)
  }
}

/**
 * Find the end (exclusive) of the next complete sentence at or after `from`.
 * Returns -1 when no boundary is present yet.
 */
export function findSentenceEnd(text: string, from = 0): number {
  for (let i = from; i < text.length; i += 1) {
    const char = text[i]!
    if (char !== "." && char !== "!" && char !== "?" && char !== "…") continue

    let j = i + 1
    while (j < text.length && /[.!?…]/.test(text[j]!)) j += 1

    // Include closing quotes and brackets in the sentence.
    let k = j
    while (k < text.length && /["'”’»)\]}›]/.test(text[k]!)) k += 1

    const after = text[k]
    if (after !== undefined && !/\s/.test(after)) {
      i = j - 1
      continue
    }

    if (text.slice(i, j) === "." && isAbbreviation(text, i)) {
      i = j - 1
      continue
    }

    return k
  }
  return -1
}

function isAbbreviation(text: string, dotIndex: number): boolean {
  const before = text.slice(0, dotIndex)
  const match = /([A-Za-zÀ-ÖØ-öø-ÿ][A-Za-zÀ-ÖØ-öø-ÿ.]*)$/.exec(before)
  if (!match) return false
  const token = match[1]!
  const lower = token.toLowerCase()

  if (ABBREVIATIONS.has(lower)) return true
  // Single-letter initials such as "J." should not end a sentence.
  if (token.length === 1 && token === token.toUpperCase()) return true
  return false
}

/** Remove inline Markdown from a single line and its block prefix. */
function cleanLine(line: string): string {
  let text = line.replace(/\r$/, "")

  if (HORIZONTAL_RULE.test(text)) return ""
  if (TABLE_SEPARATOR.test(text) && text.includes("-")) return ""

  text = text.replace(/^\s{0,3}(?:>\s?)+/, "")
  text = text.replace(/^\s{0,3}#{1,6}\s+/, "")
  text = text.replace(/^\s{0,3}#{1,6}\s*$/, "")
  text = text.replace(/^\s{0,3}(?:[-*+]|\d{1,3}[.)])\s+/, "")
  text = text.replace(/^\s*\[[ xX]\]\s+/, "")
  text = text.replace(/^\s*\|/, "").replace(/\|\s*$/, "")
  text = text.replace(/\s*\|\s*/g, " ")

  return stripInline(text)
}

/** Remove inline Markdown from text that is known to be complete. */
export function stripInline(input: string): string {
  let text = input

  // Images keep their alt text; links keep their label.
  text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
  text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
  text = text.replace(/\[([^\]]+)\]\[[^\]]*\]/g, "$1")
  text = text.replace(/\[\^[^\]]*\]/g, "")

  // Autolinks and HTML tags are not speakable.
  text = text.replace(/<(?:https?:\/\/|mailto:)[^>]*>/gi, " ")
  text = text.replace(/<\/?[a-zA-Z][^>]*>/g, " ")

  // Inline code is code, not prose.
  text = text.replace(/`+[^`\n]*`+/g, " ")

  // Bare URLs are read as noise.
  text = text.replace(/https?:\/\/\S+/gi, " ")

  // Emphasis and strikethrough markers.
  text = text.replace(/\*\*([^*]+)\*\*/g, "$1")
  text = text.replace(/__([^_]+)__/g, "$1")
  text = text.replace(/~~([^~]+)~~/g, "$1")
  text = text.replace(/(?<![\w*])\*([^*\s][^*]*?)\*(?![\w*])/g, "$1")
  text = text.replace(/(?<![\w_])_([^_\s][^_]*?)_(?![\w_])/g, "$1")

  // Remaining marker characters that never belong in speech.
  text = text.replace(/\*+/g, "")
  text = text.replace(/(^|\s)_+(?=\s|$)/g, "$1")

  // Markdown escapes and common HTML entities.
  text = text.replace(/\\([\\`*_{}\[\]()#+\-.!>~|])/g, "$1")
  text = decodeEntities(text)
  text = text.replace(/\u00a0/g, " ").replace(/[\u200b-\u200d\ufeff]/g, "")

  return collapse(text)
}

/** Clean a line that may still be growing. Holds back unstable tails. */
function safeCleanPartial(raw: string): string {
  if (!raw.trim()) return ""

  let text = raw

  // An odd number of backticks means an inline code span is still open.
  let ticks = 0
  for (const char of text) if (char === "`") ticks += 1
  if (ticks % 2 === 1) {
    const last = text.lastIndexOf("`")
    text = text.slice(0, last)
  }

  // Hold back an unfinished link/image label or autolink.
  let depth = 0
  let firstOpen = -1
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i]!
    if (char === "[") {
      if (depth === 0) firstOpen = i
      depth += 1
    } else if (char === "]" && depth > 0) {
      depth -= 1
    }
  }
  if (depth > 0 && firstOpen >= 0) text = text.slice(0, firstOpen)

  const lastOpenTag = text.lastIndexOf("<")
  const lastCloseTag = text.lastIndexOf(">")
  if (lastOpenTag > lastCloseTag) text = text.slice(0, lastOpenTag)

  // A trailing backslash may be the start of an escape sequence.
  if (text.endsWith("\\")) text = text.slice(0, -1)

  // Use the same block-prefix cleanup as complete lines so that list bullets
  // and headings never shift the text that was already emitted.
  return cleanLine(text)
}

/**
 * True while a raw partial line is only a block marker prefix ("#", "```",
 * "1.", "-", ...). Such text is not emitted until we know what it becomes.
 */
function isPartialBlockMarker(raw: string): boolean {
  const text = raw.trimStart()
  if (text === "") return true
  if (/^#{1,6}$/.test(text)) return true
  if (/^[-*+>]$/.test(text)) return true
  if (/^\d{1,3}[.)]?$/.test(text)) return true
  if (/^[`~]{1,2}$/.test(text)) return true
  if (/^[-*_]{1,2}$/.test(text)) return true
  if (/^\[[ xX]?\]?$/.test(text)) return true
  if (/^\|?[\s:|-]*$/.test(text)) return true
  return false
}

function lastWordBoundary(text: string, limit: number): number {
  const slice = text.slice(0, limit)
  const space = slice.lastIndexOf(" ")
  return space > 0 ? space : limit
}

function appendText(current: string, addition: string): string {
  if (!current) return addition
  if (!addition) return current
  return `${current} ${addition}`
}

function decodeEntities(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&hellip;/g, "…")
    .replace(/&mdash;/g, "—")
    .replace(/&ndash;/g, "–")
}

function collapse(text: string): string {
  return text.replace(/\s+/g, " ").trim()
}
