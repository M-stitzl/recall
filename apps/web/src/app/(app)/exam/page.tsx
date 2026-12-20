"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { TaskView } from "@/components/task-view";
import { EmptyState, ErrorNote, Loading, PageHeader, SectionTitle, formatDate } from "@/components/ui";
import { chapterDone } from "@/lib/chapter";
import { fetchAttempts, fetchChapterProgress, fetchChapters, fetchCourses, fetchTasks, saveAttempts } from "@/lib/data";
import { errorMessage, useQuery } from "@/lib/hooks";
import { composeExam, gradeFromPercent, mistakes, scoreTask } from "@/lib/tasks";
import type { Task, TaskAttempt, TaskResponse } from "@/lib/types";

/**
 * Klausurmodus: gemischte Aufgaben auf Zeit, freie Antworten, Bewertung nach Punkteschema.
 * `?mode=fehler` wiederholt alle Aufgaben, deren letzter Versuch nicht die volle Punktzahl hatte.
 * Eine laufende Klausur liegt im localStorage und übersteht Neuladen und Seitenwechsel.
 */

type Run = {
  sessionId: string;
  mode: "klausur" | "fehler";
  taskIds: string[];
  startedAt: number;
  /** null: ohne Zeitlimit (Fehler wiederholen) */
  minutes: number | null;
  responses: Record<string, TaskResponse>;
  submitted: boolean;
  /** Automatisch abgegeben, weil die Zeit abgelaufen ist. */
  timeUp?: boolean;
};

const storageKey = (courseId: string) => `recall-exam:${courseId}`;

function readRun(courseId: string): Run | null {
  try {
    const raw = localStorage.getItem(storageKey(courseId));
    return raw ? (JSON.parse(raw) as Run) : null;
  } catch {
    return null;
  }
}

function writeRun(courseId: string, run: Run | null) {
  try {
    if (run) localStorage.setItem(storageKey(courseId), JSON.stringify(run));
    else localStorage.removeItem(storageKey(courseId));
  } catch {
    // Privater Modus ohne Speicher: die Klausur läuft trotzdem, übersteht aber kein Neuladen.
  }
}

async function loadExam(courseId: string) {
  const [courses, tasks, attempts, chapters, progress] = await Promise.all([
    fetchCourses(),
    fetchTasks(courseId),
    fetchAttempts(courseId),
    fetchChapters(courseId),
    fetchChapterProgress(courseId),
  ]);
  return { course: courses.find((c) => c.id === courseId) ?? null, tasks, attempts, chapters, progress };
}

