/**
 * Planung bis zur Klausur (reine Funktionen, ohne Datenbank und ohne Uhr).
 *
 * FSRS optimiert langfristiges Behalten, nicht den Stichtag. Deshalb verteilt die App die noch
 * offenen neuen Karten eines Kurses (neue Karten plus Entwürfe) gleichmäßig auf die Tage bis
 * BUFFER_DAYS vor der Klausur. In den letzten Tagen kommen keine neuen Karten mehr dazu – außer
 * über den Kapitelpfad, wenn ein Kapitel noch nicht durch ist.
 */

/** In den letzten Tagen vor der Klausur kommen keine neuen Karten mehr dazu. */
export const BUFFER_DAYS = 7;
/** Bis so viele Tage vor der Klausur sollen alle Kapitel einmal durchgearbeitet sein. */
export const CHAPTERS_DONE_DAYS = 18;

/** Kalendertage von heute bis zum Datum (JJJJ-MM-TT), 0 = heute, negativ = vorbei. */
export function daysUntilDate(iso: string, now: Date): number {
  const [year, month, day] = iso.split("-").map(Number);
  const target = new Date(year, month - 1, day).getTime();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  return Math.round((target - today) / 86_400_000);
}

function addDays(iso: string, days: number): Date {
  const [year, month, day] = iso.split("-").map(Number);
  return new Date(year, month - 1, day + days);
}

export type NewCardPlan = {
  /** Neue Karten, die heute noch dran sind. */
  budget: number;
  phase: "ohne-termin" | "plan" | "endspurt" | "vorbei";
  /** Ziel pro Tag (vor dem Tageslimit). */
  perDay: number;
  /** Lerntage bis zum Puffer vor der Klausur. */
  learnDays: number | null;
  /** Das Tageslimit reicht nicht, um alles rechtzeitig zu schaffen. */
  overCap: boolean;
};

export function planNewCards(input: {
  examDate: string | null;
  /** Noch nicht gelernte Karten plus Entwürfe dieses Kurses (Stand jetzt). */
  remaining: number;
  /** Heute schon zum ersten Mal gelernte Karten dieses Kurses. */
  doneToday: number;
  /** Tageslimit für neue Karten (gilt zusätzlich für alle Kurse zusammen, siehe buildQueue). */
  cap: number;
  enabled: boolean;
  now: Date;
}): NewCardPlan {
  const { examDate, remaining, doneToday, cap, enabled, now } = input;
  const free = Math.max(0, cap - doneToday);
  if (!enabled || !examDate) {
    return { budget: free, phase: "ohne-termin", perDay: cap, learnDays: null, overCap: false };
  }
  const days = daysUntilDate(examDate, now);
  // Nach der Klausur wieder normal weiterlernen (z. B. Wiederholungsprüfung), nur mit dem Tageslimit.
  if (days < 0) return { budget: free, phase: "vorbei", perDay: cap, learnDays: null, overCap: false };
  const learnDays = days - BUFFER_DAYS;
  if (learnDays <= 0) return { budget: 0, phase: "endspurt", perDay: 0, learnDays: 0, overCap: false };
  // Stand zu Tagesbeginn, damit das Ziel über den Tag stabil bleibt.
  const perDay = Math.ceil((remaining + doneToday) / learnDays);
  return {
    budget: Math.max(0, Math.min(cap, perDay) - doneToday),
    phase: "plan",
    perDay,
    learnDays,
    overCap: perDay > cap,
  };
}

export type ChapterPlan = {
  phase: "ohne-termin" | "kapitel" | "probeklausuren" | "endspurt" | "vorbei";
  /** Bis dahin alle Kapitel einmal durcharbeiten. */
  deadline: Date | null;
  /** Kapitel pro Woche, um die Frist zu halten (null ohne Termin oder wenn alles durch ist). */
  perWeek: number | null;
  remaining: number;
};

export function planChapters(input: { examDate: string | null; total: number; done: number; now: Date }): ChapterPlan {
  const { examDate, total, done, now } = input;
  const remaining = Math.max(0, total - done);
  if (!examDate) return { phase: "ohne-termin", deadline: null, perWeek: null, remaining };
  const days = daysUntilDate(examDate, now);
  const deadline = addDays(examDate, -CHAPTERS_DONE_DAYS);
  if (days < 0) return { phase: "vorbei", deadline, perWeek: null, remaining };
  if (days <= BUFFER_DAYS) return { phase: "endspurt", deadline, perWeek: null, remaining };
  const daysToDeadline = days - CHAPTERS_DONE_DAYS;
  if (remaining === 0 || daysToDeadline <= 0) return { phase: "probeklausuren", deadline, perWeek: null, remaining };
  return {
    phase: "kapitel",
    deadline,
    perWeek: Math.ceil(remaining / Math.max(1, daysToDeadline / 7)),
    remaining,
  };
}
