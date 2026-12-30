import { removeNoteImages } from "./note-images";
import { flushOutbox } from "./outbox";
import { getSupabase } from "./supabase";
import { endOfLocalDay, startOfLocalDay } from "./queue";
import { planNewCards, type NewCardPlan } from "./plan";
import {
  DEFAULT_SETTINGS,
  type Chapter,
  type ChapterProgress,
  type ChapterStep,
  type NoteChapter,
  type Task,
  type TaskAttempt,
  type Course,
  type CourseOverview,
  type Note,
  type NoteWithContext,
  type Settings,
  type StatsOverview,
  type StudyCard,
  type Summary,
} from "./types";

/** Datenzugriffe der App. Alle Abfragen laufen mit der Session des Nutzers (RLS). */

function unwrap<T>(result: { data: T | null; error: { message: string } | null }): T {
  if (result.error) throw new Error(result.error.message);
  return result.data as T;
}

/** Erst offene Bewertungen speichern, damit Übersicht und Statistik die letzte Karte schon kennen. */
async function saveOpenReviews(): Promise<void> {
  await flushOutbox(getSupabase()).catch(() => {});
}

export async function fetchSettings(): Promise<Settings> {
  const data = unwrap(
    await getSupabase()
      .from("settings")
      .select("desired_retention, fsrs_params, new_per_day, max_reviews_per_day, plan_by_exam")
      .maybeSingle(),
  ) as Settings | null;
  return data ? { ...DEFAULT_SETTINGS, ...data } : DEFAULT_SETTINGS;
}

export async function saveSettings(settings: Settings): Promise<void> {
  const supabase = getSupabase();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) throw new Error("Nicht angemeldet");
  unwrap(
    await supabase
      .from("settings")
      .upsert({ user_id: auth.user.id, ...settings, updated_at: new Date().toISOString() })
      .select("user_id"),
  );
}

export async function fetchCourseOverview(now = new Date()): Promise<CourseOverview[]> {
  await saveOpenReviews();
  return unwrap(
    await getSupabase().rpc("course_overview", {
      p_due_before: endOfLocalDay(now).toISOString(),
    }),
  ) as CourseOverview[];
}

export async function fetchCourses(): Promise<Course[]> {
  return unwrap(
    await getSupabase()
      .from("courses")
      .select("id, name, semester, exam_date, exam_type, priority, exam_minutes")
      .order("name"),
  ) as Course[];
}

export type CourseInput = Omit<Course, "id">;

export async function saveCourse(input: CourseInput, id?: string): Promise<void> {
  const table = getSupabase().from("courses");
  unwrap(
    id ? await table.update(input).eq("id", id).select("id") : await table.insert(input).select("id"),
  );
}

export async function deleteCourse(id: string): Promise<void> {
  const supabase = getSupabase();
  const notes = unwrap(
    await supabase.from("notes").select("images").eq("course_id", id).neq("images", "[]").limit(1000),
  ) as Pick<Note, "images">[];
  unwrap(await supabase.from("courses").delete().eq("id", id).select("id"));
  await removeNoteImages(notes.flatMap((note) => note.images));
}

const NOTE_COLUMNS =
  "id, course_id, source_id, type, front, back, extra, source_ref, tags, priority, status, origin, reject_reason, ai_flags, format, relevance, image_path, occlusion, source_view, steps, verdict, images, created_at";

export type ChapterRef = { courseId: string; chapter: string };

/** Offene Entwürfe; mit `chapter` nur die dieses Kapitels (gefiltert über die berechnete Spalte). */
export async function fetchDrafts(limit = 200, chapter?: ChapterRef): Promise<NoteWithContext[]> {
  let query = getSupabase()
    .from("notes")
    .select(`${NOTE_COLUMNS}, courses(name), sources(file_path)`)
    .eq("status", "draft");
  if (chapter) query = query.eq("course_id", chapter.courseId).eq("effective_chapter", chapter.chapter);
  return unwrap(await query.order("created_at").order("id").limit(limit)) as unknown as NoteWithContext[];
}

export async function countDrafts(): Promise<number> {
  const { count, error } = await getSupabase()
    .from("notes")
    .select("id", { count: "exact", head: true })
    .eq("status", "draft");
  if (error) throw new Error(error.message);
  return count ?? 0;
}

/** Zusammenfassungen eines Kurses, Überblick zuerst. */
export async function fetchSummaries(courseId: string): Promise<Summary[]> {
  return unwrap(
    await getSupabase()
      .from("summaries")
      .select("id, course_id, scope, title, position, markdown, sources, images, citations, generated_at")
      .eq("course_id", courseId)
      .order("position")
      .order("scope"),
  ) as Summary[];
}

