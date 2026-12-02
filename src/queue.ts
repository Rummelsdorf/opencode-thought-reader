/**
 * Sentence buffer with adaptive speaking speed.
 *
 * Sentences are synthesised and played one at a time in arrival order. By
 * default the Piper `length_scale` adapts: when the buffer grows, the voice
 * speaks faster so playback can catch up with the reasoning stream. Sentences
 * enqueued with an explicit `lengthScale` keep that fixed speed, which is used
 * for final answers. The next sentence is synthesised while the current one is
 * playing to hide Piper's start-up cost.
 */

export interface SpeechEngine {
  /** Synthesis text into a WAV file and return its path. */
  synthesize(text: string, lengthScale: number): Promise<string>
  /** Play a WAV file and resolve when playback finished. */
  play(wavPath: string): Promise<void>
  /** Delete a temporary WAV file. */
  cleanup(wavPath: string): Promise<void> | void
  /** Return true to skip synthesis and playback for the current sentence. */
  isMuted?: () => boolean | Promise<boolean>
}

export interface QueueOptions {
  /** `length_scale` used when the buffer is empty (slower, more natural). */
  baseLengthScale: number
  /** `length_scale` used when the buffer is at `bufferHigh` (faster). */
  fastLengthScale: number
  /** Buffer depth where speed-up starts. */
  bufferLow: number
  /** Buffer depth where the fastest speed is reached. */
  bufferHigh: number
  /** Drop the oldest sentences beyond this depth. 0 = unlimited. */
  maxQueue: number
  onError?: (error: unknown, text: string) => void
  onDrop?: (text: string) => void
}

interface Job {
  text: string
  lengthScale: number
}

interface QueueItem {
  text: string
  lengthScale?: number
}

export interface EnqueueOptions {
  /** Fixed Piper length scale. Omit to use the adaptive speed. */
  lengthScale?: number
}

export class SpeechQueue {
  private readonly items: QueueItem[] = []
  private readonly idleResolvers: Array<() => void> = []
  private running = false
  private disposed = false

  constructor(
    private readonly options: QueueOptions,
    private readonly engine: SpeechEngine,
  ) {}

  /** Number of sentences waiting for synthesis/playback. */
  get depth(): number {
    return this.items.length
  }

  get isRunning(): boolean {
    return this.running
  }

  /** Add a sentence to the buffer. Empty strings are ignored. */
  enqueue(text: string, options: EnqueueOptions = {}): void {
    if (this.disposed) return
    const sentence = text.replace(/\s+/g, " ").trim()
    if (!sentence) return

    this.items.push({ text: sentence, lengthScale: options.lengthScale })
    if (this.options.maxQueue > 0) {
      while (this.items.length > this.options.maxQueue) {
        const dropped = this.items.shift()
        if (dropped !== undefined) this.options.onDrop?.(dropped.text)
      }
    }

    void this.pump()
  }

  /**
   * Piper length scale for a given buffer depth. Lower is faster. The mapping
   * is linear between `bufferLow` (base speed) and `bufferHigh` (fast speed).
   */
  lengthScaleFor(depth: number): number {
    const { baseLengthScale, fastLengthScale, bufferLow, bufferHigh } = this.options
    const low = Math.max(0, bufferLow)
    const high = Math.max(low + 1, bufferHigh)
    if (depth <= low) return baseLengthScale

    const progress = Math.min(1, (depth - low) / (high - low))
    return baseLengthScale + (fastLengthScale - baseLengthScale) * progress
  }

  /** Drop all sentences that have not started yet. */
  clear(): number {
    const removed = this.items.length
    this.items.length = 0
    if (!this.running) this.resolveIdle()
    return removed
  }

  /** Resolve once every queued sentence has been processed. */
  idle(): Promise<void> {
    if (!this.running && this.items.length === 0) return Promise.resolve()
    return new Promise((resolve) => this.idleResolvers.push(resolve))
  }

  dispose(): void {
    this.disposed = true
    this.items.length = 0
    this.resolveIdle()
  }

  private takeJob(): Job | undefined {
    const item = this.items.shift()
    if (item === undefined) return undefined
    return {
      text: item.text,
      lengthScale: item.lengthScale ?? this.lengthScaleFor(this.items.length),
    }
  }

  private async pump(): Promise<void> {
    if (this.running || this.disposed) return
    this.running = true

    try {
      let next = this.takeJob()
      let inFlight: Promise<string> | undefined

      while (next !== undefined && !this.disposed) {
        if (this.engine.isMuted && (await this.engine.isMuted())) {
          // Discard a sentence that was synthesised ahead of time. Otherwise
          // its WAV would play later in the wrong position, or leak when the
          // queue empties while muted.
          if (inFlight) {
            const pending = inFlight
            inFlight = undefined
            try {
              await this.engine.cleanup(await pending)
            } catch {
              // A failed synthesis has no file to clean up.
            }
          }
          next = this.takeJob()
          continue
        }

        const job = next
        const wavPromise = inFlight ?? this.engine.synthesize(job.text, job.lengthScale)
        inFlight = undefined

        let wav: string
        try {
          wav = await wavPromise
        } catch (error) {
          this.options.onError?.(error, job.text)
          next = this.takeJob()
          continue
        }

        // Start synthesising the following sentence while this one plays.
        next = this.disposed ? undefined : this.takeJob()
        if (next !== undefined) {
          inFlight = this.engine.synthesize(next.text, next.lengthScale)
          // Do not let an abandoned synthesis become an unhandled rejection.
          inFlight.catch(() => undefined)
        }

        try {
          await this.engine.play(wav)
        } catch (error) {
          this.options.onError?.(error, job.text)
        } finally {
          try {
            await this.engine.cleanup(wav)
          } catch {
            // Cleaning a temp file must never stop the queue.
          }
        }
      }
    } finally {
      this.running = false
      if (!this.disposed && this.items.length > 0) {
        void this.pump()
      } else {
        this.resolveIdle()
      }
    }
  }

  private resolveIdle(): void {
    if (this.running) return
    while (this.idleResolvers.length > 0) {
      this.idleResolvers.shift()?.()
    }
  }
}
