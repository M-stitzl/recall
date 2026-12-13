---
description: Erzeugt aus allen Kursunterlagen ein Lernskript (Überblick + ein Abschnitt pro Block) und prüft es
argument-hint: <Kursordner, z. B. "kurse/Private Equity">
---

Erzeuge die Zusammenfassung für: $ARGUMENTS

Kursmaterial bleibt lokal: nichts aus `kurse/` hochladen, committen oder an externe Dienste
senden. In die Datenbank kommen nur eigene Formulierungen.

1. **Extraktion.** `pipeline/.venv/Scripts/python pipeline/recall_pipeline.py extract "<kursordner>"`.
2. **Prüfungsprofil.** Fehlt `kurse/<kurs>/pruefungsprofil.md`, zuerst `/pruefungsprofil`.
3. **Schreiben.** Exakt nach `pipeline/prompts/zusammenfassung.md`. Markdown je Abschnitt nach
   `kurse/<kurs>/_zusammenfassung/<scope>.md`, dann zu
   `kurse/<kurs>/_zusammenfassung/zusammenfassung.summary.json` zusammenfügen.
4. **Prüfen.** Jeden Abschnitt gegen die Quellen gegenlesen (möglichst durch einen Subagenten):
   erfundene Aussagen, falsche Formeln, fehlende Themen mit Gewicht „hoch“. Rechenbeispiele per
   Skript nachrechnen.
5. **Validieren.** `pnpm summaries:validate "<datei>"` muss fehlerfrei durchlaufen.
6. **Bericht.** Abschnitte mit Wortzahl, was die Quellen nicht hergeben. Importieren mit
   `pnpm summaries:import "<datei>" --linked` nur, wenn ich es sage.