/** Anzahl der Zusammenfassungen je Kurs (für die Kursseite). */
export async function countSummaries(courseId: string): Promise<number> {
  const { count, error } = await getSupabase()
    .from("summaries")
    .select("id", { count: "exact", head: true })
    .eq("course_id", courseId);
  if (error) throw new Error(error.message);
  return count ?? 0;
}

export async function fetchNote(id: string): Promise<Note> {
  return unwrap(await getSupabase().from("notes").select(NOTE_COLUMNS).eq("id", id).single()) as Note;
}

export async function fetchCourseNotes(courseId: string): Promise<Note[]> {
  return unwrap(
    await getSupabase()
      .from("notes")
      .select(NOTE_COLUMNS)
      .eq("course_id", courseId)
      .order("created_at", { ascending: false })
      .limit(1000),
  ) as Note[];
}

export type NoteContent = Pick<
  Note,
  "type" | "front" | "back" | "extra" | "source_ref" | "tags" | "priority" | "relevance" | "images"
>;

/** Bearbeitbare Felder einer Note (Startwerte des Formulars). */
export function noteContent(note: Note): NoteContent {
  const { type, front, back, extra, source_ref, tags, priority, relevance, images } = note;
  return { type, front, back, extra, source_ref, tags, priority, relevance, images };
}

export async function updateNote(
  id: string,
  patch: Partial<NoteContent> & Partial<Pick<Note, "status" | "reject_reason">>,
): Promise<void> {
  unwrap(await getSupabase().from("notes").update(patch).eq("id", id).select("id"));
}

/** Nimmt alle offenen Entwürfe auf einmal an (mit `chapter` nur die des Kapitels). Gibt zurück, wie viele es waren. */
export async function approveAllDrafts(chapter?: ChapterRef): Promise<number> {
  const supabase = getSupabase();
  if (chapter) {
    return unwrap(
      await supabase.rpc("approve_chapter_drafts", { p_course: chapter.courseId, p_chapter: chapter.chapter }),
    ) as number;
  }
  const rows = unwrap(await supabase.from("notes").update({ status: "approved" }).eq("status", "draft").select("id")) as {
    id: string;
  }[];
  return rows.length;
}

/** Eigene Karte anlegen – ist sofort freigegeben und erzeugt damit direkt Karten. */
export async function createNote(courseId: string, content: NoteContent): Promise<void> {
  unwrap(
    await getSupabase()
      .from("notes")
      .insert({ ...content, course_id: courseId, origin: "user", status: "approved" })
      .select("id"),
  );
}

export async function deleteNote(id: string): Promise<void> {
  const deleted = unwrap(
    await getSupabase().from("notes").delete().eq("id", id).select("images"),
  ) as Pick<Note, "images">[];
  await removeNoteImages(deleted.flatMap((note) => note.images));
}

export async function importNotes(notes: unknown[]): Promise<{ inserted: number; duplicates: number }> {
  return unwrap(await getSupabase().rpc("import_notes", { p_notes: notes })) as {
    inserted: number;
    duplicates: number;
  };
}

export type StudyData = {
  cards: StudyCard[];
  settings: Settings;
  newDoneToday: number;
  reviewsDoneToday: number;
  /** Neue Karten je Kurs nach Plan (fehlt im Kapitelmodus: dort alle neuen Karten des Kapitels). */
  newBudgetByCourse?: Record<string, number>;
  /** Session nur für ein Kapitel: neue Karten ohne Tageslimit. */
  chapterMode: boolean;
};

/** Heute zum ersten Mal gelernte Karten je Kurs. */
export async function fetchNewDoneByCourse(now = new Date()): Promise<Record<string, number>> {
  const rows = unwrap(
    await getSupabase()
      .from("review_logs")
      .select("course_id")
      .eq("state", 0)
      .gte("reviewed_at", startOfLocalDay(now).toISOString())
      .limit(5000),
  ) as { course_id: string | null }[];
  const counts: Record<string, number> = {};
  for (const row of rows) if (row.course_id) counts[row.course_id] = (counts[row.course_id] ?? 0) + 1;
  return counts;
}

/** Plan für neue Karten je Kurs (neue Karten + Entwürfe auf die Tage bis zur Klausur verteilt). */
export function newCardPlans(
  courses: CourseOverview[],
  doneByCourse: Record<string, number>,
  settings: Settings,
  now = new Date(),
): Record<string, NewCardPlan> {
  return Object.fromEntries(
    courses.map((course) => [
      course.id,
      planNewCards({
        examDate: course.exam_date,
        remaining: course.new_count + course.draft_count,
        doneToday: doneByCourse[course.id] ?? 0,
        cap: settings.new_per_day,
        enabled: settings.plan_by_exam,
        now,
      }),
    ]),
  );
}

