import type { Priority, StudyCard } from "./types";

/**
 * Queue-Logik der Lernsession (reine Funktionen, ohne Datenbank und ohne Uhr).
 *
 * Regeln:
 *  - Fällige Wiederholungen kommen vor neuen Karten.
 *  - Neue Karten sind pro Tag begrenzt (new_per_day), Wiederholungen ebenfalls.
 *  - Reihenfolge nach Klausurdatum (nächste Klausur zuerst), dann Kurs-Priorität.
 *  - Lernkarten mit Minuten-Schritten erscheinen erst, wenn sie fällig sind – „10 Min“ heißt
 *    wirklich 10 Minuten. Ist sonst nichts übrig, wartet die Session (siehe `nextLearningDue`).
 */

const PRIORITY_RANK: Record<Priority, number> = { hoch: 0, mittel: 1, niedrig: 2 };

export type QueueCard = Pick<
  StudyCard,
  "id" | "state" | "due" | "exam_date" | "course_priority" | "note_priority" | "created_at"
> &
  Partial<Pick<StudyCard, "course_id" | "learning_step">>;

export type QueueLimits = {
  newPerDay: number;
  maxReviewsPerDay: number;
  /** Heute bereits zum ersten Mal gelernte Karten. */
  newDoneToday: number;
  /** Heute bereits bewertete Wiederholungen. */
  reviewsDoneToday: number;
  /**
   * Neue Karten je Kurs, die heute noch dran sind (Planung nach Klausurdatum, lib/plan.ts).
   * Gesetzt ersetzt es das gemeinsame Tageslimit; Kurse ohne Eintrag bekommen keine neuen Karten.
   */
  newBudgetByCourse?: Record<string, number>;
};

/** Beginn des lokalen Kalendertags (00:00) für `now`. */
export function startOfLocalDay(now: Date): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

/** Ende des lokalen Kalendertags: Wiederholungen bis dahin gelten als „heute fällig“. */
export function endOfLocalDay(now: Date): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
}

function examTime(card: QueueCard): number {
  return card.exam_date ? Date.parse(card.exam_date) : Number.POSITIVE_INFINITY;
}

function compareCourse(a: QueueCard, b: QueueCard): number {
  const exam = examTime(a) - examTime(b);
  if (exam !== 0 && !Number.isNaN(exam)) return exam;
  return b.course_priority - a.course_priority;
}

function compareReviews(a: QueueCard, b: QueueCard): number {
  return compareCourse(a, b) || Date.parse(a.due) - Date.parse(b.due) || a.id.localeCompare(b.id);
}

function compareNew(a: QueueCard, b: QueueCard): number {
  return (
    compareCourse(a, b) ||
    PRIORITY_RANK[a.note_priority] - PRIORITY_RANK[b.note_priority] ||
    Date.parse(a.created_at) - Date.parse(b.created_at) ||
    a.id.localeCompare(b.id)
  );
}

/**
 * Baut die Tages-Queue aus allen Kandidaten.
 * Rückgabe: Lernkarten (laufende Schritte), dann Wiederholungen, dann neue Karten.
 */
export function buildQueue<T extends QueueCard>(cards: T[], limits: QueueLimits, now: Date): T[] {
  const dayEnd = endOfLocalDay(now).getTime();

  const learning = cards
    .filter((c) => (c.state === 1 || c.state === 3) && Date.parse(c.due) < dayEnd)
    .sort((a, b) => Date.parse(a.due) - Date.parse(b.due) || a.id.localeCompare(b.id));

  const reviewBudget = Math.max(0, limits.maxReviewsPerDay - limits.reviewsDoneToday);
  const reviews = cards
    .filter((c) => c.state === 2 && Date.parse(c.due) < dayEnd)
    .sort(compareReviews)
    .slice(0, reviewBudget);

  const sortedNew = cards.filter((c) => c.state === 0).sort(compareNew);
  let fresh: T[];
  if (limits.newBudgetByCourse) {
    const left = { ...limits.newBudgetByCourse };
    fresh = sortedNew.filter((c) => {
      const course = c.course_id ?? "";
      if ((left[course] ?? 0) <= 0) return false;
      left[course] -= 1;
      return true;
    });
  } else {
    fresh = sortedNew;
  }
  // Das Tageslimit gilt immer für alle Kurse zusammen (Kapitelmodus: newPerDay = Infinity).
  fresh = fresh.slice(0, Math.max(0, limits.newPerDay - limits.newDoneToday));

  return [...learning, ...reviews, ...fresh];
}

