-- Höchstintervall 14 Tage (Entscheidung vom 20.12.2026, siehe apps/web/src/lib/fsrs.ts
-- MAXIMUM_INTERVAL_DAYS). Bereits weiter geplante Karten werden einmalig vorgezogen.
-- Reine Datenänderung an cards; review_logs bleibt unverändert.
update public.cards
set due = last_review + interval '14 days',
    scheduled_days = 14
where last_review is not null
  and due > last_review + interval '14 days';
