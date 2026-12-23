"use client";

import { useEffect, useRef, useState } from "react";
import { getSupabase } from "@/lib/supabase";
import type { Occlusion } from "@/lib/types";

/** Folienbilder liegen im privaten Speicher; Links sind kurzlebig und werden je Sitzung gemerkt. */
const LINK_LIFETIME_S = 15 * 60;
const cache = new Map<string, { url: string; expires: number }>();

export async function signedUrl(path: string): Promise<string> {
  const hit = cache.get(path);
  if (hit && hit.expires > Date.now() + 60_000) return hit.url;
  const { data, error } = await getSupabase().storage.from("slides").createSignedUrl(path, LINK_LIFETIME_S);
  if (error || !data) throw new Error(error?.message ?? "Kein Link erhalten");
  cache.set(path, { url: data.signedUrl, expires: Date.now() + LINK_LIFETIME_S * 1000 });
  return data.signedUrl;
}

/** Nach so vielen automatischen neuen Versuchen erscheint die Fehlermeldung. */
const MAX_RETRIES = 2;

/** Lädt den Link schon vorab (z. B. für die nächste Karte der Session). */
export function prefetchSlide(path: string | null | undefined): void {
  if (path) void signedUrl(path).catch(() => {});
}

type Props = {
  path: string;
  /** Verdeckter Bereich einer Bildkarte; ohne Angabe wird die ganze Folie gezeigt. */
  occlusion?: Occlusion | null;
  /** true = Bereich verdeckt (Vorderseite), false = aufgedeckt und markiert (Rückseite). */
  hidden?: boolean;
  alt: string;
  /** Eigene Bilder: höchstens Originalgröße und Bildschirmhöhe statt voller Breite. */
  natural?: boolean;
};

export function SlideImage({ path, occlusion, hidden = false, alt, natural = false }: Props) {
  const [state, setState] = useState<{ path: string; url: string | null; loaded: boolean; error: string | null }>({
    path,
    url: null,
    loaded: false,
    error: null,
  });
  // Jeder Versuch holt einen frischen Link; `retries` zählt die automatischen Versuche in Folge.
  const [attempt, setAttempt] = useState(0);
  const retries = useRef(0);

  useEffect(() => {
    let active = true;
    signedUrl(path)
      .then((url) => active && setState({ path, url, loaded: false, error: null }))
      .catch((error: unknown) =>
        active &&
        setState({ path, url: null, loaded: false, error: error instanceof Error ? error.message : String(error) }),
      );
    return () => {
      active = false;
    };
  }, [path, attempt]);

  useEffect(() => {
    retries.current = 0;
  }, [path]);

  // Die App lag länger im Hintergrund: iOS verwirft Bilder und lädt sie neu, der alte Link gilt dann nicht mehr.
  useEffect(() => {
    function onVisible() {
      const hit = cache.get(path);
      if (document.visibilityState === "visible" && hit && hit.expires <= Date.now()) setAttempt((n) => n + 1);
    }
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [path]);

  function retry() {
    cache.delete(path);
    setState({ path, url: null, loaded: false, error: null });
    setAttempt((n) => n + 1);
  }

  /** Das Bild selbst lud nicht (abgelaufener Link, Funkloch): nie eine leere weiße Fläche stehen lassen. */
  function onImageError() {
    if (retries.current < MAX_RETRIES) {
      retries.current += 1;
      retry();
    } else {
      cache.delete(path);
      setState({ path, url: null, loaded: false, error: "Verbindung prüfen" });
    }
  }

  const current = state.path === path ? state : { url: null, loaded: false, error: null };

  if (current.error) {
    return (
      <div role="alert" className="rounded-lg bg-surface-2 p-4 text-sm text-again">
        <p>Das Bild konnte nicht geladen werden ({current.error}).</p>
        <button
          type="button"
          className="btn btn-sm mt-3"
          onClick={() => {
            retries.current = 0;
            retry();
          }}
        >
          Erneut laden
        </button>
      </div>
    );
  }

  const box = occlusion
    ? {
        left: `${occlusion.x * 100}%`,
        top: `${occlusion.y * 100}%`,
        width: `${occlusion.w * 100}%`,
        height: `${occlusion.h * 100}%`,
      }
    : null;

  return (
    <figure className={`relative overflow-hidden rounded-lg border border-border bg-white ${natural && current.loaded ? "mx-auto w-fit max-w-full" : ""}`} data-testid="slide-image">
      {current.url && (
        // eslint-disable-next-line @next/next/no-img-element -- signierte, kurzlebige URL aus dem privaten Speicher
        <img
          key={current.url}
          src={current.url}
          alt={alt}
          onLoad={() => {
            retries.current = 0;
            setState((previous) => (previous.path === path ? { ...previous, loaded: true } : previous));
          }}
          onError={onImageError}
          className={
            !current.loaded
              ? "absolute h-0 w-0"
              : natural
                ? "block h-auto max-h-[70dvh] w-auto max-w-full"
                : "block h-auto w-full"
          }
          draggable={false}
        />
      )}
      {!current.loaded && (
        <div className="skeleton aspect-[4/3] w-full rounded-none" aria-label="Bild wird geladen" />
      )}
      {current.loaded && box && (
        <div
          aria-hidden="true"
          data-testid={hidden ? "occlusion-hidden" : "occlusion-revealed"}
          className={
            hidden
              ? "absolute flex items-center justify-center rounded-[3px] bg-marker text-sm font-bold text-marker-ink shadow-[0_0_0_2px_var(--marker-ink)]"
              : "absolute rounded-[3px] bg-marker/25 shadow-[0_0_0_3px_var(--marker)]"
          }
          style={box}
        >
          {hidden && "?"}
        </div>
      )}
    </figure>
  );
}