/** Note-IDs eines Kapitels (alle Status). */
export async function fetchChapterNoteIds(courseId: string, chapter: string): Promise<NoteChapter[]> {
  return unwrap(
    await getSupabase()
      .from("note_chapters")
      .select("note_id, status, chapter")
      .eq("course_id", courseId)
      .eq("chapter", chapter)
      .limit(2000),
  ) as NoteChapter[];
}

async function countLogsToday(now: Date, newCards: boolean): Promise<number> {
  let query = getSupabase()
    .from("review_logs")
    .select("id", { count: "exact", head: true })
    .gte("reviewed_at", startOfLocalDay(now).toISOString());
  query = newCards ? query.eq("state", 0) : query.eq("state", 2);
  const { count, error } = await query;
  if (error) throw new Error(error.message);
  return count ?? 0;
}

/**
 * Lädt alle Kandidaten für die heutige Session (optional nur ein Kurs).
 * Mit `chapter` nur die Karten dieses Kapitels – neue Karten dann ohne Tageslimit.
 */
export async function fetchStudyData(
  courseId: string | null,
  now = new Date(),
  chapter: string | null = null,
): Promise<StudyData> {
  const supabase = getSupabase();
  const settings = await fetchSettings();
  const dayEnd = endOfLocalDay(now).toISOString();
  const chapterMode = Boolean(courseId && chapter);

  let dueQuery = supabase
    .from("study_cards")
    .select("*")
    .neq("state", 0)
    .lt("due", dayEnd)
    .order("due")
    .limit(1000);
  if (courseId) dueQuery = dueQuery.eq("course_id", courseId);
  if (chapterMode) dueQuery = dueQuery.eq("card_chapter", chapter);

  const newQuery = (course: string | null, limit: number) => {
    let query = supabase
      .from("study_cards")
      .select("*")
      .eq("state", 0)
      .order("exam_date", { nullsFirst: false })
      .order("course_priority", { ascending: false })
      // „hoch“ < „mittel“ < „niedrig“ sortiert alphabetisch bereits richtig.
      .order("note_priority")
      .order("created_at")
      .limit(Math.max(1, Math.min(1000, limit)));
    if (course) query = query.eq("course_id", course);
    if (chapterMode) query = query.eq("card_chapter", chapter);
    return query;
  };

  const [due, newDoneToday, reviewsDoneToday, overview, doneByCourse] = await Promise.all([
    dueQuery,
    countLogsToday(now, true),
    countLogsToday(now, false),
    chapterMode ? Promise.resolve(null) : fetchCourseOverview(now),
    chapterMode ? Promise.resolve(null) : fetchNewDoneByCourse(now),
  ]);
  const cards = unwrap(due) as StudyCard[];

  if (chapterMode) {
    const fresh = unwrap(await newQuery(courseId, 1000)) as StudyCard[];
    return {
      cards: [...cards, ...fresh],
      settings,
      newDoneToday,
      reviewsDoneToday,
      newBudgetByCourse: { [courseId as string]: fresh.length },
      chapterMode: true,
    };
  }

  const left = Math.max(0, settings.new_per_day - newDoneToday);
  const plans = newCardPlans(overview ?? [], doneByCourse ?? {}, settings, now);
  let fresh: StudyCard[] = [];
  if (left > 0) {
    if (settings.plan_by_exam) {
      // Je Kurs nur so viele neue Karten laden, wie sein Budget erlaubt – sonst verdrängt ein großer
      // Kurs mit naher Klausur die anderen aus dem Abfragelimit.
      const budgets = Object.entries(plans)
        .filter(([id, plan]) => plan.budget > 0 && (!courseId || id === courseId))
        .map(([id, plan]) => [id, Math.min(plan.budget, left)] as const);
      const results = await Promise.all(budgets.map(([id, limit]) => newQuery(id, limit)));
      fresh = results.flatMap((result) => unwrap(result) as StudyCard[]);
    } else {
      fresh = unwrap(await newQuery(courseId, left)) as StudyCard[];
    }
  }
  return {
    cards: [...cards, ...fresh],
    settings,
    newDoneToday,
    reviewsDoneToday,
    newBudgetByCourse: settings.plan_by_exam
      ? Object.fromEntries(Object.entries(plans).map(([id, plan]) => [id, plan.budget]))
      : undefined,
    chapterMode: false,
  };
}

export async function fetchStats(): Promise<StatsOverview> {
  await saveOpenReviews();
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "Europe/Berlin";
  return unwrap(await getSupabase().rpc("stats_overview", { p_tz: timezone })) as StatsOverview;
}

const EXPORT_TABLES = ["courses", "sources", "notes", "cards", "review_logs", "settings", "summaries", "tasks", "task_attempts", "chapter_progress"] as const;

