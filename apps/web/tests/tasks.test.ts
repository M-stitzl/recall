import { describe, expect, it } from "vitest";
import { parseTaskFile } from "@recall/schema";
import { composeExam, gradeFromPercent, mistakes, numberReadings, parseNumber, scoreTask } from "@/lib/tasks";
import type { Task, TaskAttempt } from "@/lib/types";

function task(overrides: Partial<Task> = {}): Task {
  return {
    id: "t1", course_id: "c", key: "k", chapter: "01-a", purpose: "uebung", kind: "mc", prompt: "Frage",
    options: [{ text: "A", correct: true }, { text: "B", correct: false }, { text: "C", correct: true }],
    answer: null, tolerance: 0, unit: "", solution: "Lösung", rubric: [], points: 2, minutes: 3, source_ref: "", position: 0,
    ...overrides,
  };
}

function attempt(taskId: string, score: number, max = 2, at = "2026-12-20T10:00:00Z"): TaskAttempt {
  return { task_id: taskId, course_id: "c", context: "klausur", session_id: null, response: {}, score, max_points: max, created_at: at };
}

describe("parseNumber", () => {
  it.each([
    ["12,5", 12.5], ["1.234,5", 1234.5], ["1,234.5", 1234.5], ["-0.03", -0.03], ["7 %", 7], ["2.6x", 2.6], ["−4", -4], ["160 EURm", 160], ["1.000", 1.0], ["1.960", 1.96], ["12.500.000", 12500000], ["0.125", 0.125], ["2.5", 2.5],
  ])("%s → %s", (input, expected) => expect(parseNumber(input)).toBeCloseTo(expected));
  it("lehnt Unsinn ab", () => {
    expect(parseNumber("")).toBeNull();
    expect(parseNumber("abc")).toBeNull();
    expect(parseNumber("1,2,3.4.5")).toBeNull();
  });
});

describe("numberReadings", () => {
  it("liefert bei einem Punkt vor drei Ziffern beide Lesarten", () => {
    expect(numberReadings("1.960")).toEqual([1.96, 1960]);
    expect(numberReadings("12.500.000")).toEqual([12500000]);
    expect(numberReadings("0.125")).toEqual([0.125]);
  });
});

describe("scoreTask", () => {
  it("Zahl: „1.960“ zählt für 1,96 und für 1960", () => {
    const zahl = (answer: number) => task({ kind: "zahl", options: [], answer, tolerance: 0.01 });
    expect(scoreTask(zahl(1.96), { raw: "1.960", value: 1.96 }).score).toBe(2);
    expect(scoreTask(zahl(1960), { raw: "1.960", value: 1.96 }).score).toBe(2);
    expect(scoreTask(zahl(1960), { raw: "1960", value: 1960 }).score).toBe(2);
    expect(scoreTask(zahl(19.6), { raw: "1.960", value: 1.96 }).score).toBe(0);
  });

  it("MC: alles oder nichts, auch bei Mehrfachauswahl", () => {
    expect(scoreTask(task(), { choice: [0, 2] }).score).toBe(2);
    expect(scoreTask(task(), { choice: [0] }).score).toBe(0);
    expect(scoreTask(task(), { choice: [0, 1, 2] }).score).toBe(0);
  });
  it("Zahl: innerhalb der Toleranz", () => {
    const t = task({ kind: "zahl", options: [], answer: 1.43, tolerance: 0.01 });
    expect(scoreTask(t, { value: 1.435 }).score).toBe(2);
    expect(scoreTask(t, { value: 1.45 }).score).toBe(0);
    expect(scoreTask(t, { value: null }).score).toBe(0);
  });
  it("Offen: Summe der erfüllten Kriterien, vorher unbewertet", () => {
    const t = task({ kind: "offen", options: [], points: 5, rubric: [{ criterion: "a", points: 2 }, { criterion: "b", points: 3 }] });
    expect(scoreTask(t, { text: "…" }).graded).toBe(false);
    expect(scoreTask(t, { text: "…", met: [1] })).toEqual({ score: 3, max: 5, graded: true });
  });
});

describe("Probeklausur und Fehler", () => {
  const tasks = [
    task({ id: "a", kind: "offen", minutes: 10, position: 1 }),
    task({ id: "b", minutes: 5, position: 2 }),
    task({ id: "c", kind: "zahl", minutes: 5, position: 3 }),
    task({ id: "v", purpose: "vortest", minutes: 1 }),
  ];

  it("füllt die Minuten, ohne Vortest, sortiert MC → Zahl → offen", () => {
    const exam = composeExam(tasks, [], 20, () => 0.5);
    expect(exam.map((t) => t.id)).toEqual(["b", "c", "a"]);
    expect(composeExam(tasks, [], 10, () => 0.5).reduce((s, t) => s + t.minutes, 0)).toBeLessThanOrEqual(10);
  });

  it("nimmt zuerst Unbearbeitetes, dann Fehler, dann den Rest", () => {
    const attempts = [attempt("a", 2), attempt("b", 0)];
    expect(composeExam(tasks, attempts, 5, () => 0.5).map((t) => t.id)).toEqual(["c"]);
    expect(composeExam(tasks, [...attempts, attempt("c", 2)], 5, () => 0.5).map((t) => t.id)).toEqual(["b"]);
  });

  it("Fehler: letzter Versuch zählt", () => {
    const attempts = [attempt("a", 0, 2, "2026-12-01T00:00:00Z"), attempt("a", 2, 2, "2026-12-02T00:00:00Z"), attempt("b", 1)];
    expect(mistakes(tasks, attempts).map((t) => t.id)).toEqual(["b"]);
  });
});

describe("gradeFromPercent", () => {
  it.each([[95, "1,0"], [90, "1,0"], [86, "1,3"], [70, "2,7"], [50, "4,0"], [49.9, "5,0"]])("%s %% → %s", (p, g) =>
    expect(gradeFromPercent(p)).toBe(g),
  );
});

describe("parseTaskFile", () => {
  const base = { key: "a", chapter: "01-a", purpose: "uebung", kind: "mc", prompt: "Frage?", solution: "Weil.", points: 1, minutes: 2 };
  it("prüft MC, Zahl, offene Aufgaben und doppelte keys", () => {
    const ok = parseTaskFile({ course: "K", tasks: [{ ...base, options: [{ text: "A", correct: true }, { text: "B", correct: false }] }] });
    expect(ok.ok).toBe(true);
    expect(parseTaskFile({ course: "K", tasks: [{ ...base, options: [{ text: "A", correct: false }, { text: "B", correct: false }] }] }).ok).toBe(false);
    expect(parseTaskFile({ course: "K", tasks: [{ ...base, kind: "zahl" }] }).ok).toBe(false);
    expect(parseTaskFile({ course: "K", tasks: [{ ...base, kind: "offen", points: 3, rubric: [{ criterion: "x", points: 2 }] }] }).ok).toBe(false);
    expect(parseTaskFile({ course: "K", tasks: [{ ...base, kind: "zahl", answer: 1 }, { ...base, kind: "zahl", answer: 2 }] }).ok).toBe(false);
    expect(parseTaskFile({ course: "K", tasks: [{ ...base, kind: "zahl", answer: 1, chapter: null }] }).ok).toBe(false);
    expect(parseTaskFile({ course: "K", tasks: [{ ...base, kind: "zahl", answer: 1, prompt: "<b>x</b>" }] }).ok).toBe(false);
  });
});