/**
 * Wählt die nächste Karte der laufenden Session.
 * Lernkarten, die noch nicht dran sind, warten. Gibt es nur noch wartende Karten, ist das
 * Ergebnis null – dann sagt `nextLearningDue`, wann es weitergeht.
 */
export function pickNext<T extends QueueCard>(queue: T[], now: Date): T | null {
  const nowMs = now.getTime();
  const isLearning = (c: T) => c.state === 1 || c.state === 3;

  // 1. Fällige Lernschritte haben Vorrang, damit die Minuten-Abstände stimmen.
  const dueLearning = queue
    .filter((c) => isLearning(c) && Date.parse(c.due) <= nowMs)
    .sort((a, b) => Date.parse(a.due) - Date.parse(b.due))[0];
  if (dueLearning) return dueLearning;

  // 2. Sonst die nächste Karte in Queue-Reihenfolge, die nicht wartet.
  return queue.find((c) => !isLearning(c)) ?? null;
}

/** Frühester Fälligkeitszeitpunkt wartender Lernkarten (null, wenn keine warten). */
export function nextLearningDue(queue: QueueCard[]): Date | null {
  const times = queue.filter((c) => c.state === 1 || c.state === 3).map((c) => Date.parse(c.due));
  return times.length > 0 ? new Date(Math.min(...times)) : null;
}

/**
 * Aktualisiert die Session-Queue nach einer Bewertung.
 * Bleibt die Karte in einem Lernschritt, der heute noch fällig wird, kommt sie zurück.
 */
export function requeue<T extends QueueCard>(queue: T[], rated: T, now: Date): T[] {
  const rest = queue.filter((c) => c.id !== rated.id);
  const stillLearning = rated.state === 1 || rated.state === 3;
  const dueToday = Date.parse(rated.due) < endOfLocalDay(now).getTime();
  return stillLearning && dueToday ? [...rest, rated] : rest;
}

/** Karten der Session nach Stufe. `open` = jetzt noch zu lernen (alles außer `done` und `later`). */
export type SessionProgress = {
  open: number;
  /** Für heute fertig: nächster Termin frühestens morgen. */
  done: number;
  /** Wartet auf den 4-Stunden-Schritt, kommt also heute noch einmal. */
  later: number;
  /** Im 10-Minuten-Schritt. */
  medium: number;
  /** Im ersten Lernschritt (1 Min bzw. „Schwer“ bei neuen Karten). */
  short: number;
  /** Fällige Wiederholung, auch ein abgelaufener 4-Stunden-Schritt. */
  review: number;
  fresh: number;
};

/** Index des 4-Stunden-Schritts in LEARNING_STEPS (lib/fsrs.ts). */
const LONG_STEP = 2;

/** Verteilt die Karten der Session auf die Stufen; `done` zählt die Session selbst mit. */
export function sessionProgress(queue: QueueCard[], done: number, now: Date): SessionProgress {
  const progress = { done, later: 0, medium: 0, short: 0, review: 0, fresh: 0 };
  for (const card of queue) {
    const step = card.learning_step ?? 0;
    if (card.state === 0) progress.fresh += 1;
    else if (card.state === 2) progress.review += 1;
    else if (step >= LONG_STEP) progress[Date.parse(card.due) > now.getTime() ? "later" : "review"] += 1;
    else progress[step === 1 ? "medium" : "short"] += 1;
  }
  return { ...progress, open: queue.length - progress.later };
}

export type QueueCounts = { learning: number; review: number; fresh: number };

export function countQueue(queue: QueueCard[]): QueueCounts {
  return {
    learning: queue.filter((c) => c.state === 1 || c.state === 3).length,
    review: queue.filter((c) => c.state === 2).length,
    fresh: queue.filter((c) => c.state === 0).length,
  };
}
