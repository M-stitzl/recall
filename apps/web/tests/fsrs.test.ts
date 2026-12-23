import { beforeAll, describe, expect, it } from "vitest";
import {
  EXAM_INTERVAL_MAX_DAYS,
  MAXIMUM_INTERVAL_DAYS,
  createScheduler,
  formatInterval,
  maximumInterval,
  previewCard,
  rateCard,
  type CardSchedule,
  type Scheduler,
} from "@/lib/fsrs";
import type { Grade } from "@/lib/types";

/**
 * Referenzwerte: FSRS-6 mit Standardparametern, Zielretention 90 %, ohne Fuzz.
 * Lernschritte 1 Min / 10 Min (Standard von ts-fsrs, wie Anki).
 * Bewusst geändert:
 *  - 20.12.2026: „Nochmal“ bei Wiederholungen setzt zurück auf die Lernschritte, kein Fuzz,
 *    Höchstintervall 14 Tage.
 *  - 22.12.2026 (Wunsch des Nutzers, Klausurplan): Intervalle höchstens verdoppeln, Deckel nach Klausurtermin. Die Gedächtniswerte (stability,
 *    difficulty) sind weiterhin die FSRS-6-Referenz.
 *  - 23.12.2026 (Wunsch des Nutzers): „Schwer“ lässt die Karte auf ihrer Stufe stehen.
 *  - 23.12.2026: dritter Lernschritt nach 4 Stunden, danach beginnt die Leiter bei 1 Tag.
 * Schlägt einer dieser Tests fehl, hat sich das Scheduling geändert – z. B. durch
 * ein Bibliotheks-Update, Zeitzonen- oder Rundungsfehler.
 */

const START = new Date("2026-01-01T00:00:00.000Z");

function newCard(): CardSchedule {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    due: START.toISOString(),
    stability: 0,
    difficulty: 0,
    scheduled_days: 0,
    learning_step: 0,
    reps: 0,
    lapses: 0,
    state: 0,
    last_review: null,
  };
}

let scheduler: Scheduler;

beforeAll(async () => {
  scheduler = await createScheduler({ desired_retention: 0.9, fsrs_params: null, enableFuzz: false });
});

/** Bewertet die Karte jeweils genau zum Fälligkeitszeitpunkt. */
function replay(grades: Grade[], examDate: string | null = null): CardSchedule[] {
  const history: CardSchedule[] = [];
  let card = newCard();
  let now = START;
  for (const grade of grades) {
    card = rateCard(scheduler, card, grade, now, examDate);
    history.push(card);
    now = new Date(card.due);
  }
  return history;
}

