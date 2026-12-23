"use client";

import { useState, type ClipboardEvent, type FormEvent } from "react";
import { clozeOrdinals } from "@recall/schema";
import type { NoteContent } from "@/lib/data";
import { MAX_NOTE_IMAGES, prepareImage, removeNoteImages, uploadNoteImage } from "@/lib/note-images";
import type { ImageSide } from "@/lib/types";
import { CardText } from "./card-text";
import { NoteImageField, type DraftImage } from "./note-image-field";

export const EMPTY_NOTE: NoteContent = {
  type: "basic",
  front: "",
  back: "",
  extra: "",
  source_ref: "",
  tags: [],
  priority: "mittel",
  relevance: "",
  images: [],
};

function validate(note: NoteContent, hasBackImage: boolean): string | null {
  if (!note.front.trim()) return "Die Vorderseite darf nicht leer sein.";
  if (note.type === "cloze" && clozeOrdinals(note.front).length === 0) {
    return "Eine Cloze-Karte braucht mindestens eine Lücke, z. B. {{c1::Antwort}}.";
  }
  if (note.type === "basic" && !note.back.trim() && !hasBackImage) {
    return "Die Rückseite braucht einen Text oder ein Bild.";
  }
  return null;
}

type Props = {
  initial: NoteContent;
  submitLabel: string;
  onSubmit: (note: NoteContent) => Promise<void>;
  onCancel?: () => void;
};

