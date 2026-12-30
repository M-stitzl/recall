"use client";

import { useEffect, useRef, useState } from "react";
import type { SourceItem } from "@/lib/types";
import { SlideImage, prefetchSlide } from "./slide-image";
import { SourceText } from "./source-viewer";
import { Icon } from "./ui";

/**
 * Zitierte Folien einer Quellenangabe über dem Text: immer eine Folie in voller Breite, bei
 * mehreren mit Blättern (Buttons oder Pfeiltasten). Die Leseposition darunter bleibt stehen.
 */
export function CitationDialog({ label, items, onClose }: { label: string; items: SourceItem[]; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [index, setIndex] = useState(0);
  const item = items[index];
  const next = items[index + 1];

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  useEffect(() => {
    if (next?.kind === "image") prefetchSlide(next.path);
  }, [next]);

  const move = (step: number) => setIndex((value) => Math.min(items.length - 1, Math.max(0, value + step)));

  return (
    <dialog
      ref={ref}
      className="citation-dialog"
      aria-label={`Quelle: ${label}`}
      data-testid="citation-dialog"
      onClose={onClose}
      onClick={(event) => {
        // Klick auf den abgedunkelten Rand schließt (Ziel ist dann der Dialog selbst).
        if (event.target === event.currentTarget) event.currentTarget.close();
      }}
      onKeyDown={(event) => {
        if (event.key === "ArrowRight") move(1);
        if (event.key === "ArrowLeft") move(-1);
      }}
    >
      <div className="p-3 md:p-4">
        <header className="mb-3 flex items-center justify-between gap-3">
          <p className="min-w-0 text-sm font-semibold">{label}</p>
          <button type="button" className="btn btn-sm shrink-0" onClick={() => ref.current?.close()}>
            Schließen
          </button>
        </header>
        {item.kind === "image" ? (
          <SlideImage key={item.path} path={item.path} alt={`${label}: ${item.label}`} />
        ) : (
          <SourceText item={item} />
        )}
        {items.length > 1 && (
          <nav className="mt-3 flex items-center justify-between gap-3" aria-label="Folien blättern">
            <button type="button" className="btn btn-sm" disabled={index === 0} onClick={() => move(-1)}>
              <Icon name="back" size={16} /> Zurück
            </button>
            <p className="text-center text-sm tabular-nums text-muted" aria-live="polite" data-testid="citation-position">
              {item.label} · {index + 1} von {items.length}
            </p>
            <button type="button" className="btn btn-sm" disabled={!next} onClick={() => move(1)}>
              Weiter <Icon name="forward" size={16} />
            </button>
          </nav>
        )}
      </div>
    </dialog>
  );
}
