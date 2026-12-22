-- Klausurplan (Entscheidung vom 22.12.2026, siehe apps/web/src/lib/fsrs.ts): bereits gelernte Karten
-- einmalig auf die neuen, kürzeren Intervalle vorziehen. Reine Datenänderung an cards – die
-- Gedächtniswerte (stability, difficulty) und review_logs bleiben unverändert, und keine Karte
-- wird nach hinten geschoben.
--
-- Leiter: Zahl der verschiedenen Tage mit „Gut“ oder „Einfach“ seit dem letzten „Nochmal“ → 2, 4,
-- dann 7 Tage; war die letzte Bewertung „Schwer“, die Hälfte (mindestens 1 Tag).
-- Deckel nach Klausurtermin: 15 % der Resttage, 3 bis 7 Tage (ohne oder nach der Klausur 14).
with logs as (
  select
    l.card_id, l.rating, l.reviewed_at,
    max(l.reviewed_at) filter (where l.rating = 1) over (partition by l.card_id) as last_again
  from public.review_logs l
), history as (
  select
    card_id,
    count(distinct (reviewed_at at time zone 'Europe/Berlin')::date)
      filter (where rating >= 3 and (last_again is null or reviewed_at > last_again)) as days,
    (array_agg(rating order by reviewed_at desc))[1] as last_rating
  from logs
  group by card_id
), limits as (
  select
    c.id,
    case when h.days <= 1 then 2 when h.days = 2 then 4 when h.days = 3 then 7 else 14 end as good,
    h.last_rating,
    case
      when co.exam_date is null or co.exam_date < (now() at time zone 'Europe/Berlin')::date then 14
      else least(7, greatest(3,
        round((co.exam_date - (now() at time zone 'Europe/Berlin')::date) * 0.15)::integer))
    end as cap
  from public.cards c
  join public.notes n on n.id = c.note_id
  join public.courses co on co.id = n.course_id
  join history h on h.card_id = c.id
  where c.state = 2 and c.last_review is not null
), target as (
  select
    id,
    case when last_rating = 2 then greatest(1, round(least(good, cap) / 2.0))::integer
         else least(good, cap) end as days
  from limits
)
update public.cards c
set scheduled_days = t.days,
    due = c.last_review + make_interval(days => t.days)
from target t
where t.id = c.id
  and c.due > c.last_review + make_interval(days => t.days);

-- Kürzere Intervalle heißen mehr Wiederholungen am Tag; das alte Limit von 200 hätte vor der Klausur
-- fällige Karten ausgeblendet. Gespeicherte Einstellungen bleiben, wie sie sind.
alter table public.settings alter column max_reviews_per_day set default 400;
