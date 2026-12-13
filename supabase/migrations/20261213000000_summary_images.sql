-- Folienbilder in Zusammenfassungen (Entscheidung vom 13.12.2026): einzelne, gezielt ausgewählte
-- Folien (Grafiken, Entscheidungsbäume), die der Text schlecht wiedergibt. Ablage wie bei den
-- Quellenansichten der Karten im privaten Bucket „slides“ unter <user_id>/…, nie ganze PDFs.
-- Format: [{"ref": "<Quelle>#<Folie>", "label": "Folie 6: Entscheidungsbaum", "path": "<user_id>/<sha256>.png"}]
-- Das Markdown verweist mit einer eigenen Zeile `![Beschriftung](<ref>)` auf ein Bild.

alter table public.summaries
  add column images jsonb not null default '[]'::jsonb,
  add constraint summaries_images_shape check (
    jsonb_typeof(images) = 'array' and jsonb_array_length(images) <= 40
  );

create or replace function public.import_summaries_for(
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
  v_images jsonb;
begin
  if p_user is null then
    raise exception 'not_authenticated';
  end if;
  if jsonb_typeof(p_summaries) <> 'array' then
    raise exception 'summaries_must_be_array';
  end if;

  for s in select * from jsonb_array_elements(p_summaries) loop
    -- Nur hochgeladene Bilder im eigenen Ordner; lokale Dateipfade („file“) werden nicht gespeichert.
    v_images := coalesce((
      select jsonb_agg(jsonb_build_object('ref', img->>'ref', 'label', coalesce(img->>'label', ''), 'path', img->>'path'))
      from jsonb_array_elements(case when jsonb_typeof(s->'images') = 'array' then s->'images' else '[]'::jsonb end) as img
    ), '[]'::jsonb);
    if not public.source_view_in_folder(jsonb_build_object('items', v_images), p_user) then
      raise exception 'summary_image_not_uploaded_or_foreign: %', s->>'scope';
    end if;

    insert into public.courses (user_id, name)
      values (p_user, btrim(s->>'course'))
      on conflict (user_id, name) do nothing;
    select id into v_course from public.courses
      where user_id = p_user and name = btrim(s->>'course');
    v_courses := array_append(v_courses, v_course);

    insert into public.summaries (user_id, course_id, scope, title, position, markdown, sources, images, generated_at)
    values (
      p_user, v_course, s->>'scope', btrim(s->>'title'),
      coalesce((s->>'position')::smallint, 0),
      s->>'markdown',
      coalesce((select array_agg(t) from jsonb_array_elements_text(
        case when jsonb_typeof(s->'sources') = 'array' then s->'sources' else '[]'::jsonb end) as t), '{}'),
      v_images,
      now()
    )
    on conflict (user_id, course_id, scope) do update
      set title = excluded.title,
          position = excluded.position,
          markdown = excluded.markdown,
          sources = excluded.sources,
          images = excluded.images,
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
