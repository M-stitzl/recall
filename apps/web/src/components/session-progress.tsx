import type { SessionProgress } from "@/lib/queue";

/**
 * Fortschritt der Lernsession: ein Balken über alle Karten der Session, gefärbt nach Stufe.
 * Er füllt sich von links: Mit jeder Bewertung rückt eine Karte eine Stufe weiter.
 */
const STAGES = [
  { key: "done", color: "bg-foreground", label: "geschafft" },
  { key: "later", color: "bg-[color-mix(in_srgb,var(--foreground)_38%,var(--background))]", label: "später heute" },
  { key: "medium", color: "bg-hard", label: "in 10 Min" },
  { key: "short", color: "bg-again", label: "in 1 Min" },
  { key: "review", color: "bg-good", label: "Wiederholung" },
  { key: "fresh", color: "bg-easy", label: "neu" },
] as const;

export function SessionProgressBar({ progress, className = "" }: { progress: SessionProgress; className?: string }) {
  const filled = STAGES.filter((stage) => progress[stage.key] > 0);
  return (
    <div className={className} data-testid="session-progress">
      <div className="flex h-2.5 overflow-hidden rounded-[3px]" aria-hidden="true">
        {STAGES.map((stage) => (
          <span
            key={stage.key}
            className={`basis-0 transition-[flex-grow] duration-300 motion-reduce:transition-none ${stage.color} ${
              progress[stage.key] > 0 ? "min-w-1 border-r-2 border-background last:border-r-0" : ""
            }`}
            style={{ flexGrow: progress[stage.key] }}
          />
        ))}
      </div>
      <ul className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-xs" aria-label="Karten nach Stufe">
        {filled.map((stage) => (
          <li key={stage.key} className="flex items-center gap-1" data-testid={`stage-${stage.key}`}>
            <span className={`size-2 rounded-[2px] ${stage.color}`} aria-hidden="true" />
            <span className="font-semibold tabular-nums">{progress[stage.key]}</span>
            <span className="text-muted">{stage.label}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
