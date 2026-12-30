import { readFileSync } from "node:fs";
import path from "node:path";
import { parseSummaries, summaryCitationRefs, summaryHeadings, type ImportSummary } from "@recall/schema";
import { connect } from "./supabase";
import { findUserId, literal, query, type Target } from "./supabase-cli";

/**
 * Zusammenfassungen prüfen und importieren.
 *   pnpm summaries:validate <datei.summary.json> [weitere …]
 *   pnpm summaries:import   <datei.summary.json> [weitere …] [--linked] [--replace]
 * Ein Abschnitt (Kurs + scope) wird beim erneuten Import ersetzt. --replace entfernt zusätzlich
 * Abschnitte des Kurses, die in den übergebenen Dateien nicht mehr vorkommen.
 */

const [mode, ...rest] = process.argv.slice(2);
const files = rest.filter((arg) => !arg.startsWith("--"));
const viaCli: Target | null = rest.includes("--linked") ? "linked" : null;
const replace = rest.includes("--replace");

if ((mode !== "validate" && mode !== "import") || files.length === 0) {
  console.error("Aufruf: pnpm summaries:validate|summaries:import <datei.summary.json> [weitere …] [--linked] [--replace]");
  process.exit(1);
}

function read(file: string): ImportSummary[] {
  let data: unknown;
  try {
    data = JSON.parse(readFileSync(path.resolve(process.env.INIT_CWD ?? process.cwd(), file), "utf8"));
  } catch (error) {
    console.error(`✗ ${file}: kein gültiges JSON (${error instanceof Error ? error.message : String(error)})`);
    process.exit(1);
  }
  const result = parseSummaries(data);
  if (!result.ok) {
    console.error(`✗ ${file}:`);
    for (const issue of result.issues) {
      console.error(`  [${issue.index}] ${issue.path || "(Datei)"}: ${issue.message}`);
    }
    process.exit(1);
  }
  return result.summaries;
}

function describe(summary: ImportSummary): string {
  const words = summary.markdown.split(/\s+/).filter(Boolean).length;
  const sections = summaryHeadings(summary.markdown).filter((h) => h.level === 2).length;
  const warnings: string[] = [];
  if (sections === 0) warnings.push("keine ##-Abschnitte");
  if (!/^>\s/m.test(summary.markdown)) warnings.push("keine Klausurhinweise (> …)");
  const known = new Set(summary.citations.map((citation) => citation.ref));
  const missing = summaryCitationRefs(summary.markdown).filter((ref) => !known.has(ref));
  if (missing.length > 0) warnings.push(`ohne Folien-Button: ${missing.join(" | ")}`);
  return `${summary.course} / ${summary.scope}: ${words} Wörter, ${sections} Abschnitte, ${summary.sources.length} Quellen, ${summary.images.length} Folien, ${summary.citations.length} Quellenangaben${
    warnings.length ? ` – Warnung: ${warnings.join(", ")}` : ""
  }`;
}

const all = files.flatMap((file) => {
  const summaries = read(file);
  for (const summary of summaries) console.log(`✓ ${file}: ${describe(summary)}`);
  return summaries;
});

const notUploaded = all.flatMap((summary) => [
  ...summary.images.filter((image) => !image.path).map((image) => `${summary.scope}: ${image.ref}`),
  ...summary.citations.flatMap((citation) =>
    citation.parts.flatMap((part) =>
      part.items.filter((item) => !item.path).map((item) => `${summary.scope}: ${part.label}, ${item.label}`),
    ),
  ),
]);
if (mode === "import" && notUploaded.length > 0) {
  console.error(`✗ ${notUploaded.length} Folien noch nicht hochgeladen (erst pipeline/quellen.py, dann pnpm cards:upload-images <datei> --linked):`);
  for (const line of notUploaded) console.error(`  ${line}`);
  process.exit(1);
}

if (mode === "import") {
  type Result = { written: number; removed: number };
  let result: Result;
  if (viaCli) {
    const userId = findUserId(viaCli);
    const json = JSON.stringify(all);
    const tag = "$sum" + Math.random().toString(36).slice(2, 8) + "$";
    if (json.includes(tag)) throw new Error("Trennzeichen kollidiert");
    const rows = query<{ result: Result | string }>(
      `select public.import_summaries_for(${literal(userId)}::uuid, ${tag}${json}${tag}::jsonb, ${replace}) as result;`,
      viaCli,
    );
    const value = rows[0]?.result;
    result = (typeof value === "string" ? JSON.parse(value) : value) as Result;
  } else {
    const { supabase, userId, target } = await connect();
    console.log(`Ziel: ${target}`);
    const { data, error } = await supabase.rpc("import_summaries_for", {
      p_user: userId,
      p_summaries: all,
      p_replace_course: replace,
    });
    if (error) {
      console.error(`✗ Import fehlgeschlagen: ${error.message}`);
      process.exit(1);
    }
    result = data as Result;
  }
  console.log(`${result.written} Abschnitte geschrieben, ${result.removed} entfernt. In der App: Kurs → „Zusammenfassung“.`);
}
