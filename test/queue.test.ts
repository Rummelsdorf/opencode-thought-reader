import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { SpeechQueue, type SpeechEngine, type QueueOptions } from "../src/queue"

interface Recorded {
  text: string
  lengthScale: number
}

class RecordingEngine implements SpeechEngine {
  readonly synthesized: Recorded[] = []
  readonly played: string[] = []
  readonly cleaned: string[] = []
  isMuted?: () => boolean
  private gate?: Promise<void>
  private blocked = false

  constructor(gate?: Promise<void>) {
    this.gate = gate
  }

  async synthesize(text: string, lengthScale: number): Promise<string> {
    this.synthesized.push({ text, lengthScale })
    if (this.gate && !this.blocked) {
      this.blocked = true
      await this.gate
    }
    return `wav:${text}`
  }

  async play(wav: string): Promise<void> {
    this.played.push(wav)
  }

  cleanup(wav: string): void {
    this.cleaned.push(wav)
  }
}

const baseOptions: QueueOptions = {
  baseLengthScale: 0.9,
  fastLengthScale: 0.5,
  bufferLow: 1,
  bufferHigh: 4,
  maxQueue: 64,
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

describe("SpeechQueue", () => {
  it("maps buffer depth to a faster length scale", () => {
    const queue = new SpeechQueue(baseOptions, new RecordingEngine())

    assert.equal(queue.lengthScaleFor(0), 0.9)
    assert.equal(queue.lengthScaleFor(1), 0.9)
    assert.equal(queue.lengthScaleFor(4), 0.5)
    assert.equal(queue.lengthScaleFor(9), 0.5)

    const middle = queue.lengthScaleFor(2)
    assert.ok(middle < 0.9)
    assert.ok(middle > 0.5)

    assert.ok(queue.lengthScaleFor(3) < middle)
  })

  it("processes sentences in order", async () => {
    const engine = new RecordingEngine()
    const queue = new SpeechQueue(baseOptions, engine)

    queue.enqueue("One.")
    queue.enqueue("Two.")
    queue.enqueue("Three.")
    await queue.idle()

    assert.deepEqual(engine.played, ["wav:One.", "wav:Two.", "wav:Three."])
    assert.deepEqual(engine.cleaned, engine.played)
    assert.equal(queue.depth, 0)
  })

  it("speeds up while the buffer is full", async () => {
    const gate = deferred()
    const engine = new RecordingEngine(gate.promise)
    const queue = new SpeechQueue(baseOptions, engine)

    queue.enqueue("A.")
    // The first synthesis is blocked, so these all accumulate.
    for (const text of ["B.", "C.", "D.", "E.", "F."]) queue.enqueue(text)
    gate.resolve()
    await queue.idle()

    assert.equal(engine.synthesized[0]?.text, "A.")
    assert.equal(engine.synthesized[0]?.lengthScale, 0.9)
    assert.equal(engine.synthesized[1]?.text, "B.")
    // When B is taken, the buffer still holds C, D, E and F.
    assert.equal(engine.synthesized[1]?.lengthScale, 0.5)
    assert.equal(engine.played.length, 6)
  })

  it("keeps an explicit length scale fixed regardless of buffer depth", async () => {
    const gate = deferred()
    const engine = new RecordingEngine(gate.promise)
    const queue = new SpeechQueue(baseOptions, engine)

    queue.enqueue("Thought A.")
    for (const text of ["Thought B.", "Thought C."]) queue.enqueue(text)
    queue.enqueue("Answer A.", { lengthScale: 1 })
    queue.enqueue("Answer B.", { lengthScale: 1 })
    queue.enqueue("Thought D.")
    gate.resolve()
    await queue.idle()

    const speeds = new Map(engine.synthesized.map((entry) => [entry.text, entry.lengthScale]))
    assert.equal(speeds.get("Thought A."), 0.9)
    assert.equal(speeds.get("Thought B."), 0.5, "buffered thoughts still accelerate")
    assert.equal(speeds.get("Answer A."), 1, "answers keep the normal speed")
    assert.equal(speeds.get("Answer B."), 1)
    assert.equal(speeds.get("Thought D."), 0.9)
    assert.deepEqual(
      engine.played,
      ["wav:Thought A.", "wav:Thought B.", "wav:Thought C.", "wav:Answer A.", "wav:Answer B.", "wav:Thought D."],
      "arrival order is preserved across speed profiles",
    )
  })

  it("drops the oldest sentences when the buffer overflows", async () => {
    const gate = deferred()
    const engine = new RecordingEngine(gate.promise)
    const dropped: string[] = []
    const queue = new SpeechQueue(
      { ...baseOptions, maxQueue: 3, onDrop: (text) => dropped.push(text) },
      engine,
    )

    queue.enqueue("A.")
    for (const text of ["B.", "C.", "D.", "E."]) queue.enqueue(text)

    assert.deepEqual(dropped, ["B."])
    assert.equal(queue.depth, 3)

    gate.resolve()
    await queue.idle()
    assert.equal(engine.played.length, 4)
  })

  it("clears pending sentences but keeps the current one", async () => {
    const gate = deferred()
    const engine = new RecordingEngine(gate.promise)
    const queue = new SpeechQueue(baseOptions, engine)

    queue.enqueue("A.")
    queue.enqueue("B.")
    queue.enqueue("C.")
    assert.equal(queue.depth, 2)
    assert.equal(queue.clear(), 2)
    assert.equal(queue.depth, 0)

    gate.resolve()
    await queue.idle()
    assert.deepEqual(engine.played, ["wav:A."])
  })

  it("skips synthesis and playback while muted", async () => {
    let muted = true
    const engine = new RecordingEngine()
    engine.isMuted = () => muted
    const queue = new SpeechQueue(baseOptions, engine)

    queue.enqueue("One.")
    queue.enqueue("Two.")
    await queue.idle()

    assert.deepEqual(engine.synthesized, [])
    assert.deepEqual(engine.played, [])

    muted = false
    queue.enqueue("Three.")
    await queue.idle()

    assert.deepEqual(engine.played, ["wav:Three."])
  })

  it("drops an in-flight synthesis when muted during playback", async () => {
    let muted = false
    const playGate = deferred()
    let firstPlay = true
    const played: string[] = []
    const cleaned: string[] = []
    const engine: SpeechEngine = {
      async synthesize(text) {
        return `wav:${text}`
      },
      async play(wav) {
        played.push(wav)
        if (firstPlay) {
          firstPlay = false
          await playGate.promise
        }
      },
      cleanup(wav) {
        cleaned.push(wav)
      },
      isMuted: () => muted,
    }
    const queue = new SpeechQueue(baseOptions, engine)

    queue.enqueue("A.")
    queue.enqueue("B.")
    // Let A start playing while B is synthesised ahead of time.
    await new Promise((resolve) => setTimeout(resolve, 0))

    muted = true
    playGate.resolve()
    await queue.idle()

    assert.deepEqual(played, ["wav:A."], "the pre-synthesised B is not played while muted")
    assert.ok(cleaned.includes("wav:B."), "the discarded WAV file is cleaned up")
    assert.equal(queue.depth, 0)

    muted = false
    queue.enqueue("C.")
    await queue.idle()
    assert.deepEqual(played, ["wav:A.", "wav:C."], "speech resumes with the correct sentence")
  })

  it("reports errors without stopping the queue", async () => {
    const errors: string[] = []
    const engine: SpeechEngine = {
      async synthesize(text) {
        if (text === "Bad.") throw new Error("synthesis failed")
        return `wav:${text}`
      },
      async play() {},
      cleanup() {},
    }
    const queue = new SpeechQueue(
      { ...baseOptions, onError: (error) => errors.push(String(error)) },
      engine,
    )

    queue.enqueue("Bad.")
    queue.enqueue("Good.")
    await queue.idle()

    assert.equal(errors.length, 1)
    assert.match(errors[0]!, /synthesis failed/)
  })
})
