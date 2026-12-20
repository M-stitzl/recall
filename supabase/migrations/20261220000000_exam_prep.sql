-- Klausurvorbereitung (Entscheidung vom 20.12.2026): geführter Kapitelpfad, Übungs- und
-- Klausuraufgaben mit Punkteschema, Klausurmodus auf Zeit und Planung neuer Karten nach Klausurdatum.
--
-- Kapitel = Abschnitt einer Zusammenfassung (summaries.scope) mit position > 0; der Überblick
-- (position 0) ist kein Kapitel. Eine Note gehört zum ersten Kapitel, dessen Quellen ihre Quelldatei
-- enthalten – oder zum Kapitel, das in notes.chapter von Hand gesetzt ist.

-- ---------------------------------------------------------------------------------------------
-- Kurs: Dauer der Klausur (Vorgabe für den Klausurmodus)
-- ---------------------------------------------------------------------------------------------
alter table public.courses
  add column exam_minutes smallint check (exam_minutes between 10 and 300);

-- ---------------------------------------------------------------------------------------------
-- Einstellungen: neue Karten rückwärts vom Klausurtermin verteilen
-- ---------------------------------------------------------------------------------------------
alter table public.settings
  add column plan_by_exam boolean not null default true;

-- ---------------------------------------------------------------------------------------------
-- Kapitel einer Note
-- ---------------------------------------------------------------------------------------------
alter table public.notes
  add column chapter text check (chapter ~ '^[a-z0-9][a-z0-9-]{0,79}$');

create view public.note_chapters
with (security_invoker = true)
as
select
  n.id as note_id,
  n.course_id,
  n.status,
  coalesce(
    n.chapter,
    (
      select su.scope from public.summaries su
      where su.course_id = n.course_id
        and su.position > 0
        and s.file_path = any (su.sources)
      order by su.position, su.scope
      limit 1
    )
  ) as chapter
from public.notes n
left join public.sources s on s.id = n.source_id;

comment on view public.note_chapters is
  'Kapitel je Note: notes.chapter oder das erste Kapitel (Zusammenfassung mit position > 0), dessen Quellen die Quelldatei enthalten';

-- Berechnete Spalten für PostgREST: Filtern nach Kapitel auf dem Server statt langer ID-Listen in der URL.
create function public.effective_chapter(n public.notes) returns text
language sql stable set search_path = ''
as $$ select nc.chapter from public.note_chapters nc where nc.note_id = n.id $$;

create function public.card_chapter(c public.study_cards) returns text
language sql stable set search_path = ''
as $$ select nc.chapter from public.note_chapters nc where nc.note_id = c.note_id $$;

-- Alle Entwürfe eines Kapitels freigeben (RLS gilt, security invoker). Gibt die Anzahl zurück.
create function public.approve_chapter_drafts(p_course uuid, p_chapter text) returns integer
language sql volatile set search_path = ''
as $$
  with updated as (
    update public.notes n set status = 'approved'
    where n.status = 'draft'
      and n.course_id = p_course
      and n.id in (select nc.note_id from public.note_chapters nc where nc.course_id = p_course and nc.chapter = p_chapter)
    returning 1
  )
  select count(*)::integer from updated
$$;

-- ---------------------------------------------------------------------------------------------
-- Aufgaben: Vortest, Übung im Kapitel, Klausuraufgaben
-- ---------------------------------------------------------------------------------------------
create table public.tasks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  course_id uuid not null references public.courses (id) on delete cascade,
  -- stabiler Schlüssel aus der Pipeline, eindeutig je Kurs (erneuter Import ersetzt die Aufgabe)
  key text not null check (key ~ '^[a-z0-9][a-z0-9-]{0,99}$'),
  chapter text check (chapter ~ '^[a-z0-9][a-z0-9-]{0,79}$'),
  purpose text not null check (purpose in ('vortest', 'uebung', 'klausur')),
  kind text not null check (kind in ('mc', 'zahl', 'offen')),
  prompt text not null check (length(btrim(prompt)) > 0 and length(prompt) <= 20000),
  -- mc: [{"text": "…", "correct": true, "why": "…"}]
  options jsonb not null default '[]'::jsonb check (jsonb_typeof(options) = 'array'),
  -- zahl: Ergebnis, absolute Toleranz, Einheit
  answer double precision,
  tolerance double precision not null default 0 check (tolerance >= 0),
  unit text not null default '',
  solution text not null check (length(btrim(solution)) > 0 and length(solution) <= 40000),
  -- offen: [{"criterion": "…", "points": 2}]
  rubric jsonb not null default '[]'::jsonb check (jsonb_typeof(rubric) = 'array'),
  points smallint not null check (points between 1 and 100),
  minutes smallint not null check (minutes between 1 and 120),
  source_ref text not null default '',
  position smallint not null default 0,
  generated_at timestamptz not null default now(),
  unique (user_id, course_id, key),
  check (kind <> 'mc' or jsonb_array_length(options) >= 2),
  check (kind <> 'zahl' or answer is not null),
  check (kind <> 'offen' or jsonb_array_length(rubric) >= 1)
);

