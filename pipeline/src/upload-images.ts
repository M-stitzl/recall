import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { cliPath, findUserId, literal, parseTarget, query, supabase } from "./supabase-cli";

/**
 * Lädt Dateien von Karten in den privaten Speicher und trägt die Speicherpfade ein:
 *  - Folienbilder von Bildkarten (`image` → `image_path`)
 *  - Quellenansichten (`source_view.items[].file` → `.path`): zitierte Folien und Textabschnitte
 *  - Folien in Zusammenfassungen (`*.summary.json`: `images[]` und `citations[].parts[].items[]`)
 *
 *   pnpm cards:upload-images <notes.json> [weitere …] --linked   (Cloud, über dein CLI-Login)
 *   pnpm cards:upload-images <notes.json> [weitere …] --local    (lokale Datenbank)
 *
 * Ablage: slides/<user_id>/<sha256>.<endung>. Gleiche Dateien werden nur einmal hochgeladen.
 */

type SourceItem = { kind: "image" | "text"; label: string; file?: string; path?: string };
type Note = {
  /** Gesetzt bei Zusammenfassungen (`*.summary.json`). */
  markdown?: string;
  images?: { file?: string; path?: string }[];
  citations?: { parts: { items: SourceItem[] }[] }[];
  format?: string;
  image?: string;
  image_path?: string;
  front: string;
  source_view?: { items: SourceItem[] };
};

const CONTENT_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".md": "text/markdown",
  ".txt": "text/plain",
};

const args = process.argv.slice(2);
const files = args.filter((arg) => !arg.startsWith("--"));
if (files.length === 0) {
  console.error("Aufruf: pnpm cards:upload-images <notes.json> [weitere …] --linked|--local");
  process.exit(1);
}
const target = parseTarget(args);
const invokedFrom = process.env.INIT_CWD ?? process.cwd();

/** Netzwerkaussetzer nicht gleich als Fehler werten: so oft wird ein Upload versucht. */
const ATTEMPTS = 4;

let userId: string | null = null;
/** Dateien, die schon im Speicher liegen (Pfad = Inhalts-Hash, also dieselbe Datei). */
let existing = new Set<string>();
const uploaded = new Map<string, string>();
let uploads = 0;

function upload(local: string): string {
  const known = uploaded.get(local);
  if (known) return known;
  if (!existsSync(local)) {
    console.error(`Datei fehlt: ${local}`);
    process.exit(1);
  }
  const extension = path.extname(local).toLowerCase();
  const contentType = CONTENT_TYPES[extension];
  if (!contentType) {
    console.error(`Dateityp nicht erlaubt: ${local}`);
    process.exit(1);
  }
  if (!userId) {
    userId = findUserId(target);
    const rows = query<{ name: string }>(
      `select name from storage.objects where bucket_id = 'slides' and name like ${literal(`${userId}/%`)};`,
      target,
    );
    existing = new Set(rows.map((row) => row.name));
  }
  const hash = createHash("sha256").update(readFileSync(local)).digest("hex");
  const remote = `${userId}/${hash}${extension}`;
  if (existing.has(remote)) {
    console.log(`= ${path.basename(local)} (schon vorhanden)`);
    uploaded.set(local, remote);
    return remote;
  }
  for (let attempt = 1; ; attempt++) {
    try {
      supabase(["storage", "cp", cliPath(local), `ss:///slides/${remote}`, `--${target}`, "--experimental", "--content-type", contentType]);
      uploads += 1;
      console.log(`↑ ${path.basename(local)}`);
      break;
    } catch (error) {
      // Liegt der Pfad schon dort (z. B. als Quelle einer Karte), ist es dieselbe Datei.
      const { stdout, stderr, message } = error as { stdout?: unknown; stderr?: unknown; message?: unknown };
      const output = `${String(stdout ?? "")}${String(stderr ?? "")}${String(message ?? "")}`;
      if (output.includes("KeyAlreadyExists")) {
        console.log(`= ${path.basename(local)} (schon vorhanden)`);
        break;
      }
      if (attempt >= ATTEMPTS || !/TransportError|NetworkError|timeout|ECONN|ENOTFOUND/i.test(output)) throw error;
      console.log(`… ${path.basename(local)}: Netzwerkfehler, Versuch ${attempt + 1} von ${ATTEMPTS}`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, attempt * 2000);
    }
  }
  uploaded.set(local, remote);
  return remote;
}

for (const file of files) {
  const notesPath = path.resolve(invokedFrom, file);
  const notes = JSON.parse(readFileSync(notesPath, "utf8")) as Note[];
  const resolve = (relative: string) => path.resolve(path.dirname(notesPath), relative);
  let changed = 0;

  for (const note of notes) {
    if (note.format === "bild" && note.image && !note.image_path) {
      note.image_path = upload(resolve(note.image));
      changed += 1;
    }
    const cited = (note.citations ?? []).flatMap((citation) => citation.parts.flatMap((part) => part.items));
    for (const item of [...(note.source_view?.items ?? []), ...(note.images ?? []), ...cited]) {
      if (item.file && !item.path) {
        item.path = upload(resolve(item.file));
        changed += 1;
      }
    }
  }

  if (changed > 0) writeFileSync(notesPath, JSON.stringify(notes, null, 2) + "\n", "utf8");
  console.log(`${path.basename(notesPath)}: ${changed} Verweise aktualisiert`);
}
console.log(`${uploads} Dateien hochgeladen (${target}).`);
