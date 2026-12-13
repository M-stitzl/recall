import { pendingImageUploads, pendingSourceUploads, type ImportNote } from "@recall/schema";
import { findUserId, literal, query, type Target } from "./supabase-cli";
import { readNotes, summarize } from "./validate";

/**
 * Gleicht einen Kurs mit dem vollständigen neuen Kartensatz ab (z. B. nach einem Formatwechsel):
 *  1. Notes mit gleichem Inhalt (Frage + Antwort) behalten Status und Lernstand und bekommen die
 *     neuen Zusatzfelder (Erklärung, Schritte, Kartentyp, Relevanz, Tags, Priorität, Quelle).
 *  2. Notes des Kurses, die im Kartensatz fehlen, werden verworfen (Karten und Logs bleiben).
 *  3. Neue Notes kommen als Entwürfe in die Freigabe.
 *
 *   pnpm cards:sync "<Kurs>" <notes.json> [weitere …] [--linked|--local]           Probelauf
 *   pnpm cards:sync "<Kurs>" <notes.json> [weitere …] [--linked|--local] --apply   ausführen
 *
 * Alle Dateien des Kurses übergeben: Was fehlt, gilt als ersetzt.
 */

const REASON = "Ersetzt durch Kartenformat v3";

const args = process.argv.slice(2);
const positional = args.filter((arg) => !arg.startsWith("--"));
const [course, ...files] = positional;
const target: Target = args.includes("--local") ? "local" : "linked";
const apply = args.includes("--apply");
if (!course || files.length === 0) {
  console.error('Aufruf: pnpm cards:sync "<Kurs>" <notes.json> [weitere …] [--linked|--local] [--apply]');
  process.exit(1);
}

const notes: ImportNote[] = [];
for (const file of files) {
  const batch = readNotes(file);
  const foreign = batch.filter((note) => note.course !== course);
  if (foreign.length > 0) {
    console.error(`✗ ${file}: ${foreign.length} Notes gehören nicht zum Kurs „${course}“.`);
    process.exit(1);
  }
  if (pendingImageUploads(batch) + pendingSourceUploads(batch) > 0) {
    console.error(`✗ ${file}: Bilder oder Quellen noch nicht hochgeladen. Erst: pnpm cards:upload-images "${file}" --${target}`);
    process.exit(1);
  }
  notes.push(...batch);
}
console.log(`Kartensatz: ${summarize(notes)}`);

const userId = findUserId(target);
const tag = "$syn" + Math.random().toString(36).slice(2, 8) + "$";
const json = JSON.stringify(notes);
if (json.includes(tag)) throw new Error("Trennzeichen kollidiert");
const payload = `${tag}${json}${tag}::jsonb`;

type Retired = { id: string; status: string; format: string | null; front: string };
const retired = query<Retired>(
  `select * from public.retire_notes_for(${literal(userId)}::uuid, ${literal(course)}, ${payload}, ${literal(REASON)}, ${apply});`,
  target,
);

console.log(`\n${apply ? "Verworfen" : "Würde verwerfen"}: ${retired.length} Notes`);
for (const note of retired) {
  const front = note.front.replace(/\s+/g, " ").slice(0, 100);
  console.log(`  - [${note.status} · ${note.format ?? "–"}] ${front}`);
}

if (!apply) {
  console.log(`\nProbelauf (${target}). Mit --apply ausführen.`);
  process.exit(0);
}

const refreshed = query<{ updated: number }>(
  `select public.refresh_notes_for(${literal(userId)}::uuid, ${payload}) as updated;`,
  target,
);
console.log(`Aktualisiert (Lernstand erhalten): ${Number(refreshed[0]?.updated ?? 0)} Notes`);

type Result = { inserted: number; duplicates: number };
const imported = query<{ result: Result | string }>(
  `select public.import_notes_for(${literal(userId)}::uuid, ${payload}) as result;`,
  target,
);
const value = imported[0]?.result;
const result = (typeof value === "string" ? JSON.parse(value) : value) as Result;
console.log(`Neu als Entwurf: ${result.inserted} · schon vorhanden: ${result.duplicates}`);
console.log("Die Entwürfe warten jetzt in der App unter „Freigabe“.");
