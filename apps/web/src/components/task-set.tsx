"use client";

import { useEffect, useState } from "react";
import { TaskView } from "@/components/task-view";
import { saveAttempts } from "@/lib/data";
import { errorMessage } from "@/lib/hooks";
import { scoreTask } from "@/lib/tasks";
import type { Task, TaskResponse } from "@/lib/types";

type Draft = { responses: Record<string, TaskResponse>; revealed: string[] };
const EMPTY: Draft = { responses: {}, revealed: [] };

function readDraft(key: string | undefined): Draft {
  if (!key) return EMPTY;
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "null") as Partial<Draft> | null;
    return { responses: value?.responses ?? {}, revealed: Array.isArray(value?.revealed) ? value.revealed : [] };
  } catch {
    return EMPTY;
  }
}

function writeDraft(key: string, draft: Draft | null) {
  try {
    if (draft) localStorage.setItem(key, JSON.stringify(draft));
    else localStorage.removeItem(key);
  } catch {
    // Speicher gesperrt oder voll: Der Entwurf ist nur Komfort.
  }
}

/**
 * Aufgaben eines Schritts: beantworten, aufdecken, (offene) selbst bewerten, speichern.
 * Im Kapitel lässt sich jede Aufgabe einzeln auflösen; mit `draftKey` übersteht ein
 * angefangener Satz das Verlassen der Seite.
 */
export function TaskSet({
  tasks,
  context,
  onSaved,
  submitLabel,
  draftKey,
}: {
  tasks: Task[];
  context: "vortest" | "kapitel";
  onSaved: (summary: { score: number; max: number }) => Promise<void>;
  submitLabel: string;
  draftKey?: string;
}) {
  const [draft, setDraft] = useState<Draft>(() => readDraft(draftKey));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  // Neuer Durchgang = neue Aufgaben-Instanzen, sonst bleibt der getippte Text im Zahlenfeld stehen.
  const [round, setRound] = useState(0);

  const { responses } = draft;
  const revealed = new Set(draft.revealed);
  const allRevealed = tasks.every((task) => revealed.has(task.id));
  const scores = tasks.map((task) => scoreTask(task, responses[task.id] ?? {}));
  const ungraded = scores.filter((s) => !s.graded).length;
  const total = scores.reduce((sum, s) => sum + s.score, 0);
  const max = scores.reduce((sum, s) => sum + s.max, 0);

  useEffect(() => {
    if (draftKey) writeDraft(draftKey, saved || draft === EMPTY ? null : draft);
  }, [draftKey, draft, saved]);

  const reveal = (ids: string[]) =>
    setDraft((previous) => ({ ...previous, revealed: [...new Set([...previous.revealed, ...ids])] }));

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
        <div key={`${task.id}-${round}`}>
          <TaskView
            task={task}
            number={index + 1}
            response={responses[task.id] ?? {}}
            revealed={revealed.has(task.id)}
            onChange={(response) =>
              setDraft((previous) => ({ ...previous, responses: { ...previous.responses, [task.id]: response } }))
            }
          />
          {context === "kapitel" && tasks.length > 1 && !revealed.has(task.id) && (
            <button
              type="button"
              className="btn btn-sm mt-2"
              aria-label={`Lösung zu Aufgabe ${index + 1} zeigen`}
              onClick={() => reveal([task.id])}
            >
              Lösung zeigen
            </button>
          )}
        </div>
      ))}
      {error && <p role="alert" className="text-sm text-again">{error}</p>}
      {!allRevealed ? (
        <button type="button" className="btn btn-primary" onClick={() => reveal(tasks.map((task) => task.id))}>
          {context === "kapitel" && tasks.length > 1 ? "Alle auflösen" : "Auflösen"}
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
                setDraft(EMPTY);
                setRound((value) => value + 1);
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
