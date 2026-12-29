"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { CardText } from "@/components/card-text";
import { CardImages, ClaimLabel, StepList, VerdictNote } from "@/components/card-parts";
import { SlideImage, prefetchSlide } from "@/components/slide-image";
import { NoteForm } from "@/components/note-form";
import { SourceViewer } from "@/components/source-viewer";
import { SessionProgressBar } from "@/components/session-progress";
import { ErrorNote, Icon, Loading } from "@/components/ui";
import { fetchNote, fetchStudyData, noteContent, updateNote, type NoteContent } from "@/lib/data";
import {
  GRADES,
  GRADE_LABELS,
  createScheduler,
  formatInterval,
  previewCard,
  rateCard,
  type CardSchedule,
  type Scheduler,
} from "@/lib/fsrs";
import { errorMessage } from "@/lib/hooks";
import { flushOutbox, holdReview, pendingReviews, releaseHeld, undoHeld } from "@/lib/outbox";
import { buildQueue, nextLearningDue, pickNext, requeue, sessionProgress } from "@/lib/queue";
import { getSupabase } from "@/lib/supabase";
import type { Grade, StudyCard } from "@/lib/types";

/** Jede Bewertung trägt ihre Zustandsfarbe: als Schriftfarbe und als leichte Tönung der Fläche. */
const GRADE_STYLE: Record<Grade, string> = {
  1: "text-again !bg-[color-mix(in_srgb,var(--again)_9%,var(--surface))]",
  2: "text-hard !bg-[color-mix(in_srgb,var(--hard)_9%,var(--surface))]",
  3: "text-good !bg-[color-mix(in_srgb,var(--good)_9%,var(--surface))]",
  4: "text-easy !bg-[color-mix(in_srgb,var(--easy)_9%,var(--surface))]",
};

/** Antwortzeiten über einer Minute zählen als Pause, nicht als Lernzeit. */
const MAX_DURATION_MS = 60_000;

/** Ab dieser Wartezeit zeigt die Session eine Uhrzeit statt eines Countdowns (4-Stunden-Schritt). */
const LONG_WAIT_MS = 20 * 60_000;

const OFFLINE_MESSAGE =
  "Du bist offline. Eine neue Session braucht eine Verbindung – bereits abgegebene Bewertungen sind auf diesem Gerät gespeichert und werden nachgesendet.";

type Session = {
  scheduler: Scheduler;
  queue: StudyCard[];
  current: StudyCard | null;
  /** Abgegebene Bewertungen. */
  done: number;
  /** Karten, die für heute fertig sind (nächster Termin frühestens morgen). */
  finished: number;
};

/** Die letzte Bewertung, solange sie sich zurücknehmen lässt: Karte im Zustand davor und Eingaben. */
type LastReview = {
  logId: string;
  card: StudyCard;
  /** Zählte die Karte danach als für heute geschafft? */
  finished: boolean;
  typed: string;
  judged: boolean | null;
  durationMs: number;
};

function UndoButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="btn btn-sm shrink-0" onClick={onClick} data-testid="undo-review">
      <Icon name="undo" size={16} />
      Vorherige<span className="sr-only"> Karte neu bewerten</span>
    </button>
  );
}

