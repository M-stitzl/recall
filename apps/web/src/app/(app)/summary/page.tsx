"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useMemo, useState } from "react";
import { summaryHeadings } from "@recall/schema";
import { EmptyState, ErrorNote, Loading, PageHeader, formatDate } from "@/components/ui";
import { fetchCourses, fetchSummaries } from "@/lib/data";
import { useQuery } from "@/lib/hooks";
import { renderMarkdown } from "@/lib/render";
import type { Summary } from "@/lib/types";

/** Ein Abschnitt: Inhaltsverzeichnis, Text, ausgewertete Quellen. */
function SummaryBody({ summary }: { summary: Summary }) {
  // renderMarkdown escaped allen Text; die Zusammenfassung enthält kein HTML (Schema-Prüfung beim Import).
  const html = useMemo(() => renderMarkdown(summary.markdown, { anchors: true }), [summary.markdown]);
  const headings = useMemo(() => summaryHeadings(summary.markdown), [summary.markdown]);

  return (
    <article className="min-w-0">
      {headings.length > 2 && (
        <details className="mb-6 border-y border-border py-3" open>
          <summary className="cursor-pointer text-sm font-semibold text-muted">Inhalt</summary>
          <ol className="mt-2 space-y-1 text-sm">
            {headings.map((heading) => (
              <li key={heading.slug} className={heading.level === 3 ? "pl-4" : undefined}>
                <a className="link" href={`#${heading.slug}`}>
                  {heading.text}
                </a>
              </li>
            ))}
          </ol>
        </details>
      )}
      <div className="summary-text" data-testid="summary-text" dangerouslySetInnerHTML={{ __html: html }} />
      <footer className="mt-10 border-t border-border pt-4 text-xs text-muted break-words">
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
  const current = summaries.find((s) => s.scope === selected) ?? summaries[0];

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
        <>
          {summaries.length > 1 && (
            <div className="mb-6 flex flex-wrap gap-2" role="tablist" aria-label="Abschnitt wählen">
              {summaries.map((summary) => (
                <button
                  key={summary.scope}
                  type="button"
                  role="tab"
                  aria-selected={summary.scope === current.scope}
                  className={`btn btn-sm ${summary.scope === current.scope ? "btn-primary" : ""}`}
                  onClick={() => {
                    setSelected(summary.scope);
                    window.scrollTo({ top: 0 });
                  }}
                >
                  {summary.title}
                </button>
              ))}
            </div>
          )}
          <SummaryBody key={current.scope} summary={current} />
        </>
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
