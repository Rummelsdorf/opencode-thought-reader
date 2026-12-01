import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { ThoughtStream, cleanMarkdown, splitSentences } from "../src/sentence"

describe("sentence splitting", () => {
  it("splits plain text into sentences", () => {
    assert.deepEqual(splitSentences("Hello world. This is a test! Are you there?"), [
      "Hello world.",
      "This is a test!",
      "Are you there?",
    ])
  })

  it("keeps abbreviations together", () => {
    assert.deepEqual(splitSentences("Dr. Smith arrived. Then he left."), [
      "Dr. Smith arrived.",
      "Then he left.",
    ])
  })

  it("does not split decimal numbers", () => {
    assert.deepEqual(splitSentences("Pi is 3.14 exactly. Yes."), ["Pi is 3.14 exactly.", "Yes."])
  })

  it("treats ellipses as a single boundary", () => {
    assert.deepEqual(splitSentences("Wait... What? Ok."), ["Wait...", "What?", "Ok."])
  })

  it("strips Markdown decorations", () => {
    const text = "# Title\n\nThis is **bold**, _italic_ and a [link](https://example.com).\n- a list item"
    assert.equal(
      cleanMarkdown(text),
      "Title This is bold, italic and a link. a list item",
    )
  })

  it("drops fenced code blocks", () => {
    const text = "Before.\n```js\nconst x = 1\n```\nAfter."
    assert.deepEqual(splitSentences(text), ["Before.", "After."])
  })

  it("drops inline code", () => {
    assert.deepEqual(splitSentences("Use `session.reasoning.delta` now. Done."), ["Use now.", "Done."])
  })

  it("drops bare URLs", () => {
    assert.deepEqual(splitSentences("See https://example.com/docs for details. Then continue."), [
      "See for details.",
      "Then continue.",
    ])
  })

  it("streams sentences from deltas", () => {
    const stream = new ThoughtStream()
    const out: string[] = []
    out.push(...stream.push("The model is "))
    out.push(...stream.push("thinking about the pro"))
    out.push(...stream.push("blem. It will "))
    out.push(...stream.push("answer next."))
    out.push(...stream.flush())
    assert.deepEqual(out, ["The model is thinking about the problem.", "It will answer next."])
  })

  it("does not speak a code block split across deltas", () => {
    const stream = new ThoughtStream()
    const out: string[] = []
    out.push(...stream.push("Before.\n``"))
    out.push(...stream.push("`js\nconst x = 1\n"))
    out.push(...stream.push("```\nAfter."))
    out.push(...stream.flush())
    assert.deepEqual(out, ["Before.", "After."])
  })

  it("removes list markers from streamed bullets", () => {
    const stream = new ThoughtStream()
    const out: string[] = []
    out.push(...stream.push("- Yes! It "))
    out.push(...stream.push("should sound natural...\n"))
    out.push(...stream.flush())
    assert.deepEqual(out, ["Yes!", "It should sound natural..."])
  })

  it("flushes an unfinished fragment", () => {
    const stream = new ThoughtStream()
    assert.deepEqual(stream.push("An incomplete thought"), [])
    assert.deepEqual(stream.flush(), ["An incomplete thought"])
  })

  it("does not emit a partial block marker", () => {
    const stream = new ThoughtStream()
    assert.deepEqual(stream.push("#"), [])
    assert.deepEqual(stream.push(" Heading\n"), [])
    assert.deepEqual(stream.flush(), ["Heading"])
  })

  it("forces very long fragments to be cut", () => {
    const stream = new ThoughtStream({ maxSentenceChars: 40, minSentenceChars: 1 })
    const words = Array.from({ length: 30 }, (_, index) => `word${index}`).join(" ")
    const sentences = stream.push(`${words}.`)
    assert.ok(sentences.length >= 2)
    for (const sentence of sentences) assert.ok(sentence.length <= 40)
  })
})
