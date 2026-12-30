import type { Task, TaskAttempt, TaskResponse } from "./types";

/** Bewertung, Zusammenstellung und Notenschätzung für Aufgaben (reine Funktionen). */

/**
 * Alle plausiblen Lesarten einer Zahleneingabe wie „12,5“, „1.234,5“, „1,234.5“, „-0.03“ oder „7 %“.
 * Mehrdeutig ist nur ein einzelner Punkt vor genau drei Ziffern („1.960“): als Dezimalzahl 1,96
 * oder mit deutschem Tausenderpunkt 1960. Dann kommen beide Lesarten zurück, die Dezimalzahl zuerst.
 */
export function numberReadings(input: string): number[] {
  const text = input.trim().replace(/[\s %€$]|EURm|EUR|Mio\.?|x$/gi, "").replace(/^−/, "-");
  if (!text) return [];
  const comma = text.lastIndexOf(",");
  const dot = text.lastIndexOf(".");
  const readings: string[] = [];
  if (comma >= 0 && dot >= 0) {
    // Das letzte Trennzeichen ist das Dezimalzeichen, das andere trennt Tausender.
    readings.push(comma > dot ? text.replace(/\./g, "").replace(",", ".") : text.replace(/,/g, ""));
  } else if (comma >= 0) {
    readings.push(text.replace(",", "."));
  } else if (/^[-+]?[1-9]\d{0,2}(\.\d{3}){2,}$/.test(text)) {
    readings.push(text.replace(/\./g, "")); // „12.500.000“: eindeutig Tausenderpunkte
  } else if (/^[-+]?[1-9]\d{0,2}\.\d{3}$/.test(text)) {
    readings.push(text, text.replace(".", ""));
  } else {
    readings.push(text);
  }
  return readings
    .filter((candidate) => /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(candidate))
    .map(Number)
    .filter(Number.isFinite);
}

/** Erste (wahrscheinlichste) Lesart oder null. */
export function parseNumber(input: string): number | null {
  return numberReadings(input)[0] ?? null;
}

export type Score = { score: number; max: number; /** false: offene Aufgabe, noch nicht bewertet */ graded: boolean };

export function scoreTask(task: Task, response: TaskResponse): Score {
  const max = task.points;
  if (task.kind === "mc") {
    const chosen = new Set(response.choice ?? []);
    const correct = task.options.flatMap((option, index) => (option.correct ? [index] : []));
    const right = correct.length === chosen.size && correct.every((index) => chosen.has(index));
    return { score: right ? max : 0, max, graded: true };
  }
  if (task.kind === "zahl") {
    const answer = task.answer;
    const values = response.raw !== undefined ? numberReadings(response.raw) : response.value != null ? [response.value] : [];
    if (answer === null || values.length === 0) return { score: 0, max, graded: true };
    // kleine relative Toleranz gegen Rundungsartefakte; bei „1.960“ zählt jede Lesart
    const ok = values.some((value) => Math.abs(value - answer) <= task.tolerance + Math.abs(answer) * 1e-9);
    return { score: ok ? max : 0, max, graded: true };
  }
  if (!response.met) return { score: 0, max, graded: false };
  const met = new Set(response.met);
  const score = task.rubric.reduce((sum, item, index) => sum + (met.has(index) ? item.points : 0), 0);
  return { score: Math.min(max, score), max, graded: true };
}

/** Bearbeitungszeit zusammen, in Minuten. */
export function taskMinutes(tasks: Task[]): number {
  return tasks.reduce((sum, task) => sum + task.minutes, 0);
}

/** Schlüssel für angefangene Übungen: Kapitelpfad und Zusammenfassung teilen sich den Entwurf. */
export function taskDraftKey(courseId: string, scope: string): string {
  return `recall-aufgaben:${courseId}/${scope}`;
}

/** Letzter Versuch je Aufgabe. */
export function latestAttempts(attempts: TaskAttempt[]): Map<string, TaskAttempt> {
  const latest = new Map<string, TaskAttempt>();
  for (const attempt of attempts) {
    const known = latest.get(attempt.task_id);
    if (!known || attempt.created_at > known.created_at) latest.set(attempt.task_id, attempt);
  }
  return latest;
}

/** Aufgaben, deren letzter Versuch nicht die volle Punktzahl hatte (ohne Vortest). */
export function mistakes(tasks: Task[], attempts: TaskAttempt[]): Task[] {
  const latest = latestAttempts(attempts.filter((a) => a.context !== "vortest"));
  return tasks.filter((task) => {
    const attempt = latest.get(task.id);
    return attempt !== undefined && attempt.score < attempt.max_points;
  });
}

const KIND_ORDER: Record<Task["kind"], number> = { mc: 0, zahl: 1, offen: 2 };

/**
 * Stellt eine Probeklausur zusammen: Klausur- und Übungsaufgaben, zuerst nie bearbeitete, dann
 * falsch gelöste, dann der Rest – bis die Minuten voll sind. Reihenfolge wie in der Klausur:
 * MC, Zahlenfelder, offene Aufgaben.
 */
export function composeExam(
  tasks: Task[],
  attempts: TaskAttempt[],
  minutes: number,
  random: () => number = Math.random,
  chapters?: Set<string>,
): Task[] {
  const latest = latestAttempts(attempts.filter((a) => a.context !== "vortest"));
  const pool = tasks
    .filter((t) => t.purpose !== "vortest")
    .filter((t) => !chapters || t.chapter === null || chapters.has(t.chapter))
    .map((task) => {
      const attempt = latest.get(task.id);
      const rank = !attempt ? 0 : attempt.score < attempt.max_points ? 1 : 2;
      return { task, key: rank + random() };
    })
    .sort((a, b) => a.key - b.key)
    .map((entry) => entry.task);

  const chosen: Task[] = [];
  let used = 0;
  for (const task of pool) {
    if (used >= minutes) break;
    if (used + task.minutes > minutes && chosen.length > 0) continue;
    chosen.push(task);
    used += task.minutes;
  }
  return chosen.sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.position - b.position);
}

const GRADES = ["1,0", "1,3", "1,7", "2,0", "2,3", "2,7", "3,0", "3,3", "3,7", "4,0"];

/**
 * Grobe Note nach der üblichen linearen Skala: 50 % = 4,0, ab 90 % = 1,0, darunter 5,0.
 * Nur Orientierung – die echte Notengrenze legt der Lehrstuhl fest.
 */
export function gradeFromPercent(percent: number): string {
  if (percent < 50) return "5,0";
  if (percent >= 90) return "1,0";
  const step = (90 - 50) / (GRADES.length - 1);
  const index = Math.ceil((90 - percent) / step - 1e-9);
  return GRADES[Math.min(GRADES.length - 1, Math.max(0, index))];
}
