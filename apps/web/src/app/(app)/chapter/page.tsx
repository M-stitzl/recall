"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useState, type ReactNode } from "react";
import { TaskView } from "@/components/task-view";
import { EmptyState, ErrorNote, Icon, Loading, PageHeader } from "@/components/ui";
import { STEP_LABEL, keyPoints, nextStep } from "@/lib/chapter";
import {
  fetchAttempts,
  fetchChapterNoteIds,
  fetchChapterProgress,
  fetchChapters,
  fetchCourses,
  fetchSummary,
  fetchTasks,
  saveAttempts,
  saveChapterProgress,
  type ProgressPatch,
} from "@/lib/data";
import { errorMessage, useQuery } from "@/lib/hooks";
import { latestAttempts, scoreTask } from "@/lib/tasks";
import { CHAPTER_STEPS, type ChapterProgress, type ChapterStep, type Task, type TaskResponse } from "@/lib/types";

async function loadChapter(courseId: string, scope: string) {
  const [courses, chapters, summary, progress, tasks, notes, attempts] = await Promise.all([
    fetchCourses(),
    fetchChapters(courseId),
    fetchSummary(courseId, scope),
    fetchChapterProgress(courseId),
    fetchTasks(courseId, scope),
    fetchChapterNoteIds(courseId, scope),
    fetchAttempts(courseId),
  ]);
  return {
    course: courses.find((c) => c.id === courseId) ?? null,
    chapters,
    summary,
    progress: progress.find((p) => p.chapter === scope) ?? null,
    tasks,
    notes,
    attempts,
  };
}

const STEP_HINT: Record<ChapterStep, string> = {
  vortest: "5 Min. · Ein paar Fragen blind beantworten. Falsche Versuche helfen dem späteren Lernen.",
  lesen: "20–30 Min. · Das Kapitel einmal gründlich lesen. Bei Rechenthemen zuerst ein gelöstes Beispiel nachvollziehen.",
  blatt: "5–10 Min. · Die Kernlogik aus dem Kopf aufschreiben und mit den Kernpunkten vergleichen.",
  karten: "15–20 Min. · Nur die Karten dieses Kapitels freigeben und lernen.",
  aufgabe: "15–20 Min. · Ohne Hilfe und auf Klausurniveau rechnen, dann nach Lösung bewerten.",
};

function Step({
  step,
  index,
  done,
  open,
  onToggle,
  children,
}: {
  step: ChapterStep;
  index: number;
  done: boolean;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <li className="border-b border-border last:border-b-0" data-testid={`step-${step}`}>
      <button
        type="button"
        className="flex w-full items-center gap-3 py-3.5 text-left"
        aria-expanded={open}
        onClick={onToggle}
      >
        <span
          className={`flex size-7 shrink-0 items-center justify-center rounded-full text-sm font-semibold ${
            done ? "bg-foreground text-background" : open ? "bg-marker text-marker-ink" : "border border-border text-muted"
          }`}
          aria-hidden
        >
          {done ? "✓" : index + 1}
        </span>
        <span className="min-w-0 flex-1 font-semibold">
          {STEP_LABEL[step]}
          <span className="sr-only">{done ? " (erledigt)" : " (offen)"}</span>
        </span>
      </button>
      {/* Hinweis außerhalb des Buttons, damit er nicht zum Namen des Schalters wird */}
      <p className="-mt-2 pb-3 pl-10 text-sm text-muted">{STEP_HINT[step]}</p>
      {open && <div className="pb-5 pl-10">{children}</div>}
    </li>
  );
}

