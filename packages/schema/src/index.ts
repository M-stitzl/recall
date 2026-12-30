import { z } from "zod";

/**
 * Festes Schema für das Import-JSON der Karten-Pipeline.
 * Wird von der Web-App (Upload) und vom CLI (pipeline/) gemeinsam genutzt.
 */

export const NOTE_TYPES = ["basic", "cloze"] as const;
export const PRIORITIES = ["hoch", "mittel", "niedrig"] as const;
export const SOURCE_KINDS = ["folien", "uebung", "altklausur", "sonstiges"] as const;

export type ClozeMatch = {
  /** Position von „{{“ und direkt hinter „}}“. */
  start: number;
  end: number;
  ordinal: number;
  answer: string;
  hint?: string;
};

/**
 * Findet Cloze-Lücken wie {{c1::Antwort}} oder {{c2::Antwort::Hinweis}}.
 * Zählt geschweifte Klammern mit, damit Formeln in der Lücke funktionieren:
 * In {{c1::$\frac{a}{\text{b}}$}} schließt erst das „}}“ auf Klammertiefe 0 die Lücke.
 * „\{“ und „\}“ (escapte Klammern in LaTeX) zählen nicht.
 */
export function findClozes(text: string): ClozeMatch[] {
  const found: ClozeMatch[] = [];
  const opener = /\{\{c(\d+)::/g;
  let match: RegExpExecArray | null;
  while ((match = opener.exec(text))) {
    const bodyStart = match.index + match[0].length;
    let depth = 0;
    let hintAt = -1;
    let end = -1;
    for (let i = bodyStart; i < text.length; i++) {
      const char = text[i];
      if (char === "\\") {
        i++; // escapte Zeichen überspringen
      } else if (char === "{") {
        depth++;
      } else if (char === "}") {
        if (depth === 0 && text[i + 1] === "}") {
          end = i;
          break;
        }
        depth = Math.max(0, depth - 1);
      } else if (depth === 0 && hintAt < 0 && char === ":" && text[i + 1] === ":") {
        hintAt = i;
        i++;
      }
    }
    if (end < 0) continue; // nicht geschlossen: als normaler Text stehen lassen
    const answer = text.slice(bodyStart, hintAt >= 0 ? hintAt : end);
    const hint = hintAt >= 0 ? text.slice(hintAt + 2, end) : undefined;
    found.push({ start: match.index, end: end + 2, ordinal: Number(match[1]), answer, hint });
    opener.lastIndex = end + 2;
  }
  return found;
}

/** Ersetzt jede Lücke durch das Ergebnis von `replace`. */
export function replaceClozes(text: string, replace: (cloze: ClozeMatch) => string): string {
  let result = "";
  let last = 0;
  for (const cloze of findClozes(text)) {
    result += text.slice(last, cloze.start) + replace(cloze);
    last = cloze.end;
  }
  return result + text.slice(last);
}

export function clozeOrdinals(text: string): number[] {
  return [...new Set(findClozes(text).map((cloze) => cloze.ordinal))].sort((a, b) => a - b);
}

const selfCheckSchema = z.object({
  ok: z.boolean(),
  issues: z.array(z.string().trim().min(1)).default([]),
});

/**
 * Kartentypen für den Kartenmix (Zielwerte siehe pipeline/prompts/cards.md):
 *  - warum: Konzeptfrage (Warum/Wie), kurze Antwort, Begründung in `extra` (Typ basic)
 *  - cloze: Formel oder Fachbegriff mit Kontext, genau 1 Lücke (Typ cloze)
 *  - anwendung: Rechnung mit eigenen Zahlen, optional mehrstufig über `steps` (Typ basic)
 *  - bild: verdecktes Element in einer Grafik
 *  - vergleich: zwei oder mehr Verfahren/Begriffe abgrenzen (Typ basic)
 *  - falle: Aussage zum Beurteilen (richtig/falsch über `verdict`), Begründung auf der Rückseite
 */
export const NOTE_FORMATS = ["warum", "cloze", "anwendung", "bild", "vergleich", "falle"] as const;
export type NoteFormat = (typeof NOTE_FORMATS)[number];

/** Höchstzahl an Lösungsschritten einer Rechnung. */
export const MAX_STEPS = 12;

/** Höchstzahl an Wörtern einer Cloze-Karte (ohne Cloze-Syntax). */
export const CLOZE_MAX_WORDS = 20;

/** Text einer Cloze-Karte ohne Syntax: {{c1::Antwort::Hinweis}} → Antwort. */
export function clozePlainText(text: string): string {
  return replaceClozes(text, (cloze) => cloze.answer);
}

export function wordCount(text: string): number {
  return text
    .replace(/\$\$?[^$]*\$\$?/g, " Formel ")
    .split(/\s+/)
    .filter((word) => /[\p{L}\p{N}]/u.test(word)).length;
}

/** Anzahl der Lücken-Vorkommen (nicht nur der Nummern). */
export function clozeCount(text: string): number {
  return findClozes(text).length;
}

/** Grobe Satzzählung für die Regel „Antwort in höchstens 2 Sätzen“ (Warnung, kein Fehler). */
export function sentenceCount(text: string): number {
  const cleaned = text
    .replace(/\$\$?[^$]*\$\$?/g, "x")
    .replace(/\b(e\.g|i\.e|c\.p|vs|incl|approx|etc|z\.B|bzw|ca|inkl|p\.a)\./gi, "x")
    .replace(/\d+\.\d+/g, "x");
  return cleaned.split(/[.!?]+(?:\s|$)/).filter((part) => part.trim().length > 0).length;
}

const fraction = z.number().min(0).max(1);

/** Verdeckter Bereich einer Bildkarte: Ecke oben links (x, y) und Größe (w, h), relativ 0..1. */
export const occlusionSchema = z
  .object({ x: fraction, y: fraction, w: fraction.positive(), h: fraction.positive() })
  .refine((r) => r.x + r.w <= 1.0001 && r.y + r.h <= 1.0001, "Abdeckung ragt über das Bild hinaus");

export type Occlusion = z.infer<typeof occlusionSchema>;

/**
 * Quellenansicht einer Karte: die zitierten Folien (ganze Folie als Bild) oder der zitierte
 * Textabschnitt. `file` ist der lokale Pfad (relativ zur notes-Datei), `path` der Pfad im
 * privaten Speicher nach dem Hochladen.
 */
export const sourceItemSchema = z
  .object({
    kind: z.enum(["image", "text"]),
    label: z.string().trim().min(1),
    file: z.string().trim().min(1).optional(),
    path: z.string().trim().min(1).optional(),
  })
  .refine((item) => item.file || item.path, "Quellenansicht ohne Datei");

export const sourceViewSchema = z.object({ items: z.array(sourceItemSchema).min(1) });
export type SourceView = z.infer<typeof sourceViewSchema>;

type UploadCheck = { format: string; image_path?: string; source_view?: SourceView };

/** Bildkarten, deren Bild noch nicht im privaten Speicher liegt (vor dem Import hochladen). */
export function pendingImageUploads(notes: UploadCheck[]): number {
  return notes.filter((n) => n.format === "bild" && !n.image_path).length;
}

/** Quellenansichten mit Dateien, die noch nicht hochgeladen sind. */
export function pendingSourceUploads(notes: UploadCheck[]): number {
  return notes.filter((n) => n.source_view?.items.some((item) => !item.path)).length;
}

export const importNoteSchema = z
  .object({
    /** Kartentyp für den Mix. */
    format: z.enum(NOTE_FORMATS, { message: "Kartentyp fehlt: warum, cloze, anwendung oder bild" }),
    /** Ein Satz: warum die Karte laut Prüfungsprofil prüfungsrelevant ist. */
    warum_relevant: z.string().trim().min(1, "warum_relevant fehlt (1 Satz Bezug zum Prüfungsprofil)"),
    course: z.string().trim().min(1, "Kursname fehlt"),
    source: z.string().trim().min(1, "Quelle (Datei) ist Pflicht"),
    source_ref: z.string().trim().min(1, "Quellenverweis (z. B. „Folie 12“) ist Pflicht"),
    type: z.enum(NOTE_TYPES),
    front: z.string().trim().min(1, "Vorderseite fehlt"),
    back: z.string().default(""),
    extra: z.string().default(""),
    tags: z.array(z.string().trim().min(1)).default([]),
    priority: z.enum(PRIORITIES).default("mittel"),
    week: z.string().trim().min(1).optional(),
    source_kind: z.enum(SOURCE_KINDS).optional(),
    source_title: z.string().trim().min(1).optional(),
    source_hash: z.string().trim().min(1).optional(),
    /** Ergebnis der Selbstprüfung (zweiter Claude-Durchlauf). */
    check: selfCheckSchema.optional(),
    /** Bildkarte: lokaler Pfad des Folienbilds (relativ zum Kursordner), vor dem Hochladen. */
    image: z.string().trim().min(1).optional(),
    /** Bildkarte: Pfad im privaten Speicher („<user_id>/<sha256>.png“), nach dem Hochladen. */
    image_path: z.string().trim().min(1).optional(),
    /** Bildkarte: verdeckter Bereich, relativ zur Bildgröße. */
    occlusion: occlusionSchema.optional(),
    /** Zitierte Folien bzw. Textabschnitte zum Nachschlagen (Button „Quelle anzeigen“). */
    source_view: sourceViewSchema.optional(),
    /** Rechnung: Lösungsschritte, in der Lernsession nacheinander aufgedeckt; `back` ist das Ergebnis. */
    steps: z.array(z.string().trim().min(1, "Leerer Lösungsschritt")).max(MAX_STEPS, `Höchstens ${MAX_STEPS} Lösungsschritte`).optional(),
    /** Falle: true, wenn die Aussage auf der Vorderseite richtig ist. */
    verdict: z.boolean().optional(),
  })
  .superRefine((note, ctx) => {
    if (note.format === "bild") {
      if (note.type !== "basic") {
        ctx.addIssue({ code: "custom", path: ["type"], message: "Bildkarte braucht type „basic“ (Frage + Antwort)" });
      }
      if (!note.occlusion) {
        ctx.addIssue({ code: "custom", path: ["occlusion"], message: "Bildkarte ohne verdeckten Bereich" });
      }
      if (!note.image && !note.image_path) {
        ctx.addIssue({ code: "custom", path: ["image"], message: "Bildkarte ohne Bild" });
      }
    } else if (note.image || note.image_path || note.occlusion) {
      ctx.addIssue({ code: "custom", path: ["format"], message: "Bild und Abdeckung nur bei Kartentyp „bild“" });
    }
    if (note.steps && note.format !== "anwendung") {
      ctx.addIssue({ code: "custom", path: ["steps"], message: "Lösungsschritte nur bei Kartentyp „anwendung“" });
    }
    if (note.steps?.length === 1) {
      ctx.addIssue({ code: "custom", path: ["steps"], message: "Ein einzelner Schritt gehört in die Rückseite, nicht in „steps“" });
    }
    if (note.format === "falle" && note.verdict === undefined) {
      ctx.addIssue({ code: "custom", path: ["verdict"], message: "Falle braucht „verdict“: true (Aussage richtig) oder false (falsch)" });
    }
    if (note.format !== "falle" && note.verdict !== undefined) {
      ctx.addIssue({ code: "custom", path: ["verdict"], message: "„verdict“ nur bei Kartentyp „falle“" });
    }
    if (note.format === "cloze" && note.type !== "cloze") {
      ctx.addIssue({ code: "custom", path: ["type"], message: "Kartentyp „cloze“ braucht type „cloze“" });
    }
    if (note.format !== "cloze" && note.format !== "bild" && note.type !== "basic") {
      ctx.addIssue({
        code: "custom",
        path: ["type"],
        message: `Kartentyp „${note.format}“ ist eine Frage mit Antwort (type „basic“), kein Lückentext`,
      });
    }
    if (note.format === "cloze" && note.type === "cloze") {
      if (clozeCount(note.front) !== 1) {
        ctx.addIssue({
          code: "custom",
          path: ["front"],
          message: "Cloze-Karte: genau eine Lücke (1 Lücke = 1 Kernbegriff)",
        });
      }
      const words = wordCount(clozePlainText(note.front));
      if (words > CLOZE_MAX_WORDS) {
        ctx.addIssue({
          code: "custom",
          path: ["front"],
          message: `Cloze-Karte zu lang: ${words} Wörter (höchstens ${CLOZE_MAX_WORDS})`,
        });
      }
    }
    if (note.type === "cloze") {
      const ordinals = clozeOrdinals(note.front);
      if (ordinals.length === 0) {
        ctx.addIssue({
          code: "custom",
          path: ["front"],
          message: "Cloze-Note ohne Lücke ({{c1::…}})",
        });
      }
      if (ordinals.some((n) => n < 1 || n > 20)) {
        ctx.addIssue({
          code: "custom",
          path: ["front"],
          message: "Cloze-Nummern müssen zwischen c1 und c20 liegen",
        });
      }
    } else {
      if (note.back.trim().length === 0) {
        ctx.addIssue({
          code: "custom",
          path: ["back"],
          message: "Basic-Note braucht eine Rückseite",
        });
      }
      if (clozeOrdinals(note.front).length > 0) {
        ctx.addIssue({
          code: "custom",
          path: ["front"],
          message: "Basic-Note enthält Cloze-Syntax – Typ „cloze“ gemeint?",
        });
      }
    }
  });

export const importFileSchema = z.array(importNoteSchema).min(1, "Die Datei enthält keine Notes");

export type ImportNote = z.infer<typeof importNoteSchema>;
export type ImportNoteInput = z.input<typeof importNoteSchema>;

export type ImportIssue = { index: number; path: string; message: string };

export type ParseResult =
  | { ok: true; notes: ImportNote[] }
  | { ok: false; issues: ImportIssue[] };

/** Prüft bereits geparstes JSON gegen das Schema und liefert lesbare Fehler. */
export function parseImport(data: unknown): ParseResult {
  // Erlaubt sowohl ein Array als auch { "notes": [...] }.
  const candidate =
    data !== null && typeof data === "object" && !Array.isArray(data) && "notes" in data
      ? (data as { notes: unknown }).notes
      : data;

  const result = importFileSchema.safeParse(candidate);
  if (result.success) {
    return { ok: true, notes: result.data };
  }
  return {
    ok: false,
    issues: result.error.issues.map((issue) => {
      const [index, ...rest] = issue.path;
      return {
        index: typeof index === "number" ? index : -1,
        path: rest.join("."),
        message: issue.message,
      };
    }),
  };
}

/** Wie parseImport, aber für rohen Text (Datei-Upload, Zwischenablage). */
export function parseImportText(text: string): ParseResult {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    return {
      ok: false,
      issues: [
        {
          index: -1,
          path: "",
          message: `Kein gültiges JSON: ${error instanceof Error ? error.message : String(error)}`,
        },
      ],
    };
  }
  return parseImport(data);
}

// ---------------------------------------------------------------------------
// Zusammenfassungen (Lernskripte je Kurs und Abschnitt)
// ---------------------------------------------------------------------------

/** Höchstlänge einer Zusammenfassung in Zeichen (wie die Prüfung in der Datenbank). */
export const SUMMARY_MAX_CHARS = 200_000;

/** Abschnittsschlüssel: klein, Ziffern und Bindestriche, z. B. „00-kurs“ oder „04-investment-process-i“. */
export const SUMMARY_SCOPE_PATTERN = /^[a-z0-9][a-z0-9-]{0,79}$/;

/** Höchstzahl eingebundener Folien je Abschnitt (wie die Prüfung in der Datenbank). */
export const SUMMARY_MAX_IMAGES = 40;

/** Folienverweis im Markdown: eine eigene Zeile `![Beschriftung](Ordner/Datei.pdf#12)`. */
export const SUMMARY_IMAGE_LINE = /^!\[([^\]\n]{1,200})\]\(([^()\n]+#\d{1,4})\)$/;

/** Speicherpfad eines hochgeladenen Bildes: <user_id>/<sha256>.<endung> im Bucket „slides“. */
export const SLIDE_PATH_PATTERN = /^[0-9a-f-]{36}\/[0-9a-f]{64}\.(png|jpe?g|webp)$/;

export const summaryImageSchema = z.object({
  ref: z.string().trim().regex(/^[^()\n]+#\d{1,4}$/, "ref: „<Quelle>#<Folie>“, z. B. „05 Woche/VL05.pdf#6“"),
  label: z.string().trim().max(200).default(""),
  file: z.string().trim().min(1).optional(),
  path: z.string().trim().regex(SLIDE_PATH_PATTERN, "path: <user_id>/<sha256>.png").optional(),
});

export type SummaryImage = z.infer<typeof summaryImageSchema>;

/** Alle Folienverweise eines Markdown-Texts (Zeilen der Form `![Beschriftung](ref)`). */
export function summaryImageRefs(markdown: string): { label: string; ref: string }[] {
  return markdown
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => SUMMARY_IMAGE_LINE.exec(line.trim()))
    .filter((match): match is RegExpExecArray => match !== null)
    .map((match) => ({ label: match[1].trim(), ref: match[2].trim() }));
}

/** Höchstzahl der Quellenangaben je Abschnitt (wie die Prüfung in der Datenbank). */
export const SUMMARY_MAX_CITATIONS = 150;

/**
 * Quellenangabe `*(Tut3 F21; IceLake F12)*` im Text: je Teil ein Button, der die zitierten Folien
 * bzw. den Textabschnitt einblendet. Teile ohne `items` (z. B. ein Paper) bleiben Text.
 */
export const summaryCitationSchema = z.object({
  /** Text zwischen `*(` und `)*`, genau wie im Markdown. */
  ref: z.string().trim().min(1).max(300),
  parts: z
    .array(z.object({ label: z.string().trim().min(1).max(200), items: z.array(sourceItemSchema).max(40).default([]) }))
    .min(1)
    .max(10),
});

const SUMMARY_CITATION = /\*\(([^()*\n]+)\)\*/g;

/** Alle Quellenangaben eines Textes, ohne Wiederholungen. */
export function summaryCitationRefs(markdown: string): string[] {
  return [...new Set([...markdown.matchAll(SUMMARY_CITATION)].map((match) => match[1].trim()))];
}

/** Ersetzt jede Quellenangabe durch das Ergebnis von `replace`. */
export function replaceSummaryCitations(text: string, replace: (ref: string) => string): string {
  return text.replace(SUMMARY_CITATION, (_all, ref: string) => replace(ref.trim()));
}

export const importSummarySchema = z
  .object({
    course: z.string().trim().min(1, "Kursname fehlt"),
    scope: z
      .string()
      .trim()
      .regex(SUMMARY_SCOPE_PATTERN, "scope: nur a–z, 0–9 und Bindestriche, z. B. „00-kurs“"),
    title: z.string().trim().min(1, "Titel fehlt"),
    position: z.number().int().min(0).max(999).default(0),
    markdown: z
      .string()
      .trim()
      .min(200, "Zusammenfassung zu kurz (mindestens 200 Zeichen)")
      .max(SUMMARY_MAX_CHARS, `Zusammenfassung zu lang (höchstens ${SUMMARY_MAX_CHARS} Zeichen)`),
    /** Ausgewertete Quellen (Dateipfade relativ zum Kursordner). */
    sources: z.array(z.string().trim().min(1)).min(1, "Mindestens eine Quelle angeben"),
    /**
     * Eingebundene Folien: das Markdown verweist mit einer eigenen Zeile `![Beschriftung](<ref>)`
     * darauf. `file` ist das lokal erzeugte Bild (pipeline/quellen.py), `path` der Speicherpfad
     * nach dem Hochladen (`pnpm cards:upload-images`).
     */
    images: z.array(summaryImageSchema).max(SUMMARY_MAX_IMAGES, `Höchstens ${SUMMARY_MAX_IMAGES} Folien je Abschnitt`).default([]),
    /** Quellenangaben mit ihren Folien, erzeugt von pipeline/quellen.py. */
    citations: z.array(summaryCitationSchema).max(SUMMARY_MAX_CITATIONS).default([]),
  })
  .superRefine((summary, ctx) => {
    if (/<\/?[a-z][a-z0-9-]*(\s[^<>]*)?\/?>/i.test(summary.markdown)) {
      ctx.addIssue({ code: "custom", path: ["markdown"], message: "Kein HTML im Markdown – nur Markdown-Syntax" });
    }
    const known = new Set<string>();
    summary.images.forEach((image, index) => {
      if (known.has(image.ref)) {
        ctx.addIssue({ code: "custom", path: ["images", index, "ref"], message: `Folie „${image.ref}“ doppelt in images` });
      }
      known.add(image.ref);
    });
    for (const ref of summaryImageRefs(summary.markdown)) {
      if (!known.has(ref.ref)) {
        ctx.addIssue({ code: "custom", path: ["markdown"], message: `Folie „${ref.ref}“ fehlt in images` });
      }
    }
  });

export const importSummaryFileSchema = z
  .array(importSummarySchema)
  .min(1, "Die Datei enthält keine Zusammenfassung")
  .superRefine((items, ctx) => {
    const seen = new Set<string>();
    items.forEach((item, index) => {
      const key = `${item.course}\u0000${item.scope}`;
      if (seen.has(key)) {
        ctx.addIssue({ code: "custom", path: [index, "scope"], message: `scope „${item.scope}“ doppelt` });
      }
      seen.add(key);
    });
  });

export type ImportSummary = z.infer<typeof importSummarySchema>;

export type SummaryParseResult =
  | { ok: true; summaries: ImportSummary[] }
  | { ok: false; issues: ImportIssue[] };

/** Prüft das JSON einer `*.summary.json` (Array oder einzelnes Objekt). */
export function parseSummaries(data: unknown): SummaryParseResult {
  const candidate = Array.isArray(data) ? data : [data];
  const result = importSummaryFileSchema.safeParse(candidate);
  if (result.success) return { ok: true, summaries: result.data };
  return {
    ok: false,
    issues: result.error.issues.map((issue) => {
      const [index, ...rest] = issue.path;
      return { index: typeof index === "number" ? index : -1, path: rest.join("."), message: issue.message };
    }),
  };
}

/** Überschriften (## und ###) einer Zusammenfassung – für das Inhaltsverzeichnis. */
export function summaryHeadings(markdown: string): { level: 2 | 3; text: string; slug: string }[] {
  const used = new Map<string, number>();
  const headings: { level: 2 | 3; text: string; slug: string }[] = [];
  for (const line of markdown.replace(/\r\n/g, "\n").split("\n")) {
    const match = /^(#{2,3})\s+(.+?)\s*#*$/.exec(line.trim());
    if (!match) continue;
    const text = match[2].replace(/\*\*/g, "").replace(/`/g, "");
    headings.push({ level: match[1].length as 2 | 3, text, slug: uniqueSlug(text, used) });
  }
  return headings;
}

/** Anker für eine Überschrift; doppelte Überschriften bekommen -2, -3 … */
export function uniqueSlug(text: string, used: Map<string, number>): string {
  const base =
    text
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/ß/g, "ss")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "abschnitt";
  const count = (used.get(base) ?? 0) + 1;
  used.set(base, count);
  return count === 1 ? base : `${base}-${count}`;
}
export * from "./tasks";
