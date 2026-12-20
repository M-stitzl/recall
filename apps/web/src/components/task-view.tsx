"use client";

import { useMemo, useState } from "react";
import { CardText } from "@/components/card-text";
import { renderMarkdown } from "@/lib/render";
import { parseNumber, scoreTask } from "@/lib/tasks";
import type { Task, TaskResponse } from "@/lib/types";

const KIND_LABEL: Record<Task["kind"], string> = {
  mc: "Multiple Choice",
  zahl: "Zahlenfeld",
  offen: "Offene Aufgabe",
};

function formatNumber(value: number): string {
  return value.toLocaleString("de-DE", { maximumFractionDigits: 6 });
}

/** Markdown-Block (Aufgabentext, Lösung). `renderMarkdown` escaped allen Text. */
function Markdown({ text, className }: { text: string; className?: string }) {
  const html = useMemo(() => renderMarkdown(text), [text]);
  return <div className={`summary-text task-text ${className ?? ""}`} dangerouslySetInnerHTML={{ __html: html }} />;
}

/**
 * Eine Aufgabe: Eingabe passend zur Art; nach dem Aufdecken Lösung, Bewertung und – bei offenen
 * Aufgaben – das Punkteschema zum Selbstbewerten.
 */
export function TaskView({
  task,
  number,
  response,
  onChange,
  revealed,
}: {
  task: Task;
  number?: number;
  response: TaskResponse;
  onChange: (response: TaskResponse) => void;
  revealed: boolean;
}) {
  const multiple = task.options.filter((o) => o.correct).length > 1;
  const score = revealed ? scoreTask(task, response) : null;
  const [raw, setRaw] = useState(response.raw ?? (response.value != null ? String(response.value) : ""));
  const name = `task-${task.id}`;

  return (
    <article className="sheet p-4 md:p-5" aria-labelledby={`${name}-title`} data-testid="task">
      <header className="mb-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 id={`${name}-title`} className="font-semibold">
          {number !== undefined ? `Aufgabe ${number}` : KIND_LABEL[task.kind]}
          {number !== undefined && <span className="ml-2 text-sm font-normal text-muted">{KIND_LABEL[task.kind]}</span>}
        </h3>
        <p className="text-sm text-muted">
          {task.points} {task.points === 1 ? "Punkt" : "Punkte"} · ca. {task.minutes} Min.
          {score && (
            <span
              className={`ml-2 font-semibold ${score.graded ? (score.score === score.max ? "text-good" : score.score > 0 ? "text-hard" : "text-again") : ""}`}
              data-testid="task-score"
            >
              {score.graded ? `${formatNumber(score.score)}/${score.max}` : "noch bewerten"}
            </span>
          )}
        </p>
      </header>

      <Markdown text={task.prompt} />

      {task.kind === "mc" && (
        <fieldset className="mt-4">
          <legend className="mb-2 text-sm text-muted">{multiple ? "Mehrere Antworten richtig" : "Eine Antwort richtig"}</legend>
          <ul className="space-y-2">
            {task.options.map((option, index) => {
              const chosen = response.choice?.includes(index) ?? false;
              const tone = !revealed
                ? chosen
                  ? "border-foreground bg-surface-2"
                  : "border-border"
                : option.correct
                  ? "border-good bg-[color-mix(in_srgb,var(--good)_8%,var(--surface))]"
                  : chosen
                    ? "border-again bg-[color-mix(in_srgb,var(--again)_8%,var(--surface))]"
                    : "border-border opacity-80";
              return (
                <li key={index}>
                  <label className={`flex cursor-pointer gap-3 rounded-lg border px-3 py-2.5 transition-colors duration-150 ${tone}`}>
                    <input
                      type={multiple ? "checkbox" : "radio"}
                      name={name}
                      className="mt-1 shrink-0 accent-[var(--foreground)]"
                      checked={chosen}
                      disabled={revealed}
                      onChange={() => {
                        const current = new Set(response.choice ?? []);
                        if (multiple) {
                          if (current.has(index)) current.delete(index);
                          else current.add(index);
                        } else {
                          current.clear();
                          current.add(index);
                        }
                        onChange({ ...response, choice: [...current].sort((a, b) => a - b) });
                      }}
                    />
                    <span className="min-w-0 flex-1">
                      <CardText text={option.text} />
                      {revealed && (
                        <span className="mt-1 block text-sm text-muted">
                          {option.correct ? "Richtig" : "Falsch"}
                          {option.why ? ` – ${option.why}` : ""}
                        </span>
                      )}
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
        </fieldset>
      )}

      {task.kind === "zahl" && (
        <div className="mt-4">
          <label htmlFor={`${name}-value`} className="label">
            Ergebnis{task.unit ? ` (${task.unit})` : ""}
          </label>
          <input
            id={`${name}-value`}
            className="field max-w-48 tabular-nums"
            inputMode="decimal"
            autoComplete="off"
            disabled={revealed}
            value={raw}
            onChange={(e) => {
              setRaw(e.target.value);
              onChange({ ...response, raw: e.target.value, value: parseNumber(e.target.value) });
            }}
          />
          {raw.trim() && response.value == null && !revealed && (
            <p className="mt-1 text-sm text-again">Keine Zahl erkannt – Komma oder Punkt als Dezimalzeichen.</p>
          )}
          {revealed && task.answer !== null && (
            <p className="mt-2 text-sm">
              Richtig: <strong className="tabular-nums">{formatNumber(task.answer)}</strong>
              {task.unit ? ` ${task.unit}` : ""}
              {task.tolerance > 0 && <span className="text-muted"> (± {formatNumber(task.tolerance)})</span>}
            </p>
          )}
        </div>
      )}

      {task.kind === "offen" && (
        <div className="mt-4">
          <label htmlFor={`${name}-text`} className="label">
            Deine Antwort
          </label>
          <textarea
            id={`${name}-text`}
            className="field min-h-32"
            readOnly={revealed}
            value={response.text ?? ""}
            onChange={(e) => onChange({ ...response, text: e.target.value })}
          />
        </div>
      )}

      {revealed && (
        <div className="mt-5 border-t border-border pt-4">
          {task.kind === "offen" && (
            <fieldset className="mb-4">
              <legend className="mb-2 font-semibold">Punkteschema – was hat deine Antwort erfüllt?</legend>
              <ul className="space-y-1.5">
                {task.rubric.map((item, index) => (
                  <li key={index}>
                    <label className="flex cursor-pointer gap-3">
                      <input
                        type="checkbox"
                        className="mt-1 shrink-0 accent-[var(--foreground)]"
                        checked={response.met?.includes(index) ?? false}
                        onChange={() => {
                          const met = new Set(response.met ?? []);
                          if (met.has(index)) met.delete(index);
                          else met.add(index);
                          onChange({ ...response, met: [...met].sort((a, b) => a - b) });
                        }}
                      />
                      <span className="min-w-0 flex-1">
                        <CardText text={item.criterion} />
                      </span>
                      <span className="shrink-0 text-sm tabular-nums text-muted">{item.points} P.</span>
                    </label>
                  </li>
                ))}
              </ul>
              {!response.met && (
                <button type="button" className="btn btn-sm mt-3" onClick={() => onChange({ ...response, met: [] })}>
                  Nichts davon erfüllt
                </button>
              )}
            </fieldset>
          )}
          <p className="mb-1 font-semibold">Lösungsweg</p>
          <Markdown text={task.solution} />
          {task.source_ref && <p className="mt-2 text-xs text-muted">Quelle: {task.source_ref}</p>}
        </div>
      )}
    </article>
  );
}
