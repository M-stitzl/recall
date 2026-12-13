-- Kartenformat v3: neue Kartentypen für Verständnis und Klausurnähe.
--  - vergleich: zwei oder mehr Verfahren/Begriffe gegeneinander abgrenzen (MC-Training)
--  - falle: eine Aussage, die man als richtig oder falsch beurteilt (typische MC-Falle)
--  - anwendung: jetzt auch mehrstufig, mit Lösungsschritten, die nacheinander aufgedeckt werden
-- Dazu zwei Werkzeuge, damit gute bestehende Karten ihren Lernstand behalten:
--  - refresh_notes_for: ergänzt Zusatzfelder bestehender Notes (Zuordnung über den Inhalts-Hash)
--  - retire_notes_for: verwirft Notes eines Kurses, die im neuen Kartensatz nicht mehr vorkommen

alter table public.notes drop constraint if exists notes_format_check;
alter table public.notes
  add constraint notes_format_check
    check (format in ('warum', 'cloze', 'anwendung', 'bild', 'vergleich', 'falle')),
  add column steps jsonb,
  add column verdict boolean,
  add constraint notes_steps_shape check (
    steps is null or (jsonb_typeof(steps) = 'array' and jsonb_array_length(steps) between 1 and 12)
  ),
  add constraint notes_falle_verdict check (format is distinct from 'falle' or verdict is not null);

comment on column public.notes.format is
  'Kartentyp: warum (Konzept: Warum/Wie), cloze (Formel), anwendung (Rechnung, ggf. mehrstufig), bild (verdecktes Element), vergleich (Abgrenzung), falle (Aussage richtig/falsch)';
comment on column public.notes.steps is
  'Rechnung: Lösungsschritte (Text-Array), werden in der Lernsession nacheinander aufgedeckt; back ist das Ergebnis';
comment on column public.notes.verdict is
  'Falle: true, wenn die Aussage auf der Vorderseite richtig ist';

-- Lernsicht: neue Spalten nur am Ende
create or replace view public.study_cards
with (security_invoker = true)
as
select
  c.id, c.note_id, c.ordinal, c.due, c.stability, c.difficulty, c.scheduled_days,
  c.learning_step, c.reps, c.lapses, c.state, c.last_review, c.created_at,
  n.type, n.front, n.back, n.extra, n.source_ref, n.tags, n.priority as note_priority,
  n.course_id, co.name as course_name, co.exam_date, co.priority as course_priority,
  s.file_path as source_file,
  n.format, n.image_path, n.occlusion,
  n.source_view,
  n.steps, n.verdict
from public.cards c
join public.notes n on n.id = c.note_id and n.status = 'approved'
join public.courses co on co.id = n.course_id
left join public.sources s on s.id = n.source_id;