export function NoteForm({ initial, submitLabel, onSubmit, onCancel }: Props) {
  const [note, setNote] = useState<NoteContent>(initial);
  const [tagText, setTagText] = useState(initial.tags.join(", "));
  const [images, setImages] = useState<DraftImage[]>(() =>
    initial.images.map((image) => ({ ...image, key: image.path })),
  );
  const [preparing, setPreparing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function patch(change: Partial<NoteContent>) {
    setNote((previous) => ({ ...previous, ...change }));
  }

  /** Bereitet Bilder vor und merkt sie vor; hochgeladen wird erst beim Speichern. */
  async function addImages(files: File[], side: ImageSide) {
    if (files.length === 0) return;
    if (images.length + files.length > MAX_NOTE_IMAGES) {
      setError(`Höchstens ${MAX_NOTE_IMAGES} Bilder pro Karte.`);
      return;
    }
    setError(null);
    setPreparing(true);
    try {
      for (const file of files) {
        const blob = await prepareImage(file);
        setImages((previous) => [...previous, { key: crypto.randomUUID(), side, blob }]);
      }
    } catch (imageError) {
      setError(imageError instanceof Error ? imageError.message : String(imageError));
    } finally {
      setPreparing(false);
    }
  }

  /** Screenshot mit Strg+V: kommt auf die Vorderseite, wenn der Cursor dort steht, sonst auf die Rückseite. */
  function paste(event: ClipboardEvent) {
    const files = Array.from(event.clipboardData.files).filter((file) => file.type.startsWith("image/"));
    // Text aus Word & Co. bringt oft zusätzlich ein Bild mit – dann ist der Text gemeint.
    if (files.length === 0 || busy || preparing || event.clipboardData.getData("text/plain")) return;
    event.preventDefault();
    void addImages(files, (event.target as HTMLElement).id === "note-front" ? "front" : "back");
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || preparing) return;
    const result: NoteContent = {
      ...note,
      front: note.front.trim(),
      tags: tagText
        .split(",")
        .map((tag) => tag.trim())
        .filter(Boolean),
    };
    const problem = validate(result, images.some((image) => image.side === "back"));
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const saved: NoteContent["images"] = [];
      for (const image of images) {
        let path = image.path;
        if (!path && image.blob) {
          const uploaded = await uploadNoteImage(image.blob);
          path = uploaded;
          // Schlägt danach etwas fehl, lädt der nächste Versuch dieses Bild nicht noch einmal hoch.
          setImages((previous) => previous.map((item) => (item.key === image.key ? { ...item, path: uploaded } : item)));
        }
        if (path) saved.push({ path, side: image.side });
      }
      await onSubmit({ ...result, images: saved });
      // Erst löschen, wenn die Karte ohne die Bilder gespeichert ist.
      void removeNoteImages(initial.images.filter((old) => !saved.some((image) => image.path === old.path)));
    } catch (submitError) {
      const message = submitError instanceof Error ? submitError.message : String(submitError);
      setError(
        message.includes("duplicate key")
          ? "Diese Karte gibt es in dem Kurs bereits."
          : message,
      );
    } finally {
      setBusy(false);
    }
  }

  const imageField = {
    images,
    disabled: busy || preparing,
    onAdd: (files: File[], side: ImageSide) => void addImages(files, side),
    onRemove: (key: string) => setImages((previous) => previous.filter((image) => image.key !== key)),
  };

  return (
    <form
      onSubmit={submit}
      className="space-y-4"
      onPaste={paste}
      onKeyDown={(event) => {
        if (event.key === "Escape" && onCancel) {
          event.preventDefault();
          onCancel();
        }
        if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          event.currentTarget.requestSubmit();
        }
      }}
    >
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label htmlFor="note-type" className="label">Typ</label>
          <select
            id="note-type"
            className="field"
            value={note.type}
            onChange={(e) => patch({ type: e.target.value as NoteContent["type"] })}
          >
            <option value="basic">Basic (Frage / Antwort)</option>
            <option value="cloze">Cloze (Lückentext)</option>
          </select>
        </div>
        <div>
          <label htmlFor="note-priority" className="label">Priorität</label>
          <select
            id="note-priority"
            className="field"
            value={note.priority}
            onChange={(e) => patch({ priority: e.target.value as NoteContent["priority"] })}
          >
            <option value="hoch">hoch</option>
            <option value="mittel">mittel</option>
            <option value="niedrig">niedrig</option>
          </select>
        </div>
      </div>

      <div>
        <label htmlFor="note-front" className="label">
          {note.type === "cloze" ? "Text mit Lücken – {{c1::Antwort}}" : "Vorderseite"}
        </label>
        <textarea
          id="note-front"
          className="field"
          rows={4}
          autoFocus
          value={note.front}
          onChange={(e) => patch({ front: e.target.value })}
        />
        <NoteImageField side="front" {...imageField} />
      </div>

      <div>
        <label htmlFor="note-back" className="label">
          {note.type === "cloze" ? "Rückseite (optional)" : "Rückseite"}
        </label>
        <textarea
          id="note-back"
          className="field"
          rows={3}
          value={note.back}
          onChange={(e) => patch({ back: e.target.value })}
        />
        <NoteImageField side="back" {...imageField} />
      </div>

      <div>
        <label htmlFor="note-extra" className="label">Zusatz (optional)</label>
        <textarea
          id="note-extra"
          className="field"
          rows={2}
          value={note.extra}
          onChange={(e) => patch({ extra: e.target.value })}
        />
      </div>

      <div>
        <label htmlFor="note-relevance" className="label">Warum prüfungsrelevant? (optional, 1 Satz)</label>
        <input
          id="note-relevance"
          className="field"
          value={note.relevance}
          onChange={(e) => patch({ relevance: e.target.value })}
        />
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label htmlFor="note-source" className="label">Quelle (z. B. Folie 12)</label>
          <input
            id="note-source"
            className="field"
            value={note.source_ref}
            onChange={(e) => patch({ source_ref: e.target.value })}
          />
        </div>
        <div>
          <label htmlFor="note-tags" className="label">Tags (mit Komma)</label>
          <input
            id="note-tags"
            className="field"
            value={tagText}
            onChange={(e) => setTagText(e.target.value)}
          />
        </div>
      </div>

      {note.front.trim() && (
        <div className="rounded-xl border border-dashed border-border p-4">
          <p className="label">Vorschau</p>
          <CardText text={note.front} highlightAll={note.type === "cloze"} />
          {note.back.trim() && (
            <>
              <hr className="my-3 border-border" />
              <CardText text={note.back} />
            </>
          )}
        </div>
      )}

      <p className="text-xs text-muted">
        Formeln mit <code>$…$</code> oder <code>$$…$$</code> (LaTeX). Speichern mit <kbd>Strg</kbd>+
        <kbd>Enter</kbd>. Screenshots lassen sich mit <kbd>Strg</kbd>+<kbd>V</kbd> einfügen.
      </p>

      {error && <p role="alert" className="text-sm text-again">{error}</p>}

      <div className="flex gap-2">
        <button type="submit" className="btn btn-primary" disabled={busy || preparing}>
          {busy ? "Speichert …" : preparing ? "Bild wird vorbereitet …" : submitLabel}
        </button>
        {onCancel && (
          <button type="button" className="btn" onClick={onCancel}>
            Abbrechen
          </button>
        )}
      </div>
    </form>
  );
}
