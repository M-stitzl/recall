"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useState } from "react";
import { summaryHeadings } from "@recall/schema";
import { EmptyState, ErrorNote, Loading, PageHeader, formatDate } from "@/components/ui";
import { fetchCourses, fetchSummaries } from "@/lib/data";
import { useQuery } from "@/lib/hooks";
import { renderMarkdown } from "@/lib/render";
import type { Summary } from "@/lib/types";

type Heading = { level: 2 | 3; text: string; slug: string };

/**
 * Inhaltsverzeichnis eines Abschnitts. In der Seitenleiste (`active` gesetzt) ruhig gesetzt:
 * die gerade gelesene Überschrift bekommt einen Markerstrich am Rand.
 */
function Toc({ headings, active }: { headings: Heading[]; active?: string | null }) {
  const sidebar = active !== undefined;
  return (
    <ol className={sidebar ? "space-y-0.5 border-l border-border text-sm" : "space-y-1 text-sm"}>
      {headings.map((heading) => {
        const on = sidebar && active === heading.slug;
        const deep = heading.level === 3;
        return (
          <li key={heading.slug} className={!sidebar && deep ? "pl-4" : undefined}>
            <a
              className={
                sidebar
                  ? `-ml-px block border-l-2 py-0.5 transition-colors duration-150 ${deep ? "pl-6" : "pl-3"} ${
                      on
                        ? "border-marker font-semibold text-foreground"
                        : "border-transparent text-muted hover:text-foreground"
                    }`
                  : "link"
              }
              aria-current={on ? "location" : undefined}
              href={`#${heading.slug}`}
            >
              {heading.text}
            </a>
          </li>
        );
      })}
    </ol>
  );
}

/** Abstand der Leseposition unter dem oberen Rand (Desktop-Kopfzeile plus Luft). */
const READ_LINE = 96;

/**
 * Überschrift, in deren Abschnitt man gerade liest (für die Seitenleiste am Desktop):
 * die letzte Überschrift oberhalb der Leselinie; am Seitenende immer die letzte.
 * `key` wechselt mit dem angezeigten Text, damit nichts aus dem vorigen Abschnitt stehen bleibt.
 */
function useActiveHeading(slugs: string[], key: string): string | null {
  const [state, setState] = useState<{ key: string; slug: string | null }>({ key: "", slug: null });
  const joined = slugs.join("|");
  useEffect(() => {
    const ids = joined ? joined.split("|") : [];
    if (ids.length === 0) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      const atBottom = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2;
      let slug: string | null = ids[0];
      if (atBottom) slug = ids[ids.length - 1];
      else {
        for (const id of ids) {
          const el = document.getElementById(id);
          if (el && el.getBoundingClientRect().top <= READ_LINE) slug = id;
        }
      }
      setState((prev) => (prev.key === key && prev.slug === slug ? prev : { key, slug }));
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    schedule();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    window.addEventListener("hashchange", schedule);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      window.removeEventListener("hashchange", schedule);
    };
  }, [joined, key]);
  return state.key === key ? state.slug : null;
}

/** Ein Abschnitt: Inhaltsverzeichnis (nur schmal), Text, ausgewertete Quellen. */
function SummaryBody({ summary, headings }: { summary: Summary; headings: Heading[] }) {
  // renderMarkdown escaped allen Text; die Zusammenfassung enthält kein HTML (Schema-Prüfung beim Import).
  const html = useMemo(() => renderMarkdown(summary.markdown, { anchors: true }), [summary.markdown]);

  return (
    <article className="min-w-0">
      {headings.length > 2 && (
        <details className="mb-6 border-y border-border py-3 lg:hidden" open>
          <summary className="cursor-pointer text-sm font-semibold text-muted">Inhalt</summary>
          <div className="mt-2">
            <Toc headings={headings} />
          </div>
        </details>
      )}
      <div className="summary-text" data-testid="summary-text" dangerouslySetInnerHTML={{ __html: html }} />
      <footer className="mt-10 max-w-[68ch] border-t border-border pt-4 text-xs text-muted break-words">
        <p>Erstellt am {formatDate(summary.generated_at)} aus {summary.sources.length} Quellen:</p>
        <ul className="mt-1 list-disc pl-5">
          {summary.sources.map((source) => (
            <li key={source}>{source}</li>
          ))}
        </ul>
      </footer>
    </article>
  );
}