/** Vollständiger JSON-Export aller eigenen Daten (seitenweise, ohne Zeilenlimit). */
export async function exportAll(): Promise<Record<string, unknown[]>> {
  await saveOpenReviews();
  const supabase = getSupabase();
  const dump: Record<string, unknown[]> = {};
  const pageSize = 1000;
  for (const table of EXPORT_TABLES) {
    const rows: unknown[] = [];
    const orderColumn = table === "settings" ? "user_id" : table === "chapter_progress" ? "chapter" : "id";
    for (let from = 0; ; from += pageSize) {
      const page = unwrap(
        await supabase
          .from(table)
          .select("*")
          .order(orderColumn)
          .range(from, from + pageSize - 1),
      ) as unknown[];
      rows.push(...page);
      if (page.length < pageSize) break;
    }
    dump[table] = rows;
  }
  return dump;
}

// ---------------------------------------------------------------------------------------------
// Kapitelpfad, Aufgaben und Klausurmodus
// ---------------------------------------------------------------------------------------------

const TASK_COLUMNS =
  "id, course_id, key, chapter, purpose, kind, prompt, options, answer, tolerance, unit, solution, rubric, points, minutes, source_ref, position";

/** Kapitel eines Kurses: Abschnitte der Zusammenfassung ohne den Überblick (position 0). */
export async function fetchChapters(courseId: string): Promise<Chapter[]> {
  return unwrap(
    await getSupabase()
      .from("summaries")
      .select("scope, title, position")
      .eq("course_id", courseId)
      .gt("position", 0)
      .order("position")
      .order("scope"),
  ) as Chapter[];
}

export async function fetchChapterProgress(courseId: string): Promise<ChapterProgress[]> {
  return unwrap(
    await getSupabase()
      .from("chapter_progress")
      .select("course_id, chapter, steps, recall_text, recall_missed, updated_at")
      .eq("course_id", courseId),
  ) as ChapterProgress[];
}

export type ProgressPatch = Partial<Pick<ChapterProgress, "recall_text" | "recall_missed">> & {
  /** Schritt als erledigt (Zeitpunkt jetzt) oder wieder offen (null) markieren. */
  step?: [ChapterStep, boolean];
};

/**
 * Speichert Fortschritt im Kapitel. Die RPC ergänzt bzw. entfernt den Schritt auf dem Server,
 * damit ein zweites Gerät mit älterem Stand nichts überschreibt.
 */
export async function saveChapterProgress(courseId: string, chapter: string, patch: ProgressPatch): Promise<ChapterProgress> {
  const row = unwrap(
    await getSupabase().rpc("save_chapter_progress", {
      p_course: courseId,
      p_chapter: chapter,
      p_step: patch.step?.[0] ?? null,
      p_done: patch.step?.[1] ?? null,
      p_recall_text: patch.recall_text ?? null,
      p_recall_missed: patch.recall_missed ?? null,
    }),
  ) as ChapterProgress & { user_id?: string };
  const { course_id, steps, recall_text, recall_missed, updated_at } = row;
  return { course_id, chapter: row.chapter, steps, recall_text, recall_missed, updated_at };
}

/** Kapitelzuordnung aller Notes eines Kurses. */
export async function fetchNoteChapters(courseId: string): Promise<NoteChapter[]> {
  return unwrap(
    await getSupabase().from("note_chapters").select("note_id, status, chapter").eq("course_id", courseId).limit(5000),
  ) as NoteChapter[];
}

export async function fetchTasks(courseId: string, chapter?: string): Promise<Task[]> {
  let query = getSupabase().from("tasks").select(TASK_COLUMNS).eq("course_id", courseId);
  if (chapter) query = query.eq("chapter", chapter);
  return unwrap(await query.order("position").limit(2000)) as Task[];
}

export async function fetchAttempts(courseId: string): Promise<TaskAttempt[]> {
  return unwrap(
    await getSupabase()
      .from("task_attempts")
      .select("id, task_id, course_id, context, session_id, response, score, max_points, created_at")
      .eq("course_id", courseId)
      .order("created_at", { ascending: false })
      .limit(5000),
  ) as TaskAttempt[];
}

export async function saveAttempts(attempts: Omit<TaskAttempt, "id" | "created_at">[]): Promise<void> {
  if (attempts.length === 0) return;
  unwrap(await getSupabase().from("task_attempts").insert(attempts).select("id"));
}

/** Eine Zusammenfassung (für den Leseschritt im Kapitel). */
export async function fetchSummary(courseId: string, scope: string): Promise<Summary | null> {
  return unwrap(
    await getSupabase()
      .from("summaries")
      .select("id, course_id, scope, title, position, markdown, sources, images, citations, generated_at")
      .eq("course_id", courseId)
      .eq("scope", scope)
      .maybeSingle(),
  ) as Summary | null;
}
