# Aufgaben erzeugen (Kapitelpfad und Klausurmodus, v2)

Versionierter Prompt-Baustein für `/aufgaben`. Änderungen an Aufbau und Qualität der Aufgaben
laufen über diese Datei.

**v2 (30.12.2026):** Übungen waren zu leicht und zu kurz. `uebung` steht jetzt am Kapitelende (auch
in der Zusammenfassung) und hat Klausurniveau: mehrschrittig, 5–9 Aufgaben je Kapitel. Die früheren
Einzeiler liegen im Klausurpool.

**v1 (20.12.2026):** erste Fassung. Vortest, Übung und Klausurpool je Kapitel der
Zusammenfassung, im Format der echten Klausur.

## Ziel

Die Aufgaben tragen den Lernablauf je Kapitel und die Probeklausuren:

| purpose | Wo | Zweck | Umfang je Kapitel |
| --- | --- | --- | --- |
| `vortest` | Schritt 1 im Kapitelpfad, **vor** dem Lesen | Vorwissen aktivieren, Lücken sichtbar machen; kurz, MC | 3–4, je 1 Minute |
| `uebung` | Schritt 5 im Kapitelpfad und am Ende des Kapitels in der Zusammenfassung | mehrschrittig auf Klausurniveau rechnen, auswerten, erklären | 5–9, zusammen 25–75 Minuten |
| `klausur` | Klausurmodus und „Fehler wiederholen“ | Pool für zeitgestoppte Probeklausuren | 6–10 |

Der Klausurmodus stellt aus dem Pool (ohne Vortest) Aufgaben bis zur gewählten Zeit zusammen –
zuerst unbearbeitete, dann falsch gelöste. Der Pool soll mindestens die halbe Klausurdauer füllen.

## Lies vorher

1. `kurse/<kurs>/pruefungsprofil.md` – Aufgabentypen und Gewichtung (MC, Zahlenfeld, offen).
2. `kurse/<kurs>/_zusammenfassung/*.md` – Kapitel (`scope`) und Inhalte. Aufgaben gibt es nur zu
   Kapiteln mit `position > 0`; `chapter` = exakt der `scope`.
3. Übungen und Lösungen unter `_extrakt/` – so wird gefragt und gerechnet.

## Aufgabentypen

- **`mc`:** 4 Optionen (2–8 erlaubt), eine oder mehrere richtig – bewertet wird alles oder nichts.
  Falsche Optionen sind echte Fallen aus der Zusammenfassung (vertauschte Richtungen, verwechselte
  Begriffe, typische Rechenfehler). `why` kurz bei den Fallen. Bei mehreren richtigen Optionen
  `points` ≥ 2.
- **`zahl`:** eindeutiges Ergebnis `answer` mit `tolerance` (Rundung der verlangten
  Nachkommastellen) und `unit` (%, x, Tage, Mio. €). Im Prompt sagen, wie gerundet wird und in
  welcher Einheit (Prozent als Zahl, z. B. 24,7). Die App versteht Komma, Punkt, Tausenderpunkt und
  Einheiten.
- **`offen`:** nur, wenn die Klausur offene Aufgaben hat. `rubric` = Bewertungskriterien mit Punkten;
  ihre Summe ist `points`. Jedes Kriterium ist allein prüfbar („Pfad S–A–B–C–G“, nicht „gut
  erklärt“).

## Regeln

1. **Eigene Zahlen.** Rechenaufgaben übernehmen die Methode aus Vorlesung/Übung, aber nicht die
   Zahlen der Übung (sonst prüft die Aufgabe Erinnerung statt Können). Ausnahme: Vortest.
2. **Jede Zahl per Skript nachrechnen** (`assert` im Generator), auch die Werte in `solution`.
3. **`solution`** zeigt den Rechenweg als nummerierte Schritte bzw. die Begründung – kurz, in
   Markdown mit Formeln in `$…$`. Kein HTML.
4. **`source_ref`** in Kurzform wie in der Zusammenfassung, z. B. `Tut5 F22–29`.
5. **`minutes`** realistisch nach Klausurtempo (Pool: MC 1–2, Rechnen 2–5; Übung: MC 3–6, Rechnen 4–14,
   offen 10–16).
6. **`key`** stabil und eindeutig: `<kurskürzel>-<kapitelnummer>-<v|u|k><n>`, z. B. `pe-05-u2`.
   Bei Überarbeitungen den Schlüssel behalten, dann bleiben die Versuche erhalten.
7. **Übungen auf Klausurniveau:** mindestens drei Rechen- oder Denkschritte, neuer Sachverhalt statt
   Beispiel aus der Zusammenfassung, irrelevante oder leicht verwechselbare Angaben, rückwärts rechnen
   oder Annahmen ändern. MC als Fall oder Ergebnistabelle mit 4–5 Aussagen, mehrere richtig, jede mit
   `why`. Die Lösung nennt die typische Falle.
8. **Jede Aufgabe steht für sich**, kein „wie zuvor“: Der Klausurmodus mischt die Aufgaben.
9. Nur Inhalte aus den Quellen; Deutsch, Fachbegriffe in der Kurssprache.

## Ausgabe

`kurse/<kurs>/_aufgaben/aufgaben.tasks.json`:

```json
{
  "course": "<exakt der Kursname>",
  "exam": { "date": "2027-02-11", "minutes": 90 },
  "tasks": [
    {
      "key": "pe-05-u1", "chapter": "05-lbo-modelling", "purpose": "uebung", "kind": "zahl",
      "prompt": "…", "answer": 786.8, "tolerance": 0.5, "unit": "",
      "solution": "$500 \\cdot 1{,}12^4 = 786{,}8$", "points": 2, "minutes": 3, "source_ref": "Lernpfad Step 3"
    }
  ]
}
```

`exam` setzt Termin und Dauer nur, wenn sie am Kurs noch fehlen. Ein Python-Generator im
Scratchpad mit Hilfsfunktionen `mc()`, `zahl()`, `offen()` und Kontrollrechnungen ist sinnvoll.
Zum Schluss `pnpm tasks:validate "<datei>"`; importieren mit `pnpm tasks:import "<datei>" --linked`
(`--replace` entfernt Aufgaben, die nicht mehr in der Datei stehen, **samt den gespeicherten Versuchen**;
stattdessen `purpose` ändern und den Schlüssel behalten).
