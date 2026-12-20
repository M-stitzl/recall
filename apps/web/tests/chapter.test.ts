import { describe, expect, it } from "vitest";
import { chapterDone, keyPoints, nextStep, stepsDone } from "@/lib/chapter";
import type { ChapterProgress } from "@/lib/types";

const md = `## Worum es geht\n\nText\n\n## Hypothesentest\n\n### Power\n\n> **Klausur:** Was erhöht die **Power**?\n\n## Typische Fallen\n\n## Selbsttest`;

describe("keyPoints", () => {
  it("nimmt Themen und Klausurhinweise, ohne Rahmenabschnitte", () => {
    expect(keyPoints(md)).toEqual([
      { text: "Hypothesentest", slug: "hypothesentest", kind: "thema" },
      { text: "Power", slug: "power", kind: "thema" },
      { text: "Was erhöht die Power?", slug: null, kind: "klausur" },
    ]);
  });
});

describe("Fortschritt", () => {
  const progress = (steps: ChapterProgress["steps"]): ChapterProgress => ({
    course_id: "c", chapter: "x", steps, recall_text: "", recall_missed: [], updated_at: "",
  });
  it("zählt Schritte und findet den nächsten", () => {
    const p = progress({ vortest: "t", lesen: "t" });
    expect(stepsDone(p)).toBe(2);
    expect(nextStep(p)).toBe("blatt");
    expect(nextStep(null)).toBe("vortest");
    expect(chapterDone(p)).toBe(false);
    expect(chapterDone(progress({ lesen: "t", karten: "t", aufgabe: "t" }))).toBe(true);
  });
});