function SummaryDetail() {
  const courseId = useSearchParams().get("id") ?? "";
  const { data, error, loading, reload } = useQuery(async () => {
    const [courses, summaries] = await Promise.all([fetchCourses(), fetchSummaries(courseId)]);
    return { course: courses.find((c) => c.id === courseId) ?? null, summaries };
  }, courseId);
  const [selected, setSelected] = useState<string | null>(null);
  const current = data?.summaries.find((s) => s.scope === selected) ?? data?.summaries[0];
  const headings = useMemo(() => (current ? summaryHeadings(current.markdown) : []), [current]);
  // Kurs und Abschnitt zusammen: ein anderer Kurs mit gleichem Abschnitt rendert neuen Text.
  const textKey = current ? `${courseId}/${current.scope}/${current.generated_at}` : "";
  const active = useActiveHeading(
    headings.map((h) => h.slug),
    textKey,
  );

  if (loading) return <Loading />;
  if (error || !data) return <ErrorNote message={error ?? "Unbekannter Fehler"} onRetry={reload} />;
  if (!data.course) {
    return (
      <EmptyState title="Kurs nicht gefunden">
        <Link href="/courses" className="link">
          Zur Kursliste
        </Link>
      </EmptyState>
    );
  }

  const { course, summaries } = data;
  const choose = (scope: string) => {
    setSelected(scope);
    window.scrollTo({ top: 0 });
  };

  return (
    <>
      <PageHeader
        title="Zusammenfassung"
        subtitle={
          <Link href={`/course?id=${course.id}`} className="link">
            {course.name}
          </Link>
        }
      />

      {!current ? (
        <EmptyState title="Noch keine Zusammenfassung">
          Zusammenfassungen entstehen in der Pipeline aus allen Kursunterlagen (Befehl
          „/zusammenfassung“) und kommen mit „pnpm summaries:import“ hierher.
        </EmptyState>
      ) : (
        <div className="lg:grid lg:grid-cols-[15rem_minmax(0,1fr)] lg:gap-12">
          {/* Desktop: Abschnitte und Inhaltsverzeichnis bleiben beim Lesen stehen. */}
          <aside className="hidden lg:block" aria-label="Navigation in der Zusammenfassung">
            <div className="sticky top-20 max-h-[calc(100dvh-6rem)] overflow-y-auto pb-6 pr-1">
              {summaries.length > 1 && (
                <div
                  className="flex flex-col gap-0.5"
                  role="tablist"
                  aria-label="Abschnitt wählen"
                >
                  {summaries.map((summary) => {
                    const on = summary.scope === current.scope;
                    return (
                      <button
                        key={summary.scope}
                        type="button"
                        role="tab"
                        aria-selected={on}
                        className={`rounded-md px-3 py-1.5 text-left text-sm transition-colors duration-150 ${
                          on ? "bg-marker font-semibold text-marker-ink" : "text-muted hover:bg-surface-2 hover:text-foreground"
                        }`}
                        onClick={() => choose(summary.scope)}
                      >
                        {summary.title}
                      </button>
                    );
                  })}
                </div>
              )}
              {headings.length > 2 && (
                <nav aria-label="Inhalt" className={summaries.length > 1 ? "mt-5 border-t border-border pt-4" : undefined}>
                  <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">Inhalt</p>
                  <Toc headings={headings} active={active ?? null} />
                </nav>
              )}
            </div>
          </aside>

          <div className="min-w-0">
            {summaries.length > 1 && (
              <div className="mb-6 flex flex-wrap gap-2 lg:hidden" role="tablist" aria-label="Abschnitt wählen">
                {summaries.map((summary) => (
                  <button
                    key={summary.scope}
                    type="button"
                    role="tab"
                    aria-selected={summary.scope === current.scope}
                    className={`btn btn-sm ${summary.scope === current.scope ? "btn-primary" : ""}`}
                    onClick={() => choose(summary.scope)}
                  >
                    {summary.title}
                  </button>
                ))}
              </div>
            )}
            <SummaryBody key={textKey} summary={current} headings={headings} />
          </div>
        </div>
      )}
    </>
  );
}

export default function SummaryPage() {
  return (
    <Suspense fallback={<Loading />}>
      <SummaryDetail />
    </Suspense>
  );
}