describe("FSRS-6 Referenzintervalle", () => {
  it("nutzt das FSRS-6-Modell", () => {
    expect(scheduler.definition.model.name).toBe("fsrs-6");
  });

  it("plant die erste Bewertung einer neuen Karte wie die Referenz", () => {
    const preview = previewCard(scheduler, newCard(), START, null);

    expect(preview[1]).toMatchObject({ due: "2026-01-01T00:01:00.000Z", state: 1, stability: 0.212 });
    expect(preview[2]).toMatchObject({ due: "2026-01-01T00:05:30.000Z", state: 1, stability: 1.2931 });
    expect(preview[3]).toMatchObject({ due: "2026-01-01T00:10:00.000Z", state: 1, stability: 2.3065 });
    expect(preview[4]).toMatchObject({
      due: "2026-01-04T00:00:00.000Z", // FSRS wollte 8 Tage
      state: 2,
      stability: 8.2956,
      scheduled_days: 3,
    });
  });

  it("liefert für eine feste Bewertungsfolge feste Intervalle", () => {
    const history = replay([3, 3, 3, 3, 3, 1, 3, 3, 3, 3, 3]);
    expect(history.map((c) => c.state)).toEqual([1, 1, 2, 2, 2, 1, 1, 1, 2, 2, 2]);
    expect(history.map((c) => c.scheduled_days)).toEqual([0, 0, 1, 2, 4, 0, 0, 0, 1, 2, 4]);
    expect(history.map((c) => c.lapses)).toEqual([0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1]);
    expect(history[2].stability).toBeCloseTo(2.3065, 6);
    expect(history[5].stability).toBeCloseTo(0.212, 6);
  });

  it("plant ohne Klausurtermin nie länger als 14 Tage", () => {
    const history = replay([4, 4, 4, 4, 4, 4]);
    for (const card of history) expect(card.scheduled_days).toBeLessThanOrEqual(MAXIMUM_INTERVAL_DAYS);
    expect(history.at(-1)?.scheduled_days).toBe(MAXIMUM_INTERVAL_DAYS);
  });

  it("zeigt für „Nochmal“ bei einer Wiederholung den ersten Lernschritt", () => {
    const review = replay([3, 3, 3, 3]).at(-1)!;
    const now = new Date(review.due);
    const preview = previewCard(scheduler, review, now, null);
    expect(Date.parse(preview[1].due) - now.getTime()).toBe(60_000);
    expect(preview[1]).toEqual(rateCard(scheduler, review, 1, now, null));
  });

  it("merkt sich den Bewertungszeitpunkt als last_review", () => {
    const now = new Date("2026-03-29T01:30:00.000Z"); // Nacht der Zeitumstellung in Deutschland
    const rated = rateCard(scheduler, { ...newCard(), due: now.toISOString() }, 4, now, null);
    expect(rated.last_review).toBe("2026-03-29T01:30:00.000Z");
    // 3 Tage sind exakt 3 × 24 h in UTC – unabhängig von Sommer-/Winterzeit.
    expect(rated.due).toBe("2026-04-01T01:30:00.000Z");
  });

  it("verändert die Eingabekarte nicht und stimmt mit der Vorschau überein", () => {
    const card = newCard();
    const snapshot = structuredClone(card);
    const preview = previewCard(scheduler, card, START, null);
    for (const grade of [1, 2, 3, 4] as Grade[]) {
      expect(rateCard(scheduler, card, grade, START, null)).toEqual(preview[grade]);
    }
    expect(card).toEqual(snapshot);
  });

  it("verkürzt Intervalle bei höherer Zielretention", async () => {
    const strict = await createScheduler({ desired_retention: 0.97, fsrs_params: null });
    // Letztes Intervall 7 Tage: Die Leiter erlaubt 14, hier begrenzt also der FSRS-Vorschlag.
    const review = { ...replay([3, 3, 3, 3]).at(-1)!, scheduled_days: 7 };
    const at = new Date(review.due);
    expect(rateCard(strict, review, 3, at, null).scheduled_days).toBeLessThan(
      rateCard(scheduler, review, 3, at, null).scheduled_days,
    );
  });
});