comment on table public.tasks is
  'Aufgaben auf Klausurniveau je Kurs/Kapitel (eigene Formulierungen), erzeugt in der Pipeline';

create index tasks_course_idx on public.tasks (course_id, chapter, purpose, position);

alter table public.tasks enable row level security;

create policy "own tasks" on public.tasks for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- ---------------------------------------------------------------------------------------------
-- Versuche: jede bearbeitete Aufgabe mit Antwort und Punkten (Grundlage für „Fehler wiederholen“)
-- ---------------------------------------------------------------------------------------------
create table public.task_attempts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  task_id uuid not null references public.tasks (id) on delete cascade,
  course_id uuid not null references public.courses (id) on delete cascade,
  context text not null check (context in ('vortest', 'kapitel', 'klausur', 'fehler')),
  -- gemeinsame Kennung aller Aufgaben einer Probeklausur
  session_id uuid,
  -- {"choice": [0, 2]} | {"value": 12.5} | {"text": "…", "met": [0, 1]}
  response jsonb not null default '{}'::jsonb,
  score double precision not null check (score >= 0),
  max_points double precision not null check (max_points > 0 and score <= max_points),
  created_at timestamptz not null default now()
);

create index task_attempts_task_idx on public.task_attempts (task_id, created_at desc);
create index task_attempts_course_idx on public.task_attempts (course_id, created_at desc);

alter table public.task_attempts enable row level security;

create policy "own task attempts" on public.task_attempts for all to authenticated
  using (user_id = (select auth.uid())) with check (
    user_id = (select auth.uid())
    and exists (select 1 from public.tasks t where t.id = task_id and t.user_id = (select auth.uid()))
  );

-- ---------------------------------------------------------------------------------------------
-- Fortschritt im Kapitelpfad
-- ---------------------------------------------------------------------------------------------
create table public.chapter_progress (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  course_id uuid not null references public.courses (id) on delete cascade,
  chapter text not null check (chapter ~ '^[a-z0-9][a-z0-9-]{0,79}$'),
  -- erledigte Schritte mit Zeitpunkt: {"vortest": "…", "lesen": "…", "blatt": "…", "karten": "…", "aufgabe": "…"}
  steps jsonb not null default '{}'::jsonb check (jsonb_typeof(steps) = 'object'),
  -- „Leeres Blatt“: eigener Text und die Kernpunkte, die gefehlt haben
  recall_text text not null default '' check (length(recall_text) <= 20000),
  recall_missed jsonb not null default '[]'::jsonb check (jsonb_typeof(recall_missed) = 'array'),
  updated_at timestamptz not null default now(),
  primary key (user_id, course_id, chapter)
);

alter table public.chapter_progress enable row level security;

create policy "own chapter progress" on public.chapter_progress for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- Fortschritt ändern, ohne den Stand anderer Geräte zu überschreiben: Schritte werden auf dem Server
-- ergänzt bzw. entfernt, Freitext und Lücken nur gesetzt, wenn sie mitgeschickt werden.
create function public.save_chapter_progress(
  p_course uuid,
  p_chapter text,
  p_step text default null,
  p_done boolean default null,
  p_recall_text text default null,
  p_recall_missed jsonb default null
) returns public.chapter_progress
language plpgsql volatile set search_path = ''
as $$
declare
  result public.chapter_progress;
