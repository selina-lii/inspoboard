import { describe, expect, it } from "vitest";
import { answerParts, bytesVectors, decodeVectors, fingerprint, passagesOf, pickPassages, quoteOf, rankPassages, vectorBytes, wordScore, wordsOf } from "../src/ui/plugins/ask/askCore";

describe("ask passages", () => {
  it("cuts a long text into passages that overlap, at paragraph ends", () => {
    const paragraph = (n: number) => `Paragraph ${n} ${"word ".repeat(30).trim()}.`;
    const text = Array.from({ length: 12 }, (_, n) => paragraph(n)).join("\n\n");
    const spans = passagesOf(text, 400, 80);
    expect(spans.length).toBeGreaterThan(3);
    for (const span of spans) {
      expect(span.end - span.start).toBeLessThanOrEqual(400);
      expect(/\s/.test(text[span.start]!)).toBe(false);
      expect(/\s/.test(text[span.end - 1]!)).toBe(false);
    }
    // Every character is in a passage, and passages next to each other share some text.
    expect(spans[0]!.start).toBe(0);
    expect(spans.at(-1)!.end).toBe(text.length);
    for (let at = 1; at < spans.length; at += 1) expect(spans[at]!.start).toBeLessThanOrEqual(spans[at - 1]!.end);
  });

  it("gives one passage for a short text and none for an empty text", () => {
    expect(passagesOf("  A short note.  ")).toEqual([{ start: 2, end: 15 }]);
    expect(passagesOf(" \n ")).toEqual([]);
  });

  it("ends for a text with no spaces", () => {
    const spans = passagesOf("字".repeat(2000), 900, 150);
    expect(spans.length).toBeGreaterThan(2);
    expect(spans.at(-1)!.end).toBe(2000);
  });
});

describe("ask words", () => {
  it("keeps words and pairs of Chinese characters, not common words", () => {
    expect([...wordsOf("The Transformer uses attention.")].sort()).toEqual(["attention", "transformer", "uses"]);
    expect([...wordsOf("注意力機制")].sort()).toEqual(["力機", "意力", "機制", "注意"].sort());
    expect(wordScore(wordsOf("attention heads"), wordsOf("Many attention layers"))).toBe(0.5);
  });
});

describe("ask ranking", () => {
  it("mixes the meaning match and the word match", () => {
    // Three passages (2 values each): the question vector is near passage 1; passage 2 has the words.
    const vectors = new Float32Array([0, 1, 1, 0, 0.8, 0.6]);
    const question = new Float32Array([1, 0]);
    const words = [wordsOf("bees"), wordsOf("honey"), wordsOf("sleep spindles")];
    const ranked = rankPassages(vectors, 2, question, wordsOf("sleep spindles"), words, 2);
    expect(ranked.map((entry) => entry.index)).toEqual([2, 1]);
  });
});

describe("ask open document", () => {
  it("puts the first and the best passages of the open document first", () => {
    // Ranked best first; rows 5, 6, 7 are the open document (row 5 is its start).
    const ranked = [1, 7, 2, 3, 6, 5, 4].map((index) => ({ index }));
    const picked = pickPassages(ranked, (index) => index >= 5, 4).map((entry) => entry.index);
    expect(picked).toEqual([5, 7, 1, 2]);
    expect(pickPassages(ranked, () => false, 3).map((entry) => entry.index)).toEqual([1, 7, 2]);
  });
});

describe("ask index format", () => {
  it("reads the vectors of the plugin and writes them back the same", () => {
    const values = new Float32Array([0.25, -0.5, 1, 0]);
    const base64 = btoa(String.fromCharCode(...vectorBytes(values.slice(0, 2))));
    const base64b = btoa(String.fromCharCode(...vectorBytes(values.slice(2))));
    const decoded = decodeVectors([base64, base64b], 2);
    expect([...decoded]).toEqual([...values]);
    expect([...bytesVectors(vectorBytes(decoded).buffer)]).toEqual([...values]);
    expect(() => decodeVectors([base64], 3)).toThrow();
  });

  it("gives a new fingerprint for a changed text", () => {
    expect(fingerprint("abc")).toBe(fingerprint("abc"));
    expect(fingerprint("abc")).not.toBe(fingerprint("abd"));
  });
});

describe("ask answers", () => {
  it("finds the citations", () => {
    expect(answerParts("Yes [1][3]. No [12].")).toEqual([{ text: "Yes " }, { cite: 1 }, { cite: 3 }, { text: ". No " }, { cite: 12 }, { text: "." }]);
  });

  it("quotes the first words of a passage", () => {
    expect(quoteOf("  one two\nthree four five", 3)).toBe("one two\nthree");
  });
});
