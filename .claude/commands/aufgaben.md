---
description: Erzeugt Vortest-, Übungs- und Klausuraufgaben je Kapitel und prüft sie
argument-hint: <Kursordner, z. B. "kurse/Private Equity">
---

Erzeuge die Aufgaben für: $ARGUMENTS

Kursmaterial bleibt lokal: nichts aus `kurse/` hochladen, committen oder an externe Dienste
senden. In die Datenbank kommen nur eigene Formulierungen.

1. **Voraussetzungen.** Prüfungsprofil und Zusammenfassung müssen existieren (sonst zuerst
   `/pruefungsprofil` bzw. `/zusammenfassung`). Die Kapitel sind die `scope`s mit `position > 0`.
2. **Schreiben.** Exakt nach `pipeline/prompts/aufgaben.md`, über einen Generator mit
   Kontrollrechnungen, nach `kurse/<kurs>/_aufgaben/aufgaben.tasks.json`.
3. **Prüfen.** Jede Aufgabe gegen die Zusammenfassung gegenlesen: genau eine eindeutige Lösung,
   Fallen fachlich falsch, Zahlen nachgerechnet, `chapter` = vorhandener `scope`.
4. **Validieren.** `pnpm tasks:validate "<datei>"` muss fehlerfrei durchlaufen.
5. **Bericht.** Anzahl je Kapitel und Typ, Minuten des Klausurpools. Importieren mit
   `pnpm tasks:import "<datei>" --linked` nur, wenn ich es sage.