function StudySession() {
  const params = useSearchParams();
  const courseId = params.get("course");
  // Kapitelmodus (aus dem Kapitelpfad): nur Karten dieses Kapitels, neue ohne Tageslimit.
  const chapter = courseId ? params.get("chapter") : null;
  const [session, setSession] = useState<Session | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Gesetzt, sobald die Antwort sichtbar ist: Zeitpunkt und die vier möglichen Folgezustände.
  const [answer, setAnswer] = useState<{ at: Date; preview: Record<Grade, CardSchedule> } | null>(
    null,
  );
  const revealed = answer !== null;
  // Rechnung: wie viele Lösungsschritte schon aufgedeckt sind. Falle: das eigene Urteil.
  const [stepsShown, setStepsShown] = useState(0);
  const [judged, setJudged] = useState<boolean | null>(null);
  const [pending, setPending] = useState(0);
  // Optionale eigene Antwort, vor dem Aufdecken getippt.
  const [typed, setTyped] = useState("");
  // Bearbeiten nach dem Aufdecken: geladene Note (null = Formular zu).
  const [editing, setEditing] = useState<{ id: string; content: NoteContent } | null>(null);
  const [cardAction, setCardAction] = useState<{ busy: boolean; error: string | null }>({
    busy: false,
    error: null,
  });
  // Uhr für Wartezeit und Stufen; läuft nach jeder Bewertung und beim Warten weiter.
  const [clock, setClock] = useState(() => Date.now());
  const shownAt = useRef(0);
  const [last, setLast] = useState<LastReview | null>(null);

  /** Zustand für die nächste Karte zurücksetzen. */
  const resetCard = useCallback(() => {
    shownAt.current = performance.now();
    setAnswer(null);
    setStepsShown(0);
    setJudged(null);
    setTyped("");
    setEditing(null);
    setCardAction({ busy: false, error: null });
  }, []);

  const load = useCallback(async () => {
    setError(null);
    setSession(null);
    setLast(null);
    releaseHeld();
    // Ohne Netz gar nicht erst auf Zeitüberschreitungen warten.
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      setPending(pendingReviews().length);
      setError(OFFLINE_MESSAGE);
      return;
    }
    try {
      const supabase = getSupabase();
      // Erst offene Bewertungen sichern, sonst lädt die Queue veraltete Kartenstände.
      setPending(await flushOutbox(supabase).catch(() => pendingReviews().length));
      const now = new Date();
      const data = await fetchStudyData(courseId, now, chapter);
      const scheduler = await createScheduler(data.settings);
      const queue = buildQueue(
        data.cards,
        {
          // Im Kapitelmodus gibt es kein Tageslimit für neue Karten.
          newPerDay: data.chapterMode ? Number.POSITIVE_INFINITY : data.settings.new_per_day,
          maxReviewsPerDay: data.settings.max_reviews_per_day,
          newDoneToday: data.newDoneToday,
          reviewsDoneToday: data.reviewsDoneToday,
          newBudgetByCourse: data.newBudgetByCourse,
        },
        now,
      );
      resetCard();
      setClock(now.getTime());
      setSession({ scheduler, queue, current: pickNext(queue, now), done: 0, finished: 0 });
    } catch (loadError) {
      setError(errorMessage(loadError));
    }
  }, [courseId, chapter, resetCard]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- einmaliges Laden beim Öffnen der Session
    void load();
  }, [load]);

  // Session verlassen oder App im Hintergrund: Die zurückgehaltene Bewertung jetzt speichern.
  useEffect(() => {
    const save = () => {
      releaseHeld();
      setLast(null);
      void flushOutbox(getSupabase())
        .then(setPending)
        .catch(() => setPending(pendingReviews().length));
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") save();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", save);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", save);
      save();
    };
  }, []);

  const reveal = useCallback(() => {
    if (!session?.current) return;
    const at = new Date();
    setStepsShown(session.current.steps?.length ?? 0);
    setAnswer({ at, preview: previewCard(session.scheduler, session.current, at, session.current.exam_date) });
  }, [session]);

  const steps = session?.current?.steps ?? [];
  const isClaim = session?.current?.format === "falle" && session.current.verdict !== null;

  /** Rechnung: nächsten Schritt zeigen; nach dem letzten Schritt kommt das Ergebnis. */
  const advance = useCallback(() => {
    if (stepsShown < steps.length) setStepsShown(stepsShown + 1);
    else reveal();
  }, [stepsShown, steps.length, reveal]);

  const judge = useCallback(
    (value: boolean) => {
      setJudged(value);
      reveal();
    },
    [reveal],
  );

  const grade = useCallback(
    (rating: Grade) => {
      if (!session?.current || !revealed) return;
      const now = new Date();
      const card = session.current;
      const next = rateCard(session.scheduler, card, rating, now, card.exam_date);

      const logId = crypto.randomUUID();
      const durationMs = Math.min(MAX_DURATION_MS, performance.now() - shownAt.current);
      holdReview({
        logId,
        cardId: card.id,
        rating,
        reviewedAt: now.toISOString(),
        durationMs,
        next,
      });
      void flushOutbox(getSupabase())
        .then(setPending)
        .catch(() => setPending(pendingReviews().length));

      const updated: StudyCard = { ...card, ...next };
      const queue = requeue(session.queue, updated, now);
      const finished = !queue.some((c) => c.id === card.id);
      setLast({ logId, card, finished, typed, judged, durationMs });
      // Folienbilder der nächsten Karten schon anfordern, damit sie ohne Wartezeit erscheinen.
      queue.slice(0, 3).forEach((item) => {
        prefetchSlide(item.image_path);
        item.images.forEach((image) => prefetchSlide(image.path));
      });
      resetCard();
      setClock(now.getTime());
      setSession({
        scheduler: session.scheduler,
        queue,
        current: pickNext(queue, now),
        done: session.done + 1,
        finished: session.finished + (finished ? 1 : 0),
      });
    },
    [session, revealed, resetCard, typed, judged],
  );

  /** Zurück zur zuletzt bewerteten Karte: Die Bewertung wird verworfen und neu abgegeben. */
  const goBack = useCallback(() => {
    if (!session || !last) return;
    setLast(null);
    if (!undoHeld(last.logId)) return;
    const now = new Date();
    const { card } = last;
    resetCard();
    setClock(now.getTime());
    setPending(pendingReviews().length);
    setSession({
      ...session,
      queue: [card, ...session.queue.filter((c) => c.id !== card.id)],
      current: card,
      done: session.done - 1,
      finished: session.finished - (last.finished ? 1 : 0),
    });
    // Die Antwort ist schon bekannt: gleich aufgedeckt zeigen, mit den Eingaben von vorhin.
    shownAt.current = performance.now() - last.durationMs;
    setTyped(last.typed);
    setJudged(last.judged);
    setStepsShown(card.steps?.length ?? 0);
    setAnswer({ at: now, preview: previewCard(session.scheduler, card, now, card.exam_date) });
  }, [session, last, resetCard]);

  /** Pausiert die Note der aktuellen Karte: alle ihre Karten verlassen die Session, ohne Bewertung. */
  const suspend = useCallback(async () => {
    if (!session?.current) return;
    const noteId = session.current.note_id;
    setCardAction({ busy: true, error: null });
    try {
      await updateNote(noteId, { status: "suspended" });
      const queue = session.queue.filter((c) => c.note_id !== noteId);
      // Die vorherige Karte gehört zur selben Note: Sie ist jetzt ebenfalls pausiert.
      if (last?.card.note_id === noteId) setLast(null);
      resetCard();
      setSession({ ...session, queue, current: pickNext(queue, new Date()) });
    } catch (suspendError) {
      setCardAction({ busy: false, error: errorMessage(suspendError) });
    }
  }, [session, last, resetCard]);

  const startEdit = useCallback(async () => {
    if (!session?.current) return;
    setCardAction({ busy: true, error: null });
    try {
      const note = await fetchNote(session.current.note_id);
      setEditing({
        id: note.id,
        content: noteContent(note),
      });
      setCardAction({ busy: false, error: null });
    } catch (editError) {
      setCardAction({ busy: false, error: errorMessage(editError) });
    }
  }, [session]);

  /** Speichert die Änderung und übernimmt sie in alle Karten dieser Note in der Session. */
  const saveEdit = useCallback(
    async (content: NoteContent) => {
      if (!session || !editing) return;
      await updateNote(editing.id, content);
      const apply = (card: StudyCard): StudyCard =>
        card.note_id === editing.id
          ? {
              ...card,
              type: content.type,
              front: content.front,
              back: content.back,
              extra: content.extra,
              source_ref: content.source_ref,
              tags: content.tags,
              note_priority: content.priority,
              images: content.images,
            }
          : card;
      setSession({
        ...session,
        queue: session.queue.map(apply),
        current: session.current ? apply(session.current) : null,
      });
      setLast((previous) => (previous ? { ...previous, card: apply(previous.card) } : null));
      setEditing(null);
    },
    [session, editing],
  );

  // Nur wartende Lernkarten übrig: im Sekundentakt prüfen, bis die nächste fällig ist.
  const waitingUntil = session && !session.current ? nextLearningDue(session.queue) : null;
  const waitingMs = waitingUntil?.getTime() ?? null;
  useEffect(() => {
    if (waitingMs === null) return;
    const timer = window.setInterval(() => {
      const now = Date.now();
      setClock(now);
      if (now >= waitingMs) {
        setSession((previous) => {
          if (!previous || previous.current) return previous;
          shownAt.current = performance.now();
          return { ...previous, current: pickNext(previous.queue, new Date(now)) };
        });
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [waitingMs]);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.metaKey || event.ctrlKey || event.altKey || editing) return;
      const target = event.target as HTMLElement | null;
      if (target && ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) return;
      if (!revealed && isClaim && ["r", "f"].includes(event.key.toLowerCase())) {
        event.preventDefault();
        judge(event.key.toLowerCase() === "r");
      } else if (last && event.key.toLowerCase() === "z") {
        event.preventDefault();
        goBack();
      } else if (!revealed && !isClaim && (event.key === " " || event.key === "Enter")) {
        event.preventDefault();
        advance();
      } else if (revealed && ["1", "2", "3", "4"].includes(event.key)) {
        event.preventDefault();
        grade(Number(event.key) as Grade);
      } else if (revealed && (event.key === " " || event.key === "Enter")) {
        event.preventDefault();
        grade(3);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [revealed, isClaim, judge, advance, grade, editing, last, goBack]);

  if (error) return <ErrorNote message={error} onRetry={load} />;
  if (!session) return <Loading rows={3} label="Session wird vorbereitet" />;

  const { current, queue, done } = session;
  const progress = sessionProgress(queue, session.finished, new Date(clock));
  const home = chapter && courseId ? `/chapter?course=${courseId}&scope=${chapter}` : "/";

  if (!current && waitingUntil) {
    const longWait = waitingUntil.getTime() - clock > LONG_WAIT_MS;
    const seconds = Math.max(0, Math.ceil((waitingUntil.getTime() - clock) / 1000));
    return (
      <div className="flex min-h-[70dvh] flex-col justify-center" data-testid="study-waiting">
        <h1 className="text-[1.75rem] font-semibold leading-tight tracking-[-0.02em]">
          {longWait ? "Fürs Erste fertig." : "Kurze Pause."}
        </h1>
        <p className="mt-2 text-muted">
          {queue.length} {queue.length === 1 ? "Karte ist" : "Karten sind"} noch in den Lernschritten.
          {longWait ? (
            <>
              Die nächste ist um{" "}
              <span className="font-semibold text-foreground tabular-nums">
                {waitingUntil.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" })} Uhr
              </span>{" "}
              dran. Schau danach noch einmal vorbei.
            </>
          ) : (
            <>
              Die nächste ist in{" "}
              <span className="font-semibold text-foreground tabular-nums">
                {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
              </span>{" "}
              Min dran – genau nach dem Abstand, den du gewählt hast.
            </>
          )}
        </p>
        <SessionProgressBar progress={progress} className="mt-6" />
        <div className="mt-8 flex gap-2">
          <Link href={home} className="btn">
            {chapter ? "Zurück zum Kapitel" : "Zur Übersicht"}
          </Link>
          {last && <UndoButton onClick={goBack} />}
        </div>
      </div>
    );
  }

  if (!current) {
    return (
      <div className="flex min-h-[70dvh] flex-col justify-center">
        <h1 className="text-[1.75rem] font-semibold leading-tight tracking-[-0.02em]">
          {done > 0 ? "Stapel geschafft." : "Nichts mehr fällig."}
        </h1>
        <p className="mt-2 text-muted">
          {done > 0
            ? `${done} ${done === 1 ? "Bewertung" : "Bewertungen"} in dieser Session.`
            : chapter
              ? "In diesem Kapitel ist gerade nichts fällig."
              : "Für heute ist alles gelernt."}
        </p>
        {pending > 0 && (
          <p className="mt-4 text-sm font-medium text-hard" role="status">
            {pending} {pending === 1 ? "Bewertung wartet" : "Bewertungen warten"} noch auf die
            Synchronisierung. Sie {pending === 1 ? "bleibt" : "bleiben"} auf diesem Gerät gespeichert.
          </p>
        )}
        <div className="mt-8 flex gap-2">
          <Link href={home} className="btn btn-primary">
            {chapter ? "Zurück zum Kapitel" : "Zur Übersicht"}
          </Link>
          {last && <UndoButton onClick={goBack} />}
        </div>
      </div>
    );
  }

  const isCloze = current.type === "cloze";

  return (
    <div className="flex min-h-[calc(100dvh-2.25rem)] flex-col">
      <header className="flex items-center gap-2">
        <Link href={home} className="btn btn-icon -ml-2.5" aria-label="Session beenden">
          <Icon name="back" />
        </Link>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold">{current.course_name}</p>
        </div>
        {last && !editing && <UndoButton onClick={goBack} />}
        <p className="shrink-0 pl-2 text-sm text-muted" data-testid="open-count">
          noch <span className="text-lg font-semibold text-foreground tabular-nums">{progress.open}</span>
        </p>
      </header>
      <SessionProgressBar progress={progress} className="mt-2" />

      <article
        className="sheet mt-4 flex flex-1 flex-col justify-center px-5 py-8 md:px-10"
        data-testid="study-card"
      >
        {current.format === "bild" && current.image_path && current.occlusion && (
          <div className="mb-5">
            <SlideImage
              path={current.image_path}
              occlusion={current.occlusion}
              hidden={!revealed}
              alt={`Folie aus ${current.source_file ?? current.course_name}`}
            />
          </div>
        )}
        {isClaim && <ClaimLabel />}
        <CardText
          text={current.front}
          clozeOrdinal={isCloze ? current.ordinal : undefined}
          revealed={revealed}
        />
        <CardImages images={current.images} side="front" />
        <StepList steps={steps} shown={stepsShown} />
        {!revealed && !isClaim && (
          <div className="mt-6">
            <label htmlFor="own-answer" className="sr-only">
              Deine Antwort (optional)
            </label>
            <textarea
              id="own-answer"
              className="field min-h-20 resize-y text-base"
              rows={2}
              placeholder="Deine Antwort (optional) – Strg+Enter deckt auf"
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                  event.preventDefault();
                  reveal();
                }
              }}
              data-testid="own-answer"
            />
          </div>
        )}
        {revealed && typed.trim() && (
          <div className="mt-6 rounded-xl border border-dashed border-border p-4" data-testid="own-answer-shown">
            <p className="label">Deine Antwort</p>
            <p className="whitespace-pre-wrap text-[1.0625rem]">{typed}</p>
          </div>
        )}
        {revealed && (
          <div data-testid="answer" className="reveal">
            {isClaim && current.verdict !== null && (
              <VerdictNote verdict={current.verdict} judged={judged} />
            )}
            {current.back.trim() && (
              <>
                <hr className="my-6 border-border" />
                <CardText text={current.back} />
              </>
            )}
            <CardImages images={current.images} side="back" />
            {current.extra.trim() && (
              <CardText text={current.extra} className="mt-5 !text-[1.0625rem] text-muted" />
            )}
            <SourceViewer key={current.id} view={current.source_view} reference="" />
            {editing ? (
              <div className="mt-6 border-t border-border pt-6" data-testid="edit-panel">
                <NoteForm
                  key={editing.id}
                  initial={editing.content}
                  submitLabel="Speichern"
                  onSubmit={saveEdit}
                  onCancel={() => setEditing(null)}
                />
              </div>
            ) : (
              <div className="mt-4 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => void startEdit()}
                  disabled={cardAction.busy}
                  data-testid="card-edit"
                >
                  Bearbeiten
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => void suspend()}
                  disabled={cardAction.busy}
                  data-testid="card-suspend"
                >
                  Pausieren
                </button>
                {cardAction.error && (
                  <p role="alert" className="text-sm text-again">
                    {cardAction.error}
                  </p>
                )}
              </div>
            )}
          </div>
        )}
      </article>

      <div className="sticky bottom-0 mt-4 bg-background pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-1">
        {pending > 0 && (
          <p className="mb-2 text-center text-xs font-medium text-hard" role="status">
            {pending} {pending === 1 ? "Bewertung wartet" : "Bewertungen warten"} auf Synchronisierung
          </p>
        )}
        {answer ? (
          <div className="grid grid-cols-4 gap-2" role="group" aria-label="Wie gut wusstest du es?">
            {GRADES.map((rating) => (
              <button
                key={rating}
                type="button"
                className={`btn h-16 flex-col !gap-0.5 !px-1 ${GRADE_STYLE[rating]}`}
                onClick={() => grade(rating)}
                data-testid={`grade-${rating}`}
              >
                <span className="font-semibold">{GRADE_LABELS[rating]}</span>
                <span className="text-xs font-normal text-muted">
                  {formatInterval(answer.at, new Date(answer.preview[rating].due))}
                </span>
              </button>
            ))}
          </div>
        ) : isClaim ? (
          <div className="grid grid-cols-2 gap-2" role="group" aria-label="Ist die Aussage richtig?">
            <button type="button" className="btn btn-judge h-16 text-base" onClick={() => judge(true)} data-testid="judge-true">
              Richtig
            </button>
            <button type="button" className="btn btn-judge h-16 text-base" onClick={() => judge(false)} data-testid="judge-false">
              Falsch
            </button>
          </div>
        ) : steps.length > 0 ? (
          <div className="flex gap-2">
            <button type="button" className="btn btn-primary h-16 flex-1 text-base" onClick={advance} data-testid="next-step">
              {stepsShown < steps.length ? `Schritt ${stepsShown + 1} von ${steps.length}` : "Ergebnis zeigen"}
            </button>
            {stepsShown < steps.length && (
              <button type="button" className="btn h-16 text-base" onClick={reveal}>
                Alles zeigen
              </button>
            )}
          </div>
        ) : (
          <button type="button" className="btn btn-primary h-16 w-full text-base" onClick={reveal}>
            Antwort zeigen
          </button>
        )}
        <p className="mt-2 hidden text-center text-xs text-muted md:block">
          {answer ? (
            <>
              <kbd>1</kbd>–<kbd>4</kbd> bewerten · <kbd>Leertaste</kbd> für „Gut“
            </>
          ) : isClaim ? (
            <>
              <kbd>R</kbd> richtig · <kbd>F</kbd> falsch
            </>
          ) : steps.length > 0 ? (
            <>
              <kbd>Leertaste</kbd> zeigt den nächsten Schritt
            </>
          ) : (
            <>
              <kbd>Leertaste</kbd> zeigt die Antwort
            </>
          )}
          {last && (
            <>
              {" "}· <kbd>Z</kbd> vorherige Karte
            </>
          )}
        </p>
      </div>
    </div>
  );
}

export default function StudyPage() {
  return (
    <Suspense fallback={<Loading rows={3} />}>
      <StudySession />
    </Suspense>
  );
}
