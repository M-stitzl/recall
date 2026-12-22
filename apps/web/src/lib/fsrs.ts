import { DefaultScheduler } from "ts-fsrs";
import { daysUntilDate } from "./plan";
import type { CardState, Grade, Settings, StudyCard } from "./types";

/**
 * Anbindung an ts-fsrs. Der Algorithmus wird bewusst nicht selbst implementiert.
 * Wir nutzen das FSRS-6-Modell (dasselbe wie Anki), nicht den neuen Default FSRS-7.
 */

export type Scheduler = Awaited<ReturnType<typeof DefaultScheduler<"FSRS-6">>>;

/** Die Felder, die FSRS pro Karte fortschreibt (so liegen sie in der Datenbank). */
export type CardSchedule = Pick<
  StudyCard,
  | "id"
  | "due"
  | "stability"
  | "difficulty"
  | "scheduled_days"
  | "learning_step"
  | "reps"
  | "lapses"
  | "state"
  | "last_review"
>;

export const GRADES: readonly Grade[] = [1, 2, 3, 4];

export const GRADE_LABELS: Record<Grade, string> = {
  1: "Nochmal",
  2: "Schwer",
  3: "Gut",
  4: "Einfach",
};

/** Längstes Intervall in Tagen für Kurse ohne (kommenden) Klausurtermin. */
export const MAXIMUM_INTERVAL_DAYS = 14;

/**
 * Klausurplan (Entscheidung vom 22.12.2026). FSRS liefert weiter das Gedächtnismodell und seinen
 * Vorschlag; das tatsächliche Intervall ist das Minimum aus drei Grenzen:
 *  1. dem FSRS-Vorschlag,
 *  2. dem Klausur-Deckel: 15 % der Tage bis zur Klausur, mindestens 3, höchstens 7 Tage. Für einen
 *     festen Prüfungstermin liegt der günstigste Abstand bei etwa 10–20 % der Restzeit
 *     (Cepeda et al. 2008; dort für eine einzelne Wiederholung gemessen, hier als Faustregel),
 *  3. der Leiter: „Gut“ verdoppelt das letzte Intervall höchstens (2 → 4 → 7 Tage), „Schwer“ gibt
 *     die Hälfte von „Gut“. Ein einzelner Treffer nach langer Pause kann so keine Karte mehr für
 *     zwei Wochen wegschieben; sie muss an mehreren Tagen sitzen (Successive Relearning,
 *     Rawson & Dunlosky 2011).
 */
export const EXAM_INTERVAL_SHARE = 0.15;
export const EXAM_INTERVAL_MIN_DAYS = 3;
export const EXAM_INTERVAL_MAX_DAYS = 7;
/** Erstes Tagesintervall nach den Lernschritten. */
const GRADUATION_DAYS = { 2: 1, 3: 2, 4: 3 } as const;

/**
 * Ausweg aus der täglichen Wiederholung: Die Hälfte von „Gut“ (2 Tage) wäre bei „Schwer“ immer wieder
 * 1 Tag. Hält das Gedächtnis laut FSRS mindestens 4 Tage, geht es deshalb mit 2 Tagen weiter.
 */
const DAILY_EXIT_STABILITY = 4;
const DAILY_EXIT_DAYS = { 2: 2, 3: 3, 4: 3 } as const;

const DAY_MS = 86_400_000;

/** Längstes erlaubtes Intervall in Tagen, abhängig vom Klausurtermin (JJJJ-MM-TT). */
export function maximumInterval(examDate: string | null, now: Date): number {
  if (!examDate) return MAXIMUM_INTERVAL_DAYS;
  const days = daysUntilDate(examDate, now);
  if (Number.isNaN(days) || days < 0) return MAXIMUM_INTERVAL_DAYS;
  const share = Math.round(days * EXAM_INTERVAL_SHARE);
  // Das Minimum gilt bis zuletzt: So verteilen sich die letzten Wiederholungen auf die drei Tage vor
  // der Klausur, statt sich alle am Vortag zu stauen.
  return Math.min(EXAM_INTERVAL_MAX_DAYS, Math.max(EXAM_INTERVAL_MIN_DAYS, share));
}

export type SchedulerOptions = Pick<Settings, "desired_retention" | "fsrs_params"> & {
  /**
   * Streut längere Intervalle zufällig. Standardmäßig aus: Die angezeigten Intervalle sollen
   * genau stimmen und nicht „zufällig“ wirken.
   */
  enableFuzz?: boolean;
};

export async function createScheduler(options: SchedulerOptions): Promise<Scheduler> {
  return DefaultScheduler({
    version: "FSRS-6",
    desiredRetention: options.desired_retention,
    enableFuzz: options.enableFuzz ?? false,
    maximumInterval: MAXIMUM_INTERVAL_DAYS,
    // Beim Zurücksetzen („Nochmal“) bleiben Wiederholungen und Fehler gezählt.
    clearStatsOnForget: false,
    ...(options.fsrs_params && options.fsrs_params.length > 0
      ? { weights: options.fsrs_params }
      : {}),
  });
}

function scheduleStatus(state: CardState): "new" | "learning" | "review" {
  if (state === 0) return "new";
  if (state === 2) return "review";
  return "learning";
}

function toFsrsCard(card: CardSchedule) {
  return {
    cardId: card.id,
    stability: card.stability,
    difficulty: card.difficulty,
    state: card.state,
    scheduleStatus: scheduleStatus(card.state),
    dueAt: new Date(card.due),
    lastReviewAt: card.last_review ? new Date(card.last_review) : null,
    reps: card.reps,
    lapses: card.lapses,
    scheduledDays: card.scheduled_days,
    learningStep: card.learning_step,
  };
}

