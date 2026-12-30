"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { CitationDialog } from "@/components/citation-dialog";
import { signedUrl } from "@/components/slide-image";
import { TaskSet } from "@/components/task-set";
import { summaryHeadings } from "@recall/schema";
import { EmptyState, ErrorNote, Loading, PageHeader, formatDate } from "@/components/ui";
import { fetchCourses, fetchSummaries, fetchTasks, saveChapterProgress } from "@/lib/data";
import { useQuery } from "@/lib/hooks";
import { renderMarkdown } from "@/lib/render";
import { taskDraftKey, taskMinutes } from "@/lib/tasks";
import type { SourceItem, Summary, Task } from "@/lib/types";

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

const EXERCISES: Heading = { level: 2, text: "Übungen auf Klausurniveau", slug: "uebungen" };

/** Klausuraufgaben am Ende eines Kapitels – dieselben wie im letzten Schritt des Kapitelpfads. */
function Exercises({ courseId, scope, tasks }: { courseId: string; scope: string; tasks: Task[] }) {
  return (
    <section className="mt-10 max-w-3xl border-t border-border pt-6 print:hidden" data-testid="summary-exercises">
      <h2 id={EXERCISES.slug} className="scroll-mt-20 text-[1.3125rem] font-semibold leading-tight tracking-[-0.01em]">
        {EXERCISES.text}
      </h2>
      <p className="mb-5 mt-1 text-sm text-muted">
        {tasks.length} {tasks.length === 1 ? "Aufgabe" : "Aufgaben"}, zusammen etwa {taskMinutes(tasks)} Minuten. Rechne
        ohne Unterlagen; Eingaben bleiben auf diesem Gerät erhalten, bis du speicherst.
      </p>
      <TaskSet
        tasks={tasks}
        context="kapitel"
        draftKey={taskDraftKey(courseId, scope)}
        submitLabel="Ergebnis speichern"
        onSaved={async () => {
          await saveChapterProgress(courseId, scope, { step: ["aufgabe", true] });
        }}
      />
    </section>
  );
}