/** Aufgaben eines Schritts: beantworten, aufdecken, (offene) selbst bewerten, speichern. */
function TaskSet({
  tasks,
  context,
  onSaved,
  submitLabel,
}: {
  tasks: Task[];
  context: "vortest" | "kapitel";
  onSaved: (summary: { score: number; max: number }) => Promise<void>;
  submitLabel: string;
}) {
  const [responses, setResponses] = useState<Record<string, TaskResponse>>({});
  const [revealed, setRevealed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  // Neuer Durchgang = neue Aufgaben-Instanzen, sonst bleibt der getippte Text im Zahlenfeld stehen.
  const [round, setRound] = useState(0);

  const scores = tasks.map((task) => scoreTask(task, responses[task.id] ?? {}));
  const ungraded = scores.filter((s) => !s.graded).length;
  const total = scores.reduce((sum, s) => sum + s.score, 0);
  const max = scores.reduce((sum, s) => sum + s.max, 0);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const sessionId = crypto.randomUUID();
      await saveAttempts(
        tasks.map((task, index) => ({
          task_id: task.id,
          course_id: task.course_id,
          context,
          session_id: sessionId,
          response: responses[task.id] ?? {},
          score: scores[index].score,
          max_points: scores[index].max,
        })),
      );
      setSaved(true);
      await onSaved({ score: total, max });
    } catch (saveError) {
      setError(errorMessage(saveError));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      {tasks.map((task, index) => (
        <TaskView
          key={`${task.id}-${round}`}
          task={task}
          number={index + 1}
          response={responses[task.id] ?? {}}
          revealed={revealed}
          onChange={(response) => setResponses((previous) => ({ ...previous, [task.id]: response }))}
        />
      ))}
      {error && <p role="alert" className="text-sm text-again">{error}</p>}
      {!revealed ? (
        <button type="button" className="btn btn-primary" onClick={() => setRevealed(true)}>
          Auflösen
        </button>
      ) : saved ? (
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-sm font-semibold" data-testid="taskset-result">
            Gespeichert: {total} von {max} Punkten.
          </p>
          {context === "kapitel" && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                setResponses({});
                setRound((value) => value + 1);
                setRevealed(false);
                setSaved(false);
              }}
            >
              Nochmal rechnen
            </button>
          )}
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" className="btn btn-primary" disabled={busy || ungraded > 0} onClick={() => void save()}>
            {busy ? "Speichert …" : submitLabel}
          </button>
          <span className="text-sm text-muted">
            {ungraded > 0
              ? `Bewerte noch ${ungraded === 1 ? "die offene Aufgabe" : `${ungraded} offene Aufgaben`} nach dem Punkteschema.`
              : `${total} von ${max} Punkten`}
          </span>
        </div>
      )}
    </div>
  );
}

/** Eigene Instanz je Kapitel: Zustand (offener Schritt, Freitext) darf nicht ins nächste Kapitel wandern. */
function ChapterRoute() {
  const params = useSearchParams();
  const courseId = params.get("course") ?? "";
  const scope = params.get("scope") ?? "";
  return <ChapterPath key={`${courseId}/${scope}`} courseId={courseId} scope={scope} />;
}

