-- Zusammenfassungen: von der Pipeline (Claude Code) aus allen Kursinhalten erzeugte Lernskripte.
-- Eine Zusammenfassung pro Kurs und Abschnitt (`scope`), z. B. „00-kurs“ für den Überblick über
-- den ganzen Kurs oder „02-introduction“ für eine Vorlesungswoche. Inhalt ist eigene Formulierung
-- (Markdown) mit Quellenverweisen, kein Folientext. Ein erneuter Import ersetzt den Abschnitt.

create table public.summaries (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  course_id uuid not null references public.courses (id) on delete cascade,
  scope text not null check (scope ~ '^[a-z0-9][a-z0-9-]{0,79}$'),
  title text not null check (length(btrim(title)) > 0),
  position smallint not null default 0,
  markdown text not null check (length(btrim(markdown)) > 0 and length(markdown) <= 200000),
  sources text[] not null default '{}',
  generated_at timestamptz not null default now(),
  unique (user_id, course_id, scope)
);

comment on table public.summaries is
  'Lernskript je Kurs und Abschnitt (Markdown, eigene Formulierungen), erzeugt in der Pipeline';

create index summaries_course_idx on public.summaries (course_id, position);

alter table public.summaries enable row level security;

create policy "own summaries" on public.summaries for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- Import aus der Pipeline (nur service_role bzw. CLI): legt den Kurs bei Bedarf an und ersetzt
-- vorhandene Abschnitte gleichen Namens. p_replace_course = true entfernt außerdem Abschnitte des
-- Kurses, die im übergebenen Satz nicht mehr vorkommen.
create function public.import_summaries_for(
  p_user uuid,
  p_summaries jsonb,
  p_replace_course boolean default false
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  s jsonb;
  v_course uuid;
  v_courses uuid[] := '{}';
  v_written integer := 0;
  v_removed integer := 0;
  v_rows integer;
begin
  if p_user is null then
    raise exception 'not_authenticated';
  end if;
  if jsonb_typeof(p_summaries) <> 'array' then
    raise exception 'summaries_must_be_array';
  end if;

  for s in select * from jsonb_array_elements(p_summaries) loop
    insert into public.courses (user_id, name)
      values (p_user, btrim(s->>'course'))
      on conflict (user_id, name) do nothing;
    select id into v_course from public.courses
      where user_id = p_user and name = btrim(s->>'course');
    v_courses := array_append(v_courses, v_course);

    insert into public.summaries (user_id, course_id, scope, title, position, markdown, sources, generated_at)
    values (
      p_user, v_course, s->>'scope', btrim(s->>'title'),
      coalesce((s->>'position')::smallint, 0),
      s->>'markdown',
      coalesce((select array_agg(t) from jsonb_array_elements_text(
        case when jsonb_typeof(s->'sources') = 'array' then s->'sources' else '[]'::jsonb end) as t), '{}'),
      now()
    )
    on conflict (user_id, course_id, scope) do update
      set title = excluded.title,
          position = excluded.position,
          markdown = excluded.markdown,
          sources = excluded.sources,
          generated_at = excluded.generated_at;
    v_written := v_written + 1;
  end loop;

  if p_replace_course then
    delete from public.summaries old
      where old.user_id = p_user
        and old.course_id = any (v_courses)
        and not exists (
          select 1 from jsonb_array_elements(p_summaries) as item
          join public.courses c on c.user_id = p_user and c.name = btrim(item->>'course')
          where c.id = old.course_id and item->>'scope' = old.scope
        );
    get diagnostics v_rows = row_count;
    v_removed := v_rows;
  end if;

  return jsonb_build_object('written', v_written, 'removed', v_removed);
end;
$$;

revoke all on function public.import_summaries_for(uuid, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.import_summaries_for(uuid, jsonb, boolean) to service_role;
