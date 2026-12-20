"use client";

import Link from "next/link";
import { ErrorNote, Icon, Loading } from "@/components/ui";
import { STEP_LABEL, chapterDone, nextStep, stepsDone } from "@/lib/chapter";
import {
  fetchAttempts,
  fetchChapterProgress,
  fetchChapters,
  fetchCourseOverview,
  fetchNewDoneByCourse,
  fetchNoteChapters,
  fetchSettings,
  fetchTasks,
  newCardPlans,
} from "@/lib/data";
import { useQuery } from "@/lib/hooks";
import { planChapters, type ChapterPlan, type NewCardPlan } from "@/lib/plan";
import { mistakes } from "@/lib/tasks";
import { CHAPTER_STEPS, type Course } from "@/lib/types";

async function loadPath(courseId: string) {
  const [chapters, progress, noteChapters, tasks, attempts, overview, doneByCourse, settings] = await Promise.all([
    fetchChapters(courseId),
    fetchChapterProgress(courseId),
    fetchNoteChapters(courseId),
    fetchTasks(courseId),
    fetchAttempts(courseId),
    fetchCourseOverview(),
    fetchNewDoneByCourse(),
    fetchSettings(),
  ]);
  const plans = newCardPlans(overview, doneByCourse, settings);
  return { chapters, progress, noteChapters, tasks, attempts, newPlan: plans[courseId] ?? null };
}

const dateFormat = new Intl.DateTimeFormat("de-DE", { day: "numeric", month: "long" });

/** Ein Satz zum Stand des Kurses: wo stehe ich, was ist diese Woche dran. */
export function planText(chapterPlan: ChapterPlan, newPlan: NewCardPlan | null): string {
  const parts: string[] = [];
  switch (chapterPlan.phase) {
    case "ohne-termin":
      parts.push("Ohne Klausurdatum gibt es keinen Plan – trag es unter „Bearbeiten“ ein.");
      break;
    case "kapitel":
      parts.push(
        `${chapterPlan.remaining} ${chapterPlan.remaining === 1 ? "Kapitel" : "Kapitel"} offen: ${chapterPlan.perWeek} pro Woche, alle bis ${dateFormat.format(chapterPlan.deadline!)} durch.`,
      );
      break;
    case "probeklausuren":
      parts.push(
        chapterPlan.remaining > 0
          ? `Kapitelfrist vorbei, ${chapterPlan.remaining} noch offen – jetzt parallel Probeklausuren schreiben.`
          : "Alle Kapitel durch: Probeklausuren auf Zeit schreiben und Fehler gezielt wiederholen.",
      );
      break;
    case "endspurt":
      parts.push("Endspurt: Probeklausuren und Fehler, keine neuen Karten mehr.");
      break;
    case "vorbei":
      parts.push("Die Klausur ist vorbei.");
      break;
  }
  if (newPlan?.phase === "plan" && newPlan.perDay > 0) {
    parts.push(
      newPlan.overCap
        ? `Neue Karten: ${newPlan.perDay} pro Tag nötig, das Tageslimit bremst – erhöhe es unter „Mehr“.`
        : `Neue Karten: ${newPlan.perDay} pro Tag.`,
    );
  }
  return parts.join(" ");
}

/** Lernpfad eines Kurses: Plan bis zur Klausur, Kapitel mit Fortschritt, Klausurmodus. */
export function CoursePath({ course }: { course: Course }) {
  const { data, error, loading, reload } = useQuery(() => loadPath(course.id), course.id);

  if (loading) return <Loading rows={2} label="Lernpfad wird geladen" />;
  if (error || !data) return <ErrorNote message={error ?? "Unbekannter Fehler"} onRetry={reload} />;
  const { chapters, progress, noteChapters, tasks, attempts, newPlan } = data;

  const byChapter = new Map(progress.map((p) => [p.chapter, p]));
  const done = chapters.filter((c) => chapterDone(byChapter.get(c.scope))).length;
  const chapterPlan = planChapters({ examDate: course.exam_date, total: chapters.length, done, now: new Date() });
  const next = chapters.find((c) => !chapterDone(byChapter.get(c.scope)));
  const examTasks = tasks.filter((t) => t.purpose !== "vortest").length;
  const wrong = mistakes(tasks, attempts).length;

  if (chapters.length === 0 && examTasks === 0) {
    return (
      <p className="mb-8 text-sm text-muted">
        Der Lernpfad entsteht, sobald es eine Zusammenfassung mit Kapiteln gibt.
      </p>
    );
  }

  return (
    <section className="mb-10" aria-labelledby="path-title">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="path-title" className="text-lg font-semibold">
          Lernpfad
        </h2>
        <span className="text-sm text-muted">
          {done} von {chapters.length} Kapiteln durch
        </span>
      </div>
      <p className="mb-4 text-sm" data-testid="plan-text">
        {planText(chapterPlan, newPlan)}
      </p>

      {chapters.length > 0 && (
        <ol className="rows border-y border-border">
          {chapters.map((chapter, index) => {
            const p = byChapter.get(chapter.scope);
            const notes = noteChapters.filter((n) => n.chapter === chapter.scope);
            const drafts = notes.filter((n) => n.status === "draft").length;
            const step = nextStep(p);
            return (
              <li key={chapter.scope}>
                <Link
                  href={`/chapter?course=${course.id}&scope=${chapter.scope}`}
                  className="flex items-center gap-3 py-3 hover:bg-surface-2/60 md:-mx-2 md:rounded-lg md:px-2"
                >
                  <span className="w-5 shrink-0 text-sm tabular-nums text-muted">{index + 1}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{chapter.title}</span>
                    <span className="mt-0.5 block text-sm text-muted">
                      {chapterDone(p) ? "durchgearbeitet" : step ? `als Nächstes: ${STEP_LABEL[step]}` : "alle Schritte erledigt"}
                      {drafts > 0 && ` · ${drafts} Karten warten`}
                    </span>
                  </span>
                  <span className="flex shrink-0 gap-1" aria-label={`${stepsDone(p)} von 5 Schritten erledigt`}>
                    {CHAPTER_STEPS.map((s) => (
                      <span
                        key={s}
                        className={`size-2 rounded-full ${p?.steps[s] ? "bg-foreground" : "border border-border"}`}
                      />
                    ))}
                  </span>
                </Link>
              </li>
            );
          })}
        </ol>
      )}

      <div className="mt-4 flex flex-wrap gap-2">
        {next && (
          <Link href={`/chapter?course=${course.id}&scope=${next.scope}`} className="btn btn-primary btn-sm">
            Weiter: {next.title} <Icon name="forward" size={16} />
          </Link>
        )}
        {examTasks > 0 && (
          <Link href={`/exam?course=${course.id}`} className="btn btn-sm">
            Klausurmodus
          </Link>
        )}
        {wrong > 0 && (
          <Link href={`/exam?course=${course.id}&mode=fehler`} className="btn btn-sm">
            Fehler wiederholen ({wrong})
          </Link>
        )}
      </div>
    </section>
  );
}