/** Ein Abschnitt: Inhaltsverzeichnis (nur schmal), Text, ausgewertete Quellen. */
function SummaryBody({
  summary,
  headings,
  print = false,
}: {
  summary: Summary;
  headings: Heading[];
  /** Druckfassung: ohne Inhaltsverzeichnis und ohne Anker (die Bildschirmfassung hat dieselben ids). */
  print?: boolean;
}) {
  // renderMarkdown escaped allen Text; die Zusammenfassung enthält kein HTML (Schema-Prüfung beim Import).
  const html = useMemo(
    () =>
      renderMarkdown(summary.markdown, {
        anchors: !print,
        images: new Map((summary.images ?? []).map((image) => [image.ref, image])),
        citations: new Map((summary.citations ?? []).map((citation) => [citation.ref, citation])),
      }),
    [summary.markdown, summary.images, summary.citations, print],
  );
  const [source, setSource] = useState<{ label: string; items: SourceItem[] } | null>(null);
  const textRef = useRef<HTMLDivElement>(null);

  // Sprung zu einem Anker (z. B. „nachlesen“ im Kapitelpfad): der Text ist erst nach dem Laden da.
  useEffect(() => {
    if (print) return;
    const id = decodeURIComponent(window.location.hash.slice(1));
    if (id) document.getElementById(id)?.scrollIntoView();
  }, [html, print]);

  // Folienbilder liegen im privaten Speicher: kurzlebige Links erst nach dem Rendern setzen.
  useEffect(() => {
    const images = textRef.current?.querySelectorAll<HTMLImageElement>("img[data-slide-path]") ?? [];
    let active = true;
    images.forEach((img) => {
      const path = img.dataset.slidePath;
      if (!path) return;
      signedUrl(path)
        .then((url) => {
          if (active) img.src = url;
        })
        .catch(() => {
          if (!active) return;
          img.closest("figure")?.classList.add("summary-slide-failed");
          img.dispatchEvent(new Event("error"));
        });
    });
    return () => {
      active = false;
    };
  }, [html]);

  return (
    <article className="min-w-0">
      {!print && headings.length > 2 && (
        <details className="mb-6 border-y border-border py-3 lg:hidden print:hidden" open>
          <summary className="cursor-pointer text-sm font-semibold text-muted">Inhalt</summary>
          <div className="mt-2">
            <Toc headings={headings} />
          </div>
        </details>
      )}
      <div
        ref={textRef}
        className="summary-text"
        data-testid={print ? undefined : "summary-text"}
        onClick={(event) => {
          // Die Quellen-Buttons stecken im gerenderten HTML, deshalb ein Handler für alle.
          const button = (event.target as HTMLElement).closest<HTMLElement>("button[data-cite]");
          if (!button) return;
          const citation = summary.citations.find((entry) => entry.ref === button.dataset.cite);
          const part = citation?.parts[Number(button.dataset.part)];
          if (part && part.items.length > 0) setSource(part);
        }}
        dangerouslySetInnerHTML={{ __html: html }}
      />
      {source && <CitationDialog label={source.label} items={source.items} onClose={() => setSource(null)} />}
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

/** Alle Abschnitte hintereinander, nur im Druck sichtbar („Als PDF“). */
function PrintAll({ courseName, summaries }: { courseName: string; summaries: Summary[] }) {
  const newest = summaries.reduce((a, b) => (a.generated_at > b.generated_at ? a : b));
  return (
    <div className="hidden print:block" data-testid="summary-print">
      <h1 className="text-2xl font-semibold">{courseName}</h1>
      <p className="mt-1 text-sm">
        Zusammenfassung · {summaries.length} Abschnitte · Stand {formatDate(newest.generated_at)}
      </p>
      {summaries.map((summary, index) => (
        <section key={summary.scope} className={index === 0 ? "mt-6" : "break-before-page"}>
          <h1 className="mb-4 text-xl font-semibold">{summary.title}</h1>
          <SummaryBody summary={summary} headings={[]} print />
        </section>
      ))}
    </div>
  );
}

/** Wartet, bis die Bilder im Container geladen sind (höchstens `timeout` ms). */
async function imagesReady(container: Element | null, timeout = 8000): Promise<void> {
  if (!container) return;
  const pending = Array.from(container.querySelectorAll("img"))
    .filter((img) => !img.closest(".summary-slide-failed"))
    .filter((img) => !img.complete || !img.getAttribute("src"))
    .map(
      (img) =>
        new Promise<void>((resolve) => {
          img.addEventListener("load", () => resolve(), { once: true });
          img.addEventListener("error", () => resolve(), { once: true });
        }),
    );
  await Promise.race([Promise.all(pending), new Promise((resolve) => setTimeout(resolve, timeout))]);
}

function SummaryDetail() {
  const params = useSearchParams();
  const courseId = params.get("id") ?? "";
  // Aus dem Kapitelpfad: Abschnitt vorwählen und unten zurückführen.
  const initialScope = params.get("scope");
  const { data, error, loading, reload } = useQuery(async () => {
    const [courses, summaries, tasks] = await Promise.all([
      fetchCourses(),
      fetchSummaries(courseId),
      fetchTasks(courseId),
    ]);
    return {
      course: courses.find((c) => c.id === courseId) ?? null,
      summaries,
      exercises: tasks.filter((task) => task.purpose === "uebung"),
    };
  }, courseId);
  const [selected, setSelected] = useState<string | null>(initialScope);
  // „Als PDF“: `printAll` hängt die Druckfassung aller Abschnitte ein und bleibt danach stehen
  // (iOS/Safari kehren aus print() sofort zurück und drucken später); `busy` nur für den Button.
  const [printAll, setPrintAll] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!busy) return;
    let cancelled = false;
    const done = () => setBusy(false);
    window.addEventListener("afterprint", done);
    const frame = requestAnimationFrame(() => {
      void imagesReady(document.querySelector("[data-testid='summary-print']")).then(() => {
        if (cancelled) return;
        window.print();
        done();
      });
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
      window.removeEventListener("afterprint", done);
    };
  }, [busy]);
  const current = data?.summaries.find((s) => s.scope === selected) ?? data?.summaries[0];
  const exercises = useMemo(
    () => (data && current ? data.exercises.filter((task) => task.chapter === current.scope) : []),
    [data, current],
  );
  const headings = useMemo(
    () => (current ? [...summaryHeadings(current.markdown), ...(exercises.length > 0 ? [EXERCISES] : [])] : []),
    [current, exercises],
  );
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
    setPrintAll(false); // Strg+P druckt wieder nur den gewählten Abschnitt
    window.scrollTo({ top: 0 });
  };

  return (
    <>
      <div className={printAll ? "print:hidden" : undefined}>
        <PageHeader
          title="Zusammenfassung"
          subtitle={
            <Link href={`/course?id=${course.id}`} className="link">
              {course.name}
            </Link>
          }
          action={
            summaries.length > 0 && (
              <button
                type="button"
                className="btn btn-sm print:hidden"
                title="Alle Abschnitte drucken oder als PDF speichern"
                disabled={busy}
                onClick={() => {
                  setPrintAll(true);
                  setBusy(true);
                }}
              >
                {busy ? "Bereitet vor …" : "Als PDF"}
              </button>
            )
          }
        />
      </div>
      {printAll && summaries.length > 0 && <PrintAll courseName={course.name} summaries={summaries} />}

      {!current ? (
        <EmptyState title="Noch keine Zusammenfassung">
          Zusammenfassungen entstehen in der Pipeline aus allen Kursunterlagen (Befehl
          „/zusammenfassung“) und kommen mit „pnpm summaries:import“ hierher.
        </EmptyState>
      ) : (
        <div className={`lg:grid lg:grid-cols-[15rem_minmax(0,1fr)] lg:gap-12 ${printAll ? "print:hidden" : ""}`}>
          {/* Desktop: Abschnitte und Inhaltsverzeichnis bleiben beim Lesen stehen. */}
          <aside className="hidden lg:block print:hidden" aria-label="Navigation in der Zusammenfassung">
            <div className="sticky top-[calc(5rem_+_env(safe-area-inset-top))] max-h-[calc(100dvh_-_6rem_-_env(safe-area-inset-top))] overflow-y-auto pb-6 pr-1">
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
              <div className="mb-6 flex flex-wrap gap-2 lg:hidden print:hidden" role="tablist" aria-label="Abschnitt wählen">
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
            {/* Strg+P: Kurs und Abschnitt stehen sonst nur in der ausgeblendeten Navigation */}
            <p className="mb-1 hidden text-sm print:block">{course.name}</p>
            <h2 className="mb-4 hidden text-xl font-semibold print:block">{current.title}</h2>
            <SummaryBody key={textKey} summary={current} headings={headings} />
            {exercises.length > 0 && (
              <Exercises key={`${textKey}/uebungen`} courseId={course.id} scope={current.scope} tasks={exercises} />
            )}
            {current.position > 0 && (
              <div className="mt-8 max-w-[68ch] print:hidden">
                <Link href={`/chapter?course=${course.id}&scope=${current.scope}`} className="btn btn-sm">
                  {initialScope === current.scope ? "Zurück zum Kapitelpfad" : "Kapitelpfad öffnen"}
                </Link>
              </div>
            )}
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