function clock(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function percent(score: number, max: number): number {
  return max > 0 ? Math.round((score / max) * 1000) / 10 : 0;
}

/** Bisherige Probeklausuren (Versuche mit gleicher session_id). */
function history(attempts: TaskAttempt[]) {
  const sessions = new Map<string, { at: string; score: number; max: number; count: number }>();
  for (const attempt of attempts) {
    if (attempt.context !== "klausur" || !attempt.session_id) continue;
    const entry = sessions.get(attempt.session_id) ?? { at: attempt.created_at, score: 0, max: 0, count: 0 };
    entry.score += attempt.score;
    entry.max += attempt.max_points;
    entry.count += 1;
    if (attempt.created_at < entry.at) entry.at = attempt.created_at;
    sessions.set(attempt.session_id, entry);
  }
  return [...sessions.values()].sort((a, b) => b.at.localeCompare(a.at));
}

function ExamMode() {
  const params = useSearchParams();
  const courseId = params.get("course") ?? "";
  const { data, error, loading, reload } = useQuery(() => loadExam(courseId), courseId);
  const [run, setRunState] = useState<Run | null | undefined>(undefined);
  const [minutes, setMinutes] = useState<number | null>(null);
  const [onlyDone, setOnlyDone] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedResult, setSavedResult] = useState<{ score: number; max: number } | null>(null);

  // Laufende Klausur aus dem Speicher holen (erst im Browser möglich).
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- localStorage ist erst im Browser lesbar
    setRunState(readRun(courseId));
  }, [courseId]);

  const setRun = (next: Run | null) => {
    setRunState(next);
    writeRun(courseId, next);
  };

  // Uhr nur während einer Klausur auf Zeit
  const timed = run && !run.submitted && run.minutes !== null;
  useEffect(() => {
    if (!timed) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [timed]);

  const remaining = run && run.minutes !== null ? run.startedAt + run.minutes * 60_000 - now : null;

  // Zeit abgelaufen: automatisch abgeben
  useEffect(() => {
    if (!run || run.submitted || remaining === null || remaining > 0) return;
    const next = { ...run, submitted: true, timeUp: true };
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Ablauf der Uhr ist ein äußeres Ereignis
    setRunState(next);
    writeRun(courseId, next);
  }, [run, remaining, courseId]);

  if (loading || run === undefined) return <Loading />;
  if (error || !data) return <ErrorNote message={error ?? "Unbekannter Fehler"} onRetry={reload} />;
  const { course, tasks, attempts, chapters, progress } = data;
  if (!course) {
    return (
      <EmptyState title="Kurs nicht gefunden">
        <Link href="/courses" className="link">
          Zur Kursliste
        </Link>
      </EmptyState>
    );
  }

  const header = (
    <PageHeader
      title={params.get("mode") === "fehler" ? "Fehler wiederholen" : "Klausurmodus"}
      subtitle={
        <Link href={`/course?id=${course.id}`} className="link">
          {course.name}
        </Link>
      }
    />
  );

  // ---------------------------------------------------------------------------------------------
  // Laufende oder abgegebene Klausur
  // ---------------------------------------------------------------------------------------------
  if (run) {
    const byId = new Map(tasks.map((t) => [t.id, t]));
    const runTasks = run.taskIds.map((id) => byId.get(id)).filter((t): t is Task => t !== undefined);
    const answered = runTasks.filter((t) => {
      const r = run.responses[t.id];
      return r && ((r.choice?.length ?? 0) > 0 || r.value != null || (r.text ?? "").trim() !== "");
    }).length;
    const scores = runTasks.map((t) => scoreTask(t, run.responses[t.id] ?? {}));
    const ungraded = scores.filter((s) => !s.graded).length;
    const total = scores.reduce((sum, s) => sum + s.score, 0);
    const max = scores.reduce((sum, s) => sum + s.max, 0);
    const update = (taskId: string, response: TaskResponse) =>
      setRun({ ...run, responses: { ...run.responses, [taskId]: response } });

    const submit = () => {
      const open = runTasks.length - answered;
      if (open > 0 && !window.confirm(`${open} Aufgaben sind unbeantwortet. Trotzdem abgeben?`)) return;
      setRun({ ...run, submitted: true });
      window.scrollTo({ top: 0 });
    };

    const save = async () => {
      setBusy(true);
      setSaveError(null);
      try {
        await saveAttempts(
          runTasks.map((task, index) => ({
            task_id: task.id,
            course_id: course.id,
            context: run.mode,
            session_id: run.sessionId,
            response: run.responses[task.id] ?? {},
            score: scores[index].score,
            max_points: scores[index].max,
          })),
        );
        setSavedResult({ score: total, max });
        setRun(null);
        reload();
      } catch (error) {
        setSaveError(errorMessage(error));
      } finally {
        setBusy(false);
      }
    };

    // Kapitel-Auswertung nach der Abgabe
    const chapterTitle = new Map(chapters.map((c) => [c.scope, c.title]));
    const perChapter = new Map<string, { score: number; max: number }>();
    runTasks.forEach((task, index) => {
      const name = task.chapter ? (chapterTitle.get(task.chapter) ?? task.chapter) : "Übergreifend";
      const entry = perChapter.get(name) ?? { score: 0, max: 0 };
      entry.score += scores[index].score;
      entry.max += scores[index].max;
      perChapter.set(name, entry);
    });

    return (
      <>
        {header}
        <div
          className="sticky top-[env(safe-area-inset-top)] z-10 -mx-4 mb-5 flex flex-wrap items-center justify-between gap-3 border-b border-border bg-background/95 px-4 py-3 backdrop-blur md:top-[calc(3rem_+_env(safe-area-inset-top))] md:-mx-6 md:px-6"
          data-testid="exam-bar"
        >
          {!run.submitted ? (
            <>
              <p className="text-sm">
                <span className="font-semibold tabular-nums" data-testid="exam-clock">
                  {remaining !== null ? clock(remaining) : "ohne Zeitlimit"}
                </span>
                {remaining !== null && <span className="text-muted"> verbleibend</span>}
                <span className="text-muted"> · {answered}/{runTasks.length} beantwortet</span>
              </p>
              <button type="button" className="btn btn-primary btn-sm" onClick={submit}>
                Abgeben
              </button>
            </>
          ) : (
            <>
              <p className="text-sm" data-testid="exam-result">
                <span className="font-semibold">
                  {total} von {max} Punkten ({percent(total, max).toLocaleString("de-DE")} %)
                </span>
                {ungraded === 0 ? (
                  <span className="text-muted"> · Note etwa {gradeFromPercent(percent(total, max))}</span>
                ) : (
                  <span className="text-muted"> · {ungraded} offene Aufgaben noch bewerten</span>
                )}
              </p>
              <div className="flex gap-2">
                <button type="button" className="btn btn-primary btn-sm" disabled={busy || ungraded > 0} onClick={() => void save()}>
                  {busy ? "Speichert …" : "Ergebnis speichern"}
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => {
                    if (window.confirm("Diese Klausur verwerfen, ohne das Ergebnis zu speichern?")) setRun(null);
                  }}
                >
                  Verwerfen
                </button>
              </div>
            </>
          )}
        </div>

        {run.submitted && run.timeUp && (
          <p className="mb-4 text-sm font-semibold">Die Zeit ist abgelaufen – die Klausur wurde abgegeben.</p>
        )}
        {saveError && <p role="alert" className="mb-4 text-sm text-again">{saveError}</p>}

        {run.submitted && (
          <section className="mb-6" aria-label="Auswertung nach Kapiteln">
            <ul className="rows border-y border-border text-sm">
              {[...perChapter.entries()].map(([name, entry]) => (
                <li key={name} className="flex justify-between gap-4 py-2">
                  <span>{name}</span>
                  <span className="tabular-nums">
                    {entry.score}/{entry.max} ({Math.round(percent(entry.score, entry.max))} %)
                  </span>
                </li>
              ))}
            </ul>
            <p className="mt-2 text-xs text-muted">
              Notenschätzung nach üblicher Skala (50 % = 4,0, ab 90 % = 1,0). Die echte Grenze legt der Lehrstuhl fest.
            </p>
          </section>
        )}

        <div className="space-y-4">
          {runTasks.map((task, index) => (
            <TaskView
              key={task.id}
              task={task}
              number={index + 1}
              response={run.responses[task.id] ?? {}}
              revealed={run.submitted}
              onChange={(response) => update(task.id, response)}
            />
          ))}
        </div>
        {!run.submitted && (
          <button type="button" className="btn btn-primary mt-6" onClick={submit}>
            Abgeben
          </button>
        )}
      </>
    );
  }

  // ---------------------------------------------------------------------------------------------
  // Start
  // ---------------------------------------------------------------------------------------------
  const done = new Set(progress.filter(chapterDone).map((p) => p.chapter));
  const chapterFilter = onlyDone ? done : undefined;
  const pool = tasks.filter(
    (t) => t.purpose !== "vortest" && (!chapterFilter || t.chapter === null || chapterFilter.has(t.chapter)),
  );
  const poolMinutes = pool.reduce((sum, t) => sum + t.minutes, 0);
  const full = course.exam_minutes ?? 60;
  const choices = [...new Set([15, 30, 45, 60, full])].filter((m) => m <= full).sort((a, b) => a - b);
  const chosen = minutes ?? Math.min(full, Math.max(15, poolMinutes));
  const wrong = mistakes(tasks, attempts);
  const past = history(attempts);
  const fehler = params.get("mode") === "fehler";

  const start = (mode: "klausur" | "fehler") => {
    const selection = mode === "fehler" ? wrong : composeExam(tasks, attempts, chosen, Math.random, chapterFilter);
    if (selection.length === 0) return;
    setSavedResult(null);
    setNow(Date.now());
    setRun({
      sessionId: crypto.randomUUID(),
      mode,
      taskIds: selection.map((t) => t.id),
      startedAt: Date.now(),
      minutes: mode === "fehler" ? null : chosen,
      responses: {},
      submitted: false,
    });
    window.scrollTo({ top: 0 });
  };

  return (
    <>
      {header}
      {savedResult && (
        <p className="mb-5 rounded-xl bg-marker-soft px-4 py-3 text-sm" role="status">
          Gespeichert: {savedResult.score} von {savedResult.max} Punkten (
          {percent(savedResult.score, savedResult.max).toLocaleString("de-DE")} %).
          {wrong.length > 0 && " Falsch gelöste Aufgaben findest du unter „Fehler wiederholen“."}
        </p>
      )}

      {tasks.filter((t) => t.purpose !== "vortest").length === 0 ? (
        <EmptyState title="Noch keine Aufgaben">
          Aufgaben entstehen in der Pipeline (Befehl „/aufgaben“) und kommen mit „pnpm tasks:import“ hierher.
        </EmptyState>
      ) : fehler ? (
        <section className="space-y-4">
          <p>
            {wrong.length === 0
              ? "Keine offenen Fehler – alle zuletzt bearbeiteten Aufgaben hatten volle Punktzahl."
              : `${wrong.length} Aufgaben hatten beim letzten Versuch nicht die volle Punktzahl. Ohne Zeitlimit, mit Lösung nach der Abgabe.`}
          </p>
          {wrong.length > 0 && (
            <button type="button" className="btn btn-primary" onClick={() => start("fehler")}>
              Fehler wiederholen
            </button>
          )}
        </section>
      ) : (
        <section className="sheet space-y-5 p-5" aria-label="Probeklausur einstellen">
          <p className="text-sm text-muted">
            Gemischte Aufgaben auf Zeit, wie in der Klausur: erst alles beantworten, dann abgeben. Danach siehst du die
            Lösungen und bewertest offene Antworten nach dem Punkteschema.
          </p>
          <fieldset>
            <legend className="label">Dauer</legend>
            <div className="flex flex-wrap gap-2">
              {choices.map((value) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={chosen === value}
                  className={`btn btn-sm ${chosen === value ? "!bg-marker !text-marker-ink" : ""}`}
                  onClick={() => setMinutes(value)}
                >
                  {value === full && course.exam_minutes ? `${value} Min. (volle Länge)` : `${value} Min.`}
                </button>
              ))}
            </div>
          </fieldset>
          {done.size > 0 && done.size < chapters.length && (
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={onlyDone} onChange={(e) => setOnlyDone(e.target.checked)} />
              Nur durchgearbeitete Kapitel ({done.size} von {chapters.length})
            </label>
          )}
          <p className="text-sm text-muted">
            {pool.length} Aufgaben im Pool (≈ {poolMinutes} Min.)
            {poolMinutes < chosen && " – weniger als die gewählte Dauer, die Klausur wird kürzer."}
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn btn-primary" onClick={() => start("klausur")} disabled={pool.length === 0}>
              Probeklausur starten
            </button>
            {wrong.length > 0 && (
              <Link href={`/exam?course=${course.id}&mode=fehler`} className="btn">
                Fehler wiederholen ({wrong.length})
              </Link>
            )}
          </div>
        </section>
      )}

      {past.length > 0 && (
        <>
          <SectionTitle>Bisherige Probeklausuren</SectionTitle>
          <ul className="rows border-y border-border text-sm" data-testid="exam-history">
            {past.map((entry) => (
              <li key={entry.at} className="flex justify-between gap-4 py-2.5">
                <span>
                  {formatDate(entry.at)} · {entry.count} Aufgaben
                </span>
                <span className="tabular-nums">
                  {entry.score}/{entry.max} · {percent(entry.score, entry.max).toLocaleString("de-DE")} % · ≈{" "}
                  {gradeFromPercent(percent(entry.score, entry.max))}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}

export default function ExamPage() {
  return (
    <Suspense fallback={<Loading />}>
      <ExamMode />
    </Suspense>
  );
}