begin
  if p_step is not null and p_step not in ('vortest', 'lesen', 'blatt', 'karten', 'aufgabe') then
    raise exception 'Unbekannter Schritt: %', p_step;
  end if;
  insert into public.chapter_progress as cp (course_id, chapter, steps, recall_text, recall_missed)
  values (
    p_course,
    p_chapter,
    case when p_step is not null and p_done then jsonb_build_object(p_step, now()) else '{}'::jsonb end,
    coalesce(p_recall_text, ''),
    coalesce(p_recall_missed, '[]'::jsonb)
  )
  on conflict (user_id, course_id, chapter) do update set
    steps = case
      when p_step is null then cp.steps
      when p_done then cp.steps || jsonb_build_object(p_step, now())
      else cp.steps - p_step
    end,
    recall_text = coalesce(p_recall_text, cp.recall_text),
    recall_missed = coalesce(p_recall_missed, cp.recall_missed),
    updated_at = now()
  returning * into result;
  return result;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Import aus der Pipeline (nur service_role bzw. CLI)
-- p_data: {"course": "…", "exam": {"date": "2027-02-11", "minutes": 90}, "tasks": [ … ]}
-- Klausurtermin und -dauer werden nur gesetzt, wenn sie am Kurs noch fehlen.
-- p_replace_course = true entfernt Aufgaben des Kurses, die im Satz nicht mehr vorkommen.
-- ---------------------------------------------------------------------------------------------
create function public.import_tasks_for(p_user uuid, p_data jsonb, p_replace_course boolean default false)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  t jsonb;
  v_course uuid;
  v_written integer := 0;
  v_removed integer := 0;
  v_position integer := 0;
begin
  if p_user is null then
    raise exception 'not_authenticated';
  end if;
  if jsonb_typeof(p_data->'tasks') <> 'array' or coalesce(btrim(p_data->>'course'), '') = '' then
    raise exception 'tasks_payload_invalid';
  end if;

  insert into public.courses (user_id, name)
    values (p_user, btrim(p_data->>'course'))
    on conflict (user_id, name) do nothing;
  select id into v_course from public.courses where user_id = p_user and name = btrim(p_data->>'course');

  update public.courses set
    exam_date = coalesce(exam_date, (p_data->'exam'->>'date')::date),
    exam_minutes = coalesce(exam_minutes, (p_data->'exam'->>'minutes')::smallint)
  where id = v_course;

  for t in select * from jsonb_array_elements(p_data->'tasks') loop
    v_position := v_position + 1;
    insert into public.tasks (
      user_id, course_id, key, chapter, purpose, kind, prompt, options, answer, tolerance, unit,
      solution, rubric, points, minutes, source_ref, position, generated_at
    ) values (
      p_user, v_course, t->>'key', nullif(t->>'chapter', ''), t->>'purpose', t->>'kind', t->>'prompt',
      coalesce(t->'options', '[]'::jsonb), (t->>'answer')::double precision,
      coalesce((t->>'tolerance')::double precision, 0), coalesce(t->>'unit', ''),
      t->>'solution', coalesce(t->'rubric', '[]'::jsonb), (t->>'points')::smallint,
      (t->>'minutes')::smallint, coalesce(t->>'source_ref', ''), v_position, now()
    )
    on conflict (user_id, course_id, key) do update set
      chapter = excluded.chapter, purpose = excluded.purpose, kind = excluded.kind,
      prompt = excluded.prompt, options = excluded.options, answer = excluded.answer,
      tolerance = excluded.tolerance, unit = excluded.unit, solution = excluded.solution,
      rubric = excluded.rubric, points = excluded.points, minutes = excluded.minutes,
      source_ref = excluded.source_ref, position = excluded.position, generated_at = excluded.generated_at;
    v_written := v_written + 1;
  end loop;

  if p_replace_course then
    delete from public.tasks old
      where old.user_id = p_user and old.course_id = v_course
        and not exists (
          select 1 from jsonb_array_elements(p_data->'tasks') as item where item->>'key' = old.key
        );
    get diagnostics v_removed = row_count;
  end if;

  return jsonb_build_object('written', v_written, 'removed', v_removed);
end;
$$;

revoke all on function public.import_tasks_for(uuid, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.import_tasks_for(uuid, jsonb, boolean) to service_role;

revoke execute on function public.approve_chapter_drafts(uuid, text) from anon;
revoke execute on function public.save_chapter_progress(uuid, text, text, boolean, text, jsonb) from anon;
