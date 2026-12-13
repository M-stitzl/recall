import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { readNotes } from "./validate";

/**
 * Abdeckungsprüfung: Hat jede inhaltliche Folie (bzw. jedes Blatt) einer Quelle Karten oder eine
 * begründete Auslassung? Grundlage ist `kurse/<kurs>/_karten/abdeckung.json`:
 *
 *   {
 *     "04 MDP/03_MDP.pdf": {
 *       "1-3": "ohne Karte: Titel und Agenda",
 *       "4-20": "karten",
 *       "Blatt Cover": "ohne Karte: Deckblatt"
 *     }
 *   }
 *
 * Schlüssel: PDF-Seite („7“), Bereich („4-20“) oder Abschnittstitel („Blatt Cover“).
 * Wert: „karten“ oder eine Begründung, warum der Abschnitt keine Karte bekommt.
 *
 *   pnpm cards:coverage "kurse/<kurs>"
 */

type Manifest = { sources: { file_path: string; kind: string; extract_path?: string }[] };
type Map = Record<string, Record<string, string>>;

const dir = process.argv[2];
if (!dir) {
  console.error('Aufruf: pnpm cards:coverage "kurse/<kurs>"');
  process.exit(1);
}
const courseDir = path.resolve(process.env.INIT_CWD ?? process.cwd(), dir);
const manifest = JSON.parse(readFileSync(path.join(courseDir, "manifest.json"), "utf8")) as Manifest;
const mapFile = path.join(courseDir, "_karten", "abdeckung.json");
const map: Map = existsSync(mapFile) ? (JSON.parse(readFileSync(mapFile, "utf8")) as Map) : {};

// Notes je Quelle zählen (alle *.notes.json im Kursordner, ohne Archivordner)
const notesPerSource = new Map<string, number>();
const karten = path.join(courseDir, "_karten");
for (const name of readdirSync(karten)) {
  if (!name.endsWith(".notes.json")) continue;
  for (const note of readNotes(path.join(karten, name))) {
    notesPerSource.set(note.source, (notesPerSource.get(note.source) ?? 0) + 1);
  }
}

/** Abschnitte einer Extrakt-Datei: Seitennummer bzw. Titel und ob sie Inhalt haben. */
function sections(markdown: string): { key: string; page: number | null; empty: boolean }[] {
  const parts = markdown.split(/^## /m).slice(1);
  return parts.map((part) => {
    const [heading, ...body] = part.split("\n");
    const folie = /^Folie (\d+)$/.exec(heading.trim());
    const text = body
      .filter((line) => !line.startsWith("![") && !/^\s*\d*\s*$/.test(line))
      .join(" ")
      .trim();
    return { key: heading.trim(), page: folie ? Number(folie[1]) : null, empty: text.length < 20 };
  });
}

function lookup(entries: Record<string, string>, key: string, page: number | null): string | undefined {
  if (entries[key] !== undefined) return entries[key];
  if (page === null) return undefined;
  for (const [range, value] of Object.entries(entries)) {
    const match = /^(\d+)(?:\s*[-–]\s*(\d+))?$/.exec(range.trim());
    if (!match) continue;
    const from = Number(match[1]);
    const to = match[2] ? Number(match[2]) : from;
    if (page >= from && page <= to) return value;
  }
  return undefined;
}

/** Seitenliste kompakt: 4, 5, 6, 9 → „4–6, 9“. */
function compact(pages: string[]): string {
  const nums = pages.map(Number);
  if (nums.some(Number.isNaN)) return pages.join(", ");
  const out: string[] = [];
  for (let i = 0; i < nums.length; i++) {
    let j = i;
    while (j + 1 < nums.length && nums[j + 1] === nums[j] + 1) j++;
    out.push(i === j ? `${nums[i]}` : `${nums[i]}–${nums[j]}`);
    i = j;
  }
  return out.join(", ");
}

let gaps = 0;
for (const source of manifest.sources) {
  if (!source.extract_path) continue;
  const extract = path.join(courseDir, source.extract_path);
  if (!existsSync(extract)) continue;
  const entries = map[source.file_path];
  const notes = notesPerSource.get(source.file_path) ?? 0;
  const all = sections(readFileSync(extract, "utf8")).filter((s) => !s.empty);
  if (!entries) {
    console.log(`·  ${source.file_path} (${source.kind}): keine Abdeckungsangabe, ${notes} Notes`);
    gaps += all.length;
    continue;
  }
  const missing = all.filter((s) => lookup(entries, s.key, s.page) === undefined);
  const covered = all.filter((s) => lookup(entries, s.key, s.page) === "karten").length;
  const skipped = all.length - missing.length - covered;
  const mark = missing.length === 0 ? "✓" : "✗";
  console.log(
    `${mark}  ${source.file_path}: ${covered} mit Karten, ${skipped} begründet ausgelassen, ${missing.length} offen · ${notes} Notes`,
  );
  if (missing.length > 0) {
    console.log(`     offen: ${compact(missing.map((s) => (s.page === null ? s.key : String(s.page))))}`);
  }
  if (covered > 0 && notes === 0) console.log("     ✗ Abschnitte als „karten“ markiert, aber keine Notes zu dieser Quelle");
  gaps += missing.length;
}

console.log(gaps === 0 ? "\nAlle inhaltlichen Abschnitte sind abgedeckt." : `\n${gaps} Abschnitte ohne Karte und ohne Begründung.`);
process.exit(gaps === 0 ? 0 : 1);
