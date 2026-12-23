"use client";

import { useEffect, useState } from "react";
import type { ImageSide } from "@/lib/types";
import { signedUrl } from "./slide-image";

/** Bild im Formular: schon gespeichert (`path`) oder neu und erst beim Speichern hochzuladen (`blob`). */
export type DraftImage = { key: string; side: ImageSide; path?: string; blob?: Blob };

function Thumb({ image }: { image: DraftImage }) {
  const [url, setUrl] = useState<string | null>(null);
  const { blob, path } = image;

  useEffect(() => {
    let active = true;
    let objectUrl: string | null = null;
    if (blob) {
      objectUrl = URL.createObjectURL(blob);
      // eslint-disable-next-line react-hooks/set-state-in-effect -- Objekt-URL gehört zum Lebenszyklus des Effekts
      setUrl(objectUrl);
    } else if (path) {
      signedUrl(path)
        .then((value) => active && setUrl(value))
        .catch(() => {});
    }
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [blob, path]);

  if (!url) return <div className="skeleton h-24 w-24" aria-label="Bild wird geladen" />;
  return (
    // eslint-disable-next-line @next/next/no-img-element -- lokale Vorschau bzw. signierte URL
    <img src={url} alt="" className="h-24 w-auto max-w-48 rounded-lg border border-border bg-white object-contain" />
  );
}

type Props = {
  side: ImageSide;
  images: DraftImage[];
  disabled: boolean;
  onAdd: (files: File[], side: ImageSide) => void;
  onRemove: (key: string) => void;
};

/** Bilder einer Kartenseite: Vorschau, Entfernen und Auswahl (am iPhone auch Kamera und Fotos). */
export function NoteImageField({ side, images, disabled, onAdd, onRemove }: Props) {
  const label = side === "front" ? "Vorderseite" : "Rückseite";
  const own = images.filter((image) => image.side === side);
  return (
    <div className="mt-2 flex flex-wrap items-end gap-3" data-testid={`images-${side}`}>
      {own.map((image, index) => (
        <div key={image.key} className="flex flex-col items-start gap-1" data-testid="image-draft">
          <Thumb image={image} />
          <button
            type="button"
            className="btn btn-sm"
            disabled={disabled}
            onClick={() => onRemove(image.key)}
            aria-label={`Bild ${index + 1} (${label}) entfernen`}
          >
            Entfernen
          </button>
        </div>
      ))}
      <label className="btn btn-sm cursor-pointer focus-within:outline-2 focus-within:outline-offset-2">
        Bild hinzufügen
        <input
          type="file"
          accept="image/*"
          multiple
          className="sr-only"
          disabled={disabled}
          aria-label={`Bild zur ${label} hinzufügen`}
          onChange={(event) => {
            onAdd(Array.from(event.target.files ?? []), side);
            event.target.value = ""; // dieselbe Datei darf erneut gewählt werden
          }}
        />
      </label>
    </div>
  );
}
