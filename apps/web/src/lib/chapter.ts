import { summaryHeadings } from "@recall/schema";
import { CHAPTER_STEPS, type ChapterProgress, type ChapterStep } from "./types";

/** Hilfen für den Kapitelpfad (reine Funktionen). */

export const STEP_LABEL: Record<ChapterStep, string> = {
  vortest: "Vortest",
  lesen: "Lesen",
  blatt: "Leeres Blatt",
  karten: "Karten",
  aufgabe: "Aufgabe",
};

/** Überschriften ohne eigenen Lernstoff (Rahmen der Zusammenfassung). */
const FRAME = /^(worum es geht|typische fallen|selbsttest|rechenwege.*|lücken.*)$/i;

export type KeyPoint = { text: string; slug: string | null; kind: "thema" | "klausur" };

/**
 * Kernpunkte eines Kapitels für den Abgleich nach dem „leeren Blatt“: die Themen (## und ###)
 * und die Klausurhinweise (`> **Klausur:** …`).
 */
export function keyPoints(markdown: string): KeyPoint[] {
  const topics: KeyPoint[] = summaryHeadings(markdown)
    .filter((heading) => !FRAME.test(heading.text.trim()))
    .map((heading) => ({ text: heading.text, slug: heading.slug, kind: "thema" }));
  const exam: KeyPoint[] = markdown
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => /^>\s*\*\*Klausur:?\*\*:?\s*(.+)$/.exec(line.trim()))
    .filter((match): match is RegExpExecArray => match !== null)
    .map((match) => ({ text: match[1].replace(/\*\*/g, "").trim(), slug: null, kind: "klausur" }));
  return [...topics, ...exam];
}

export function stepsDone(progress: ChapterProgress | undefined | null): number {
  return CHAPTER_STEPS.filter((step) => progress?.steps[step]).length;
}

/** Ein Kapitel gilt als durchgearbeitet, wenn gelesen, Karten erledigt und die Aufgabe gerechnet ist. */
export function chapterDone(progress: ChapterProgress | undefined | null): boolean {
  return Boolean(progress?.steps.lesen && progress.steps.karten && progress.steps.aufgabe);
}

/** Nächster offener Schritt (in der Reihenfolge des Pfads) oder null. */
export function nextStep(progress: ChapterProgress | undefined | null): ChapterStep | null {
  return CHAPTER_STEPS.find((step) => !progress?.steps[step]) ?? null;
}
