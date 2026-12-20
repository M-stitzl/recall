import { z } from "zod";

/**
 * Aufgaben für Kapitelpfad und Klausurmodus (`kurse/<Kurs>/_aufgaben/aufgaben.tasks.json`).
 *  - purpose: vortest (kurz, blind vor dem Lesen), uebung (Klausurniveau im Kapitel),
 *             klausur (Pool für Probeklausuren)
 *  - kind:    mc (Optionen, eine oder mehrere richtig), zahl (Ergebnis mit Toleranz),
 *             offen (freie Antwort, Bewertung nach Punkteschema)
 */

export const TASK_PURPOSES = ["vortest", "uebung", "klausur"] as const;
export const TASK_KINDS = ["mc", "zahl", "offen"] as const;
export type TaskPurpose = (typeof TASK_PURPOSES)[number];
export type TaskKind = (typeof TASK_KINDS)[number];

const SLUG = /^[a-z0-9][a-z0-9-]{0,79}$/;
const HTML = /<\/?[a-z][a-z0-9-]*(\s[^<>]*)?\/?>/i;
const text = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((value) => !HTML.test(value), "Kein HTML – nur Markdown und Formeln");

export const taskOptionSchema = z.object({
  text: text(1000),
  correct: z.boolean(),
  /** Kurze Begründung, warum die Option richtig oder falsch ist. */
  why: text(1000).optional(),
});

export const rubricItemSchema = z.object({
  criterion: text(500),
  points: z.number().int().min(1).max(50),
});

export const importTaskSchema = z
  .object({
    key: z.string().trim().regex(/^[a-z0-9][a-z0-9-]{0,99}$/, "key: Kleinbuchstaben, Ziffern, Bindestriche"),
    chapter: z.string().trim().regex(SLUG, "chapter: scope eines Kapitels der Zusammenfassung").nullable().default(null),
    purpose: z.enum(TASK_PURPOSES),
    kind: z.enum(TASK_KINDS),
    prompt: text(20_000),
    options: z.array(taskOptionSchema).max(8).default([]),
    answer: z.number().finite().optional(),
    tolerance: z.number().min(0).default(0),
    unit: z.string().trim().max(40).default(""),
    solution: text(40_000),
    rubric: z.array(rubricItemSchema).max(12).default([]),
    points: z.number().int().min(1).max(100),
    minutes: z.number().int().min(1).max(120),
    source_ref: z.string().trim().max(300).default(""),
  })
  .superRefine((task, ctx) => {
    if (task.kind === "mc") {
      if (task.options.length < 2) ctx.addIssue({ code: "custom", path: ["options"], message: "MC braucht mindestens 2 Optionen" });
      if (!task.options.some((o) => o.correct)) ctx.addIssue({ code: "custom", path: ["options"], message: "Mindestens eine Option muss richtig sein" });
    } else if (task.options.length > 0) {
      ctx.addIssue({ code: "custom", path: ["options"], message: "Optionen nur bei kind = mc" });
    }
    if (task.kind === "zahl" && task.answer === undefined) {
      ctx.addIssue({ code: "custom", path: ["answer"], message: "Zahlenaufgabe braucht answer" });
    }
    if (task.kind === "offen") {
      const sum = task.rubric.reduce((total, item) => total + item.points, 0);
      if (task.rubric.length === 0) ctx.addIssue({ code: "custom", path: ["rubric"], message: "Offene Aufgabe braucht ein Punkteschema" });
      else if (sum !== task.points) ctx.addIssue({ code: "custom", path: ["points"], message: `points (${task.points}) ≠ Summe des Punkteschemas (${sum})` });
    } else if (task.rubric.length > 0) {
      ctx.addIssue({ code: "custom", path: ["rubric"], message: "Punkteschema nur bei kind = offen" });
    }
    if (task.purpose !== "klausur" && !task.chapter) {
      ctx.addIssue({ code: "custom", path: ["chapter"], message: "Vortest und Übung gehören zu einem Kapitel" });
    }
  });

export const importTaskFileSchema = z
  .object({
    course: z.string().trim().min(1),
    exam: z
      .object({
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "exam.date: JJJJ-MM-TT").optional(),
        minutes: z.number().int().min(10).max(300).optional(),
      })
      .default({}),
    tasks: z.array(importTaskSchema).min(1, "Die Datei enthält keine Aufgaben"),
  })
  .superRefine((file, ctx) => {
    const seen = new Set<string>();
    file.tasks.forEach((task, index) => {
      if (seen.has(task.key)) ctx.addIssue({ code: "custom", path: ["tasks", index, "key"], message: `key „${task.key}“ doppelt` });
      seen.add(task.key);
    });
  });

export type ImportTask = z.infer<typeof importTaskSchema>;
export type ImportTaskFile = z.infer<typeof importTaskFileSchema>;

export type TaskParseResult =
  | { ok: true; file: ImportTaskFile }
  | { ok: false; issues: { path: string; message: string }[] };

export function parseTaskFile(data: unknown): TaskParseResult {
  const result = importTaskFileSchema.safeParse(data);
  if (result.success) return { ok: true, file: result.data };
  return {
    ok: false,
    issues: result.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
  };
}