-- Schritte aus dem Import-JSON: nur ein nicht leeres Text-Array wird übernommen.
create function public.note_steps(p_note jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select case
    when jsonb_typeof(p_note->'steps') = 'array' and jsonb_array_length(p_note->'steps') > 0
      then p_note->'steps'
  end;
$$;

-- Inhalts-Hash wie die generierte Spalte notes.content_hash
create function public.note_hash(p_note jsonb)
returns text
language sql
immutable
set search_path = ''
as $$
  select md5((p_note->>'type') || chr(31) || lower(btrim(p_note->>'front')) || chr(31)
             || lower(btrim(coalesce(p_note->>'back', ''))));
$$;

-- Import übernimmt Schritte und Urteil
create or replace function public.import_notes_for(
  p_user uuid,
  p_notes jsonb,
  p_status text default 'draft',
  p_origin text default 'ai'
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  n jsonb;
  v_course uuid;
  v_source uuid;
  v_inserted integer := 0;
  v_duplicates integer := 0;
  v_rows integer;
  v_view jsonb;
begin
  if p_user is null then
    raise exception 'not_authenticated';
  end if;
  if jsonb_typeof(p_notes) <> 'array' then
    raise exception 'notes_must_be_array';
  end if;
  if p_status not in ('draft', 'approved') or p_origin not in ('ai', 'user') then
    raise exception 'invalid_import_options';
  end if;

  for n in select * from jsonb_array_elements(p_notes) loop
    if n->>'format' = 'bild' and coalesce(n->>'image_path', '') = '' then
      raise exception 'image_not_uploaded: Bildkarte ohne hochgeladenes Bild (%)', left(n->>'front', 60);
    end if;
    if coalesce(n->>'image_path', '') <> '' and split_part(n->>'image_path', '/', 1) <> p_user::text then
      raise exception 'image_path_foreign_folder';
    end if;
    v_view := case when jsonb_typeof(n->'source_view') = 'object' then n->'source_view' end;
    if not public.source_view_in_folder(v_view, p_user) then
      raise exception 'source_view_not_uploaded_or_foreign: %', left(n->>'front', 60);
    end if;

    insert into public.courses (user_id, name)
      values (p_user, btrim(n->>'course'))
      on conflict (user_id, name) do nothing;
    select id into v_course from public.courses
      where user_id = p_user and name = btrim(n->>'course');

    v_source := null;
    if coalesce(btrim(n->>'source'), '') <> '' then
      insert into public.sources (user_id, course_id, file_path, title, week, kind, content_hash)
        values (p_user, v_course, btrim(n->>'source'), n->>'source_title', n->>'week',
                coalesce(n->>'source_kind', 'folien'), n->>'source_hash')
        on conflict (user_id, course_id, file_path) do update
          set content_hash = coalesce(excluded.content_hash, public.sources.content_hash),
              week = coalesce(excluded.week, public.sources.week),
              title = coalesce(excluded.title, public.sources.title)
        returning id into v_source;
    end if;

    insert into public.notes (
      user_id, course_id, source_id, type, front, back, extra, source_ref, tags,
      priority, status, origin, ai_flags, format, relevance, image_path, occlusion,
      source_view, steps, verdict, created_at
    ) values (
      p_user, v_course, v_source, n->>'type', n->>'front', coalesce(n->>'back', ''),
      coalesce(n->>'extra', ''), coalesce(n->>'source_ref', ''),
      coalesce((select array_agg(t) from jsonb_array_elements_text(
        case when jsonb_typeof(n->'tags') = 'array' then n->'tags' else '[]'::jsonb end) as t), '{}'),
      coalesce(n->>'priority', 'mittel'), p_status, p_origin,
      coalesce((select array_agg(t) from jsonb_array_elements_text(
        case when jsonb_typeof(n->'check'->'issues') = 'array'
             then n->'check'->'issues' else '[]'::jsonb end) as t), '{}'),
      n->>'format',
      coalesce(n->>'warum_relevant', ''),
      nullif(n->>'image_path', ''),
      case when jsonb_typeof(n->'occlusion') = 'object' then n->'occlusion' end,
      v_view,
      public.note_steps(n),
      case when jsonb_typeof(n->'verdict') = 'boolean' then (n->>'verdict')::boolean end,
      clock_timestamp()
    )
    on conflict (user_id, course_id, content_hash) do nothing;
    get diagnostics v_rows = row_count;
    if v_rows = 1 then
      v_inserted := v_inserted + 1;
    else
      v_duplicates := v_duplicates + 1;
    end if;
  end loop;

  return jsonb_build_object('inserted', v_inserted, 'duplicates', v_duplicates);
end;
$$;

revoke all on function public.import_notes_for(uuid, jsonb, text, text) from public, anon, authenticated;
grant execute on function public.import_notes_for(uuid, jsonb, text, text) to service_role;

-- Bestehende Notes (gleicher Inhalt = gleiche Frage und Antwort) um Zusatzfelder ergänzen:
-- Erklärung, Schritte, Kartentyp, Relevanz, Tags, Priorität und Quellenangabe.
-- Status, Karten und Lernstand bleiben unverändert.
create function public.refresh_notes_for(p_user uuid, p_notes jsonb)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  v_updated integer := 0;
  v_rows integer;
  n jsonb;
begin
  if jsonb_typeof(p_notes) <> 'array' then
    raise exception 'notes_must_be_array';
  end if;
  for n in select * from jsonb_array_elements(p_notes) loop
    update public.notes note
      set extra = coalesce(n->>'extra', ''),
          steps = public.note_steps(n),
          verdict = case when jsonb_typeof(n->'verdict') = 'boolean' then (n->>'verdict')::boolean end,
          format = coalesce(n->>'format', note.format),
          relevance = coalesce(nullif(btrim(n->>'warum_relevant'), ''), note.relevance),
          tags = case when jsonb_typeof(n->'tags') = 'array'
                      then coalesce((select array_agg(t) from jsonb_array_elements_text(n->'tags') as t), '{}')
                      else note.tags end,
          priority = coalesce(n->>'priority', note.priority),
          source_ref = coalesce(nullif(btrim(n->>'source_ref'), ''), note.source_ref)
      from public.courses c
      where c.id = note.course_id and c.user_id = p_user and c.name = btrim(n->>'course')
        and note.user_id = p_user
        and note.content_hash = public.note_hash(n)
        and (note.extra, note.steps, note.verdict, note.format, note.relevance, note.tags,
             note.priority, note.source_ref)
            is distinct from
            (coalesce(n->>'extra', ''), public.note_steps(n),
             case when jsonb_typeof(n->'verdict') = 'boolean' then (n->>'verdict')::boolean end,
             coalesce(n->>'format', note.format),
             coalesce(nullif(btrim(n->>'warum_relevant'), ''), note.relevance),
             case when jsonb_typeof(n->'tags') = 'array'
                  then coalesce((select array_agg(t) from jsonb_array_elements_text(n->'tags') as t), '{}')
                  else note.tags end,
             coalesce(n->>'priority', note.priority),
             coalesce(nullif(btrim(n->>'source_ref'), ''), note.source_ref));
    get diagnostics v_rows = row_count;
    v_updated := v_updated + v_rows;
  end loop;
  return v_updated;
end;
$$;

revoke all on function public.refresh_notes_for(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.refresh_notes_for(uuid, jsonb) to service_role;

-- Notes eines Kurses, die im übergebenen Kartensatz nicht vorkommen (Entwürfe, freigegebene und
-- pausierte). p_apply = false listet nur auf (Probelauf). Verworfen wird mit Begründung;
-- Karten und review_logs bleiben in der Datenbank, die Karten erscheinen nur nicht mehr.
create function public.retire_notes_for(
  p_user uuid,
  p_course text,
  p_notes jsonb,
  p_reason text,
  p_apply boolean default false
)
returns table (id uuid, status text, format text, front text)
language plpgsql
set search_path = ''
as $$
begin
  if jsonb_typeof(p_notes) <> 'array' then
    raise exception 'notes_must_be_array';
  end if;
  if coalesce(btrim(p_reason), '') = '' then
    raise exception 'reason_required';
  end if;
  return query
    with keep as (
      select public.note_hash(n) as hash from jsonb_array_elements(p_notes) as n
    ), target as (
      select note.id from public.notes note
      join public.courses c on c.id = note.course_id
      where note.user_id = p_user and c.user_id = p_user and c.name = btrim(p_course)
        and note.status in ('draft', 'approved', 'suspended')
        and note.content_hash not in (select hash from keep)
    ), changed as (
      update public.notes note
        set status = 'rejected', reject_reason = p_reason
        where p_apply and note.id in (select target.id from target)
        returning note.id
    )
    select note.id, note.status, note.format, note.front
    from public.notes note
    where note.id in (select target.id from target)
    order by note.created_at;
end;
$$;

revoke all on function public.retire_notes_for(uuid, text, jsonb, text, boolean) from public, anon, authenticated;
grant execute on function public.retire_notes_for(uuid, text, jsonb, text, boolean) to service_role;
