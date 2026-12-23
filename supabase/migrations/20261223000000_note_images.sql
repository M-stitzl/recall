-- Eigene Bilder auf Karten: beim Bearbeiten hinzugefügt, auf Vorder- oder Rückseite angezeigt.
-- Die Dateien liegen im privaten Bucket „slides“ unter <user_id>/karten/ (bestehende Regeln: nur Eigentümer).

-- Liste aus {path, side}; Pfade nur im eigenen Ordner, höchstens 6 Bilder.
create function public.note_images_valid(p_images jsonb, p_user uuid)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select case
    when jsonb_typeof(p_images) is distinct from 'array' then false
    when jsonb_array_length(p_images) > 6 then false
    else not exists (
      select 1 from jsonb_array_elements(p_images) as image
      where jsonb_typeof(image) is distinct from 'object'
        or coalesce(image->>'side', '') not in ('front', 'back')
        or coalesce(image->>'path', '') !~ ('^' || p_user::text || '/karten/[A-Za-z0-9-]+\.(png|jpg)$')
    )
  end;
$$;

alter table public.notes
  add column images jsonb not null default '[]'::jsonb,
  add constraint notes_images_valid check (public.note_images_valid(images, user_id));

comment on column public.notes.images is
  'Eigene Bilder: [{"path": "<user_id>/karten/<uuid>.jpg", "side": "front" | "back"}]';

-- Lernsicht: neue Spalte nur am Ende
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
  n.steps, n.verdict,
  n.images
from public.cards c
join public.notes n on n.id = c.note_id and n.status = 'approved'
join public.courses co on co.id = n.course_id
left join public.sources s on s.id = n.source_id;