function ChapterPath({ courseId, scope }: { courseId: string; scope: string }) {
  const { data, error, loading, reload } = useQuery(() => loadChapter(courseId, scope), `${courseId}/${scope}`);
  const [progress, setProgress] = useState<{ key: string; value: ChapterProgress | null } | null>(null);
  const [openStep, setOpenStep] = useState<ChapterStep | null | undefined>(undefined);
  const [recall, setRecall] = useState<string | null>(null);
  const [comparing, setComparing] = useState(false);
  const [missed, setMissed] = useState<Set<string> | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  if (loading) return <Loading />;
  if (error || !data) return <ErrorNote message={error ?? "Unbekannter Fehler"} onRetry={reload} />;
  const { course, chapters, summary, tasks, notes, attempts } = data;
  if (!course || !summary) {
    return (
      <EmptyState title="Kapitel nicht gefunden">
        <Link href={course ? `/course?id=${course.id}` : "/courses"} className="link">
          Zurück
        </Link>
      </EmptyState>
    );
  }

  const key = `${courseId}/${scope}`;
  const current = progress?.key === key ? progress.value : data.progress;
  const active = openStep === undefined ? nextStep(current) : openStep;
  const index = chapters.findIndex((c) => c.scope === scope);
  const nextChapter = index >= 0 ? chapters[index + 1] : undefined;
  const pretest = tasks.filter((t) => t.purpose === "vortest");
  const exercises = tasks.filter((t) => t.purpose === "uebung");
  const drafts = notes.filter((n) => n.status === "draft").length;
  const approved = notes.filter((n) => n.status === "approved").length;
  const points = keyPoints(summary.markdown);
  const recallText = recall ?? current?.recall_text ?? "";
  const missedSet = missed ?? new Set(current?.recall_missed ?? []);
  const latest = latestAttempts(attempts.filter((a) => a.context === "kapitel"));
  const exerciseBest = exercises.filter((t) => latest.get(t.id)).length;

  async function update(patch: ProgressPatch, advance = false) {
    setActionError(null);
    try {
      const value = await saveChapterProgress(courseId, scope, patch);
      setProgress({ key, value });
      if (advance) setOpenStep(nextStep(value));
    } catch (saveError) {
      setActionError(errorMessage(saveError));
    }
  }

  const markDone = (step: ChapterStep) => update({ step: [step, true] }, true);
  const summaryLink = `/summary?id=${courseId}&scope=${scope}`;

  return (
    <>
      <PageHeader
        title={summary.title}
        subtitle={
          <>
            <Link href={`/course?id=${courseId}`} className="link">
              {course.name}
            </Link>
            {index >= 0 && ` · Kapitel ${index + 1} von ${chapters.length}`}
          </>
        }
      />

      {actionError && <p role="alert" className="mb-3 text-sm text-again">{actionError}</p>}

      <ol className="border-y border-border">
        {CHAPTER_STEPS.map((step, stepIndex) => {
          const done = Boolean(current?.steps[step]);
          const toggle = () => setOpenStep(active === step ? null : step);
          const doneButton = (label = "Erledigt") =>
            done ? (
              <button type="button" className="btn btn-sm" onClick={() => void update({ step: [step, false] })}>
                Wieder öffnen
              </button>
            ) : (
              <button type="button" className="btn btn-primary btn-sm" onClick={() => void markDone(step)}>
                {label}
              </button>
            );
          return (
            <Step key={step} step={step} index={stepIndex} done={done} open={active === step} onToggle={toggle}>
              {step === "vortest" &&
                (pretest.length === 0 ? (
                  <div className="space-y-3">
                    <p className="text-sm text-muted">Für dieses Kapitel gibt es noch keine Vortest-Fragen.</p>
                    {doneButton("Überspringen")}
                  </div>
                ) : done ? (
                  <div className="space-y-3">
                    <p className="text-sm text-muted">Vortest gemacht. Die Fragen tauchen beim Lesen wieder auf.</p>
                    {doneButton()}
                  </div>
                ) : (
                  <TaskSet
                    tasks={pretest}
                    context="vortest"
                    submitLabel="Speichern und weiter"
                    onSaved={() => markDone("vortest")}
                  />
                ))}

              {step === "lesen" && (
                <div className="space-y-3">
                  {/rechenweg/i.test(summary.markdown) && (
                    <p className="text-sm">
                      Rechenthema: Lies zuerst den Abschnitt <strong>„Rechenwege“</strong> und vollziehe ein gelöstes
                      Beispiel Schritt für Schritt nach.
                    </p>
                  )}
                  <div className="flex flex-wrap gap-2">
                    <Link href={summaryLink} className="btn btn-sm">
                      Kapitel lesen <Icon name="forward" size={16} />
                    </Link>
                    {doneButton("Gelesen")}
                  </div>
                </div>
              )}

              {step === "blatt" && (
                <div className="space-y-3">
                  <label htmlFor="recall" className="label">
                    Kernlogik aus dem Kopf: Was sind die Hauptthemen, wie hängen sie zusammen, worauf achtet die Klausur?
                  </label>
                  <textarea
                    id="recall"
                    className="field min-h-40"
                    value={recallText}
                    readOnly={comparing}
                    onChange={(e) => setRecall(e.target.value)}
                  />
                  {!comparing ? (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={!recallText.trim()}
                      onClick={() => setComparing(true)}
                    >
                      Vergleichen
                    </button>
                  ) : (
                    <div className="space-y-3">
                      <p className="font-semibold">Kernpunkte – hake ab, was dir gefehlt hat:</p>
                      <ul className="space-y-1.5" data-testid="key-points">
                        {points.map((point) => (
                          <li key={`${point.kind}-${point.text}`}>
                            <label className="flex cursor-pointer gap-3">
                              <input
                                type="checkbox"
                                className="mt-1 shrink-0 accent-[var(--foreground)]"
                                checked={missedSet.has(point.text)}
                                onChange={() => {
                                  const next = new Set(missedSet);
                                  if (next.has(point.text)) next.delete(point.text);
                                  else next.add(point.text);
                                  setMissed(next);
                                }}
                              />
                              <span>
                                {point.kind === "klausur" && <span className="font-semibold">Klausur: </span>}
                                {point.text}
                                {point.slug && (
                                  <Link href={`${summaryLink}#${point.slug}`} className="link ml-2 text-sm">
                                    nachlesen
                                  </Link>
                                )}
                              </span>
                            </label>
                          </li>
                        ))}
                      </ul>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          onClick={() =>
                            void update(
                              { step: ["blatt", true], recall_text: recallText, recall_missed: [...missedSet] },
                              true,
                            )
                          }
                        >
                          Speichern und weiter
                        </button>
                        <button type="button" className="btn btn-sm" onClick={() => setComparing(false)}>
                          Weiterschreiben
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {step === "karten" && (
                <div className="space-y-3">
                  <p className="text-sm">
                    {notes.length === 0
                      ? "Diesem Kapitel sind noch keine Karten zugeordnet."
                      : `${approved} freigegeben${drafts > 0 ? `, ${drafts} warten auf deine Freigabe` : ""}.`}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {drafts > 0 && (
                      <Link href={`/review?course=${courseId}&chapter=${scope}`} className="btn btn-primary btn-sm">
                        {drafts} Karten freigeben
                      </Link>
                    )}
                    {approved > 0 && (
                      <Link href={`/study?course=${courseId}&chapter=${scope}`} className="btn btn-sm">
                        Kapitelkarten lernen
                      </Link>
                    )}
                    {doneButton()}
                  </div>
                </div>
              )}

              {step === "aufgabe" &&
                (exercises.length === 0 ? (
                  <div className="space-y-3">
                    <p className="text-sm text-muted">Für dieses Kapitel gibt es noch keine Übungsaufgaben.</p>
                    {doneButton("Überspringen")}
                  </div>
                ) : (
                  <div className="space-y-4">
                    {exerciseBest > 0 && (
                      <p className="text-sm text-muted">
                        Schon bearbeitet: {exerciseBest} von {exercises.length} Aufgaben. Nochmal rechnen geht jederzeit.
                      </p>
                    )}
                    <TaskSet
                      tasks={exercises}
                      context="kapitel"
                      submitLabel="Ergebnis speichern"
                      onSaved={async () => {
                        // Ohne Weiterspringen: Das Ergebnis soll sichtbar bleiben.
                        if (!done) await update({ step: ["aufgabe", true] });
                      }}
                    />
                  </div>
                ))}
            </Step>
          );
        })}
      </ol>

      <div className="mt-6 flex flex-wrap gap-2">
        {nextChapter && (
          <Link href={`/chapter?course=${courseId}&scope=${nextChapter.scope}`} className="btn btn-sm">
            Nächstes Kapitel: {nextChapter.title}
          </Link>
        )}
        <Link href={`/course?id=${courseId}`} className="btn btn-sm">
          Zum Kurs
        </Link>
      </div>
    </>
  );
}

export default function ChapterPage() {
  return (
    <Suspense fallback={<Loading />}>
      <ChapterRoute />
    </Suspense>
  );
}
