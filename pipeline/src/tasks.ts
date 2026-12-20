import { readFileSync } from "node:fs";
import path from "node:path";
import { parseTaskFile, type ImportTaskFile } from "@recall/schema";
import { connect } from "./supabase";
import { findUserId, literal, query, type Target } from "./supabase-cli";

/**
 * Aufgaben (Vortest, Übung, Klausur) prüfen und importieren.
 *   pnpm tasks:validate <datei.tasks.json> [weitere …]
 *   pnpm tasks:import   <datei.tasks.json> [weitere …] [--linked] [--replace]
 * Eine Aufgabe (Kurs + key) wird beim erneuten Import ersetzt. --replace entfernt Aufgaben des
 * Kurses, die in der Datei nicht mehr vorkommen (samt ihren Versuchen).
 */

const [mode, ...rest] = process.argv.slice(2);
const files = rest.filter((arg) => !arg.startsWith("--"));
const viaCli: Target | null = rest.includes("--linked") ? "linked" : null;
const replace = rest.includes("--replace");

if ((mode !== "validate" && mode !== "import") || files.length === 0) {
  console.error("Aufruf: pnpm tasks:validate|tasks:import <datei.tasks.json> [weitere …] [--linked] [--replace]");
  process.exit(1);
}

function read(file: string): ImportTaskFile {
  let data: unknown;
  try {
    data = JSON.parse(readFileSync(path.resolve(process.env.INIT_CWD ?? process.cwd(), file), "utf8"));
  } catch (error) {
    console.error(`✗ ${file}: kein gültiges JSON (${error instanceof Error ? error.message : String(error)})`);
    process.exit(1);
  }
  const result = parseTaskFile(data);
  if (!result.ok) {
    console.error(`✗ ${file}:`);
    for (const issue of result.issues) console.error(`  ${issue.path || "(Datei)"}: ${issue.message}`);
    process.exit(1);
  }
  return result.file;
}

function describe(file: ImportTaskFile): string {
  const count = (filter: (t: ImportTaskFile["tasks"][number]) => boolean) => file.tasks.filter(filter).length;
  const chapters = new Set(file.tasks.map((t) => t.chapter).filter(Boolean)).size;
  const minutes = file.tasks.filter((t) => t.purpose === "klausur").reduce((sum, t) => sum + t.minutes, 0);
  return `${file.course}: ${file.tasks.length} Aufgaben (Vortest ${count((t) => t.purpose === "vortest")}, Übung ${count(
    (t) => t.purpose === "uebung",
  )}, Klausur ${count((t) => t.purpose === "klausur")} ≈ ${minutes} Min.) · MC ${count((t) => t.kind === "mc")}, Zahl ${count(
    (t) => t.kind === "zahl",
  )}, offen ${count((t) => t.kind === "offen")} · ${chapters} Kapitel`;
}

const all = files.map((file) => {
  const data = read(file);
  console.log(`✓ ${file}: ${describe(data)}`);
  return data;
});

if (mode === "import") {
  type Result = { written: number; removed: number };
  for (const data of all) {
    let result: Result;
    if (viaCli) {
      const userId = findUserId(viaCli);
      const json = JSON.stringify(data);
      const tag = "$tsk" + Math.random().toString(36).slice(2, 8) + "$";
      if (json.includes(tag)) throw new Error("Trennzeichen kollidiert");
      const rows = query<{ result: Result | string }>(
        `select public.import_tasks_for(${literal(userId)}::uuid, ${tag}${json}${tag}::jsonb, ${replace}) as result;`,
        viaCli,
      );
      const value = rows[0]?.result;
      result = (typeof value === "string" ? JSON.parse(value) : value) as Result;
    } else {
      const { supabase, userId, target } = await connect();
      console.log(`Ziel: ${target}`);
      const { data: value, error } = await supabase.rpc("import_tasks_for", {
        p_user: userId,
        p_data: data,
        p_replace_course: replace,
      });
      if (error) {
        console.error(`✗ Import fehlgeschlagen: ${error.message}`);
        process.exit(1);
      }
      result = value as Result;
    }
    console.log(`${data.course}: ${result.written} Aufgaben geschrieben, ${result.removed} entfernt.`);
  }
}