describe("Klausurplan", () => {
  const at = (iso: string) => new Date(`${iso}T12:00:00`);
  const minutes = (card: CardSchedule, now: Date) => (Date.parse(card.due) - now.getTime()) / 60_000;
  const review = (over: Partial<CardSchedule>): CardSchedule => ({
    ...newCard(),
    state: 2,
    reps: 4,
    stability: 50,
    difficulty: 5,
    scheduled_days: 14,
    last_review: "2026-12-08T12:00:00.000Z",
    due: "2026-12-22T12:00:00.000Z",
    ...over,
  });

  it.each([
    ["2026-12-22", 7], // 51 Tage
    ["2027-01-12", 5], // 30 Tage
    ["2027-01-22", 3], // 20 Tage
    ["2027-02-04", 3], // 7 Tage
    ["2027-02-10", 3], // Vortag: kein Stau durch vorgezogene Karten
    ["2027-02-12", MAXIMUM_INTERVAL_DAYS], // Klausur vorbei
  ])("Deckel am %s: %i Tage", (day, days) => {
    expect(maximumInterval("2027-02-11", at(day))).toBe(days);
  });

  /** Die vier Abstände unter den Buttons, in Minuten. */
  const choices = (card: CardSchedule, now: Date, exam: string | null) => {
    const p = previewCard(scheduler, card, now, exam);
    return ([1, 2, 3, 4] as Grade[]).map((g) => minutes(p[g], now));
  };

  it("„Schwer“ bringt nicht voran: beim nächsten Mal stehen dieselben vier Abstände da", () => {
    const exam = "2026-04-30";
    // Ausgangslagen: neu, zweiter Lernschritt, 2, 4 und 7 Tage, und nach einem Fehler neu gelernt.
    for (const path of [[], [3], [3, 3], [3, 3, 3], [3, 3, 3, 3], [3, 3, 3, 3, 3], [3, 3, 3, 3, 3, 3], [3, 3, 3, 1], [3, 3, 3, 1, 3], [3, 3, 3, 1, 3, 3], [3, 3, 3, 1, 3, 3, 3]] as Grade[][]) {
      let card = path.length ? replay(path, exam).at(-1)! : newCard();
      let now = new Date(card.due);
      const before = choices(card, now, exam);
      for (let i = 0; i < 5; i++) {
        card = rateCard(scheduler, card, 2, now, exam);
        now = new Date(card.due);
        expect(choices(card, now, exam), `${path.join()} + ${i + 1}× Schwer`).toEqual(before);
      }
    }
  });

  it("„Schwer“ kommt nach der Hälfte von „Gut“ wieder", () => {
    const at2 = replay([3, 3, 3, 3, 2], "2026-04-30").at(-1)!; // vorher 2 Tage, „Gut“ wären 4
    expect(Date.parse(at2.due) - Date.parse(at2.last_review!)).toBe(2 * 86_400_000);
    expect(at2.scheduled_days).toBe(2);
  });

  it("Leiter mit „Gut“: 10 Min, 4 Std, 1, 2, 4, 7, 7 Tage", () => {
    const history = replay([3, 3, 3, 3, 3, 3, 3], "2026-04-30");
    const gaps = history.map((c) => minutes(c, new Date(c.last_review!)));
    expect(gaps).toEqual([10, 240, 1440, 2880, 5760, 10080, 10080]);
  });

  it("Lernschritte: „Schwer“ wiederholt 5,5 Min, 10 Min bzw. 4 Std", () => {
    const gaps = ([[2], [3, 2], [3, 3, 2]] as Grade[][]).map((path) => {
      const card = replay(path, "2026-04-30").at(-1)!;
      return minutes(card, new Date(card.last_review!));
    });
    expect(gaps).toEqual([5.5, 10, 240]);
  });

  it("gemeldeter Fehler: Lernkarte mit hoher Stabilität springt nicht mehr von 10 Min auf 14 Tage", () => {
    const now = at("2026-12-22");
    const stuck = review({
      state: 1,
      learning_step: 1,
      scheduled_days: 0,
      stability: 58,
      last_review: new Date(now.getTime() - 600_000).toISOString(),
    });
    const p = previewCard(scheduler, stuck, now, "2027-02-11");
    expect(minutes(p[1], now)).toBe(1);
    expect([p[2], p[3], p[4]].map((c) => minutes(c, now))).toEqual([10, 240, 3 * 1440]);
  });

  it("Treffer nach langer Pause: höchstens doppeltes Intervall", () => {
    const now = at("2026-12-22");
    const p = previewCard(
      scheduler,
      review({ scheduled_days: 2, last_review: "2026-11-17T12:00:00.000Z" }),
      now,
      "2027-02-11",
    );
    expect([p[2], p[3], p[4]].map((c) => c.scheduled_days)).toEqual([2, 4, 6]);
  });

  it("Buttons sind in jedem Zustand geordnet und halten den Deckel ein", () => {
    const exam = "2027-02-11";
    for (let day = 1; day <= 60; day++) {
      const now = new Date(at(exam).getTime() - day * 86_400_000);
      const cards = [
        { ...newCard() },
        review({ state: 1, learning_step: 0, scheduled_days: 0 }),
        review({ state: 1, learning_step: 1, scheduled_days: 0 }),
        review({ state: 3, learning_step: 0, scheduled_days: 0 }),
        ...[1, 2, 3, 4, 7, 14].flatMap((scheduled_days) =>
          [0.3, 2, 8, 60].map((stability) => review({ scheduled_days, stability })),
        ),
      ].map((card) => ({
        ...card,
        last_review: card.state ? new Date(now.getTime() - 86_400_000).toISOString() : null,
      }));
      for (const card of cards) {
        const p = previewCard(scheduler, card, now, exam);
        const due = ([1, 2, 3, 4] as Grade[]).map((g) => Date.parse(p[g].due));
        expect(due).toEqual([...due].sort((a, b) => a - b));
        expect(p[4].scheduled_days).toBeLessThanOrEqual(EXAM_INTERVAL_MAX_DAYS);
      }
    }
  });
});

describe("formatInterval", () => {
  const from = new Date("2026-01-01T00:00:00.000Z");
  const after = (ms: number) => new Date(from.getTime() + ms);
  const MIN = 60_000;
  const DAY = 86_400_000;

  it.each([
    [30_000, "< 1 Min"],
    [10 * MIN, "10 Min"],
    [5.5 * MIN, "5,5 Min"],
    [3 * 60 * MIN, "3 Std"],
    [1 * DAY, "1 Tag"],
    [4 * DAY, "4 Tage"],
    [76 * DAY, "2,5 Mon"],
    [730 * DAY, "2 J"],
  ])("%d ms → %s", (ms, label) => {
    expect(formatInterval(from, after(ms))).toBe(label);
  });

  it("zeigt bei überfälligem Datum nie negative Werte", () => {
    expect(formatInterval(from, after(-5 * MIN))).toBe("< 1 Min");
  });
});
