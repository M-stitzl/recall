import { getSupabase } from "./supabase";
import type { NoteImage } from "./types";

/**
 * Eigene Bilder auf Karten. Dateien liegen im privaten Bucket „slides“ unter <user_id>/karten/.
 * Jedes Bild wird vor dem Hochladen im Browser neu kodiert: kleiner, und ohne Metadaten wie den
 * Aufnahmeort von Handyfotos.
 */

export const MAX_NOTE_IMAGES = 6;
/** Längste Kante nach dem Verkleinern – reicht für lesbare Folien und Notizen. */
export const MAX_IMAGE_EDGE = 2000;
/** Größere PNG (meist Fotos) werden als JPEG gespeichert; der Bucket erlaubt höchstens 5 MB. */
const MAX_PNG_BYTES = 1_500_000;

/** Zielgröße mit gleichem Seitenverhältnis; vergrößert wird nie. */
export function fitWithin(width: number, height: number, edge = MAX_IMAGE_EDGE): { width: number; height: number } {
  const scale = Math.min(1, edge / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

function encode(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("Das Bild konnte nicht verarbeitet werden."))),
      type,
      quality,
    ),
  );
}

/** Verkleinert und kodiert ein Bild neu: PNG bleibt PNG (scharfe Screenshots), alles andere wird JPEG. */
export async function prepareImage(file: Blob): Promise<Blob> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("Dieses Bildformat kann der Browser nicht lesen. Bitte JPG, PNG oder WebP verwenden.");
  }
  const { width, height } = fitWithin(bitmap.width, bitmap.height);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Das Bild konnte nicht verarbeitet werden.");
  // Weißer Grund: JPEG kennt keine Transparenz, und dunkle Schrift bliebe im Dunkelmodus unlesbar.
  context.fillStyle = "#fff";
  context.fillRect(0, 0, width, height);
  context.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();

  if (file.type === "image/png") {
    const png = await encode(canvas, "image/png");
    if (png.size <= MAX_PNG_BYTES) return png;
  }
  return encode(canvas, "image/jpeg", 0.88);
}

/** Lädt ein vorbereitetes Bild in den eigenen Ordner und gibt den Speicherpfad zurück. */
export async function uploadNoteImage(blob: Blob): Promise<string> {
  const supabase = getSupabase();
  const { data } = await supabase.auth.getSession();
  if (!data.session) throw new Error("Nicht angemeldet");
  const extension = blob.type === "image/png" ? "png" : "jpg";
  const path = `${data.session.user.id}/karten/${crypto.randomUUID()}.${extension}`;
  const { error } = await supabase.storage.from("slides").upload(path, blob, { contentType: blob.type });
  if (error) throw new Error(`Das Bild konnte nicht hochgeladen werden (${error.message}).`);
  return path;
}

/** Entfernt nicht mehr verwendete Dateien. Ein Fehler lässt nur eine verwaiste Datei zurück. */
export async function removeNoteImages(images: NoteImage[]): Promise<void> {
  if (images.length === 0) return;
  await getSupabase()
    .storage.from("slides")
    .remove(images.map((image) => image.path))
    .catch(() => {});
}