type FsrsCard = ReturnType<Scheduler["review"]>["card"];

function fromFsrsCard(card: FsrsCard, reviewedAt: Date): CardSchedule {
  return {
    id: String(card.cardId),
    due: new Date(card.dueAt).toISOString(),
    stability: card.stability,
    difficulty: card.difficulty,
    scheduled_days: card.scheduledDays,
    learning_step: card.learningStep,
    reps: card.reps,
    lapses: card.lapses,
    state: card.state as CardState,
    last_review: reviewedAt.toISOString(),
  };
}

/**
 * „Nochmal“ bei einer Karte, die die Lernschritte schon verlassen hat (Wiederholung oder
 * Relearning): Sie wird mit ts-fsrs `forget` auf „neu“ zurückgesetzt und durchläuft die
 * anfänglichen Lernschritte (1 Min, 10 Min) von vorn. Zählt als Fehler (lapses + 1).
 */
function againFromStart(scheduler: Scheduler, card: CardSchedule, now: Date): CardSchedule {
  const reset = scheduler.forget({ card: toFsrsCard(card), now });
  const result = scheduler.review({ card: reset, grade: 1, now });
  return { ...fromFsrsCard(result.card, now), lapses: card.lapses + 1 };
}

const resetsOnAgain = (card: CardSchedule) => card.state === 2 || card.state === 3;

/** Setzt ein Tagesintervall; die Karte ist damit in der Wiederholung. */
function inDays(card: CardSchedule, days: number, now: Date): CardSchedule {
  return {
    ...card,
    state: 2,
    learning_step: 0,
    scheduled_days: days,
    due: new Date(now.getTime() + days * DAY_MS).toISOString(),
  };
}

/** Wendet den Klausurplan auf den FSRS-Vorschlag an (Gedächtniswerte bleiben unverändert). */
function applyExamPlan(
  card: CardSchedule,
  next: CardSchedule,
  grade: Grade,
  now: Date,
  examDate: string | null,
): CardSchedule {
  if (grade === 1) return next;
  const cap = maximumInterval(examDate, now);

  if (card.state !== 2) {
    if (next.state !== 2) {
      if (grade !== 2) return next;
      // „Schwer“ heißt: gewusst, aber mühsam. Es rückt deshalb wie „Gut“ einen Lernschritt weiter
      // (mit kürzerem Abstand) – sonst hinge die Karte endlos im selben Minuten-Schritt.
      const lastStep = card.state === 3 || card.learning_step >= 1;
      return lastStep ? inDays(next, GRADUATION_DAYS[2], now) : { ...next, learning_step: 1 };
    }
    return inDays(next, Math.min(next.scheduled_days, GRADUATION_DAYS[grade], cap), now);
  }

  const last = Math.max(1, card.scheduled_days);
  if (last <= 1 && card.stability >= DAILY_EXIT_STABILITY) {
    return inDays(next, Math.min(next.scheduled_days, DAILY_EXIT_DAYS[grade], cap), now);
  }
  const good = Math.min(cap, last * 2);
  const limit =
    grade === 2 ? Math.max(1, Math.round(good / 2)) : grade === 3 ? good : Math.min(cap, last * 3);
  return inDays(next, Math.max(1, Math.min(next.scheduled_days, limit)), now);
}

/** Zustand der Karte nach einer Bewertung. Verändert die Eingabe nicht. */
export function rateCard(
  scheduler: Scheduler,
  card: CardSchedule,
  grade: Grade,
  now: Date,
  examDate: string | null,
): CardSchedule {
  if (grade === 1 && resetsOnAgain(card)) return againFromStart(scheduler, card, now);
  const result = scheduler.review({ card: toFsrsCard(card), grade, now });
  return applyExamPlan(card, fromFsrsCard(result.card, now), grade, now, examDate);
}

/** Alle vier möglichen Folgezustände – für die Intervalle unter den Buttons. */
export function previewCard(
  scheduler: Scheduler,
  card: CardSchedule,
  now: Date,
  examDate: string | null,
): Record<Grade, CardSchedule> {
  return Object.fromEntries(
    GRADES.map((grade) => [grade, rateCard(scheduler, card, grade, now, examDate)]),
  ) as Record<Grade, CardSchedule>;
}

/** „10 Min“, „3 Std“, „4 Tage“, „2,5 Mon“ – Abstand zwischen jetzt und Fälligkeit. */
export function formatInterval(from: Date, due: Date): string {
  const minutes = Math.max(0, (due.getTime() - from.getTime()) / 60_000);
  if (minutes < 1) return "< 1 Min";
  // Unter 10 Minuten mit einer Nachkommastelle, damit z. B. 5,5 Min nicht als „6 Min“ erscheint.
  if (minutes < 10) return `${formatDecimal(minutes)} Min`;
  if (minutes < 60) return `${Math.round(minutes)} Min`;
  const hours = minutes / 60;
  if (hours < 24) return `${Math.round(hours)} Std`;
  const days = hours / 24;
  if (days < 31) {
    const rounded = Math.round(days);
    return rounded === 1 ? "1 Tag" : `${rounded} Tage`;
  }
  const months = days / 30.44;
  if (months < 12) return `${formatDecimal(months)} Mon`;
  const years = days / 365.25;
  return `${formatDecimal(years)} J`;
}

function formatDecimal(value: number): string {
  return (Math.round(value * 10) / 10).toString().replace(".", ",");
}
