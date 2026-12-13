import { CardText } from "@/components/card-text";

/** Lösungsschritte einer Rechnung; `shown` begrenzt die sichtbaren Schritte (Lernsession). */
export function StepList({ steps, shown = steps.length }: { steps: string[]; shown?: number }) {
  if (shown <= 0) return null;
  return (
    <ol className="mt-6 flex flex-col gap-3 border-t border-border pt-5" data-testid="steps">
      {steps.slice(0, shown).map((step, index) => (
        <li key={index} className="reveal flex gap-3">
          <span className="mt-[0.2rem] shrink-0 text-sm font-semibold tabular-nums text-muted">
            {index + 1}.
          </span>
          <CardText text={step} className="!text-[1.0625rem]" />
        </li>
      ))}
    </ol>
  );
}

/** Kopfzeile einer Falle-Karte vor der Aussage. */
export function ClaimLabel() {
  return <p className="mb-3 text-sm font-semibold text-muted">Richtig oder falsch?</p>;
}

/**
 * Auflösung einer Falle: was die Aussage ist und, in der Lernsession, ob das eigene Urteil stimmte.
 */
export function VerdictNote({ verdict, judged }: { verdict: boolean; judged?: boolean | null }) {
  const truth = verdict ? "richtig" : "falsch";
  if (judged === undefined || judged === null) {
    return (
      <p className="mt-6 text-sm font-semibold" data-testid="verdict">
        Die Aussage ist {truth}.
      </p>
    );
  }
  const hit = judged === verdict;
  return (
    <p
      className={`mt-6 rounded-xl px-3 py-2 text-sm font-semibold ${
        hit
          ? "bg-[color-mix(in_srgb,var(--good)_12%,var(--surface))] text-good"
          : "bg-[color-mix(in_srgb,var(--again)_12%,var(--surface))] text-again"
      }`}
      data-testid="verdict"
      role="status"
    >
      {hit ? `Stimmt – die Aussage ist ${truth}.` : `Daneben – die Aussage ist ${truth}.`}
    </p>
  );
}
