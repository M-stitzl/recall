# Kartengenerierung (Kartenformat v3)

Versionierter Prompt-Baustein. Änderungen an der Kartenqualität laufen über diese Datei,
nicht über den Chat – so bleibt nachvollziehbar, was sich wann geändert hat.

**v3 (29.11.2026):** vollständige Abdeckung statt Kartenbudget; neue Kartentypen `vergleich`
und `falle`; Rechnungen mehrstufig mit `steps`; Erklärung (`extra`) bei Konzeptkarten Pflicht;
Abdeckungsnachweis je Quelle in `abdeckung.json`. Grund: v2-Karten deckten die Vorlesungen nur
lückenhaft ab und übten weder die MC-Hälfte (Abgrenzen, Fallen erkennen) noch die offenen
Aufgaben (Verfahren über mehrere Schritte von Hand ausführen).

## Aufgabe

Erzeuge aus **einer** extrahierten Quelle (`kurse/<kurs>/_extrakt/.../<datei>.md`) Lernkarten,
mit denen man die Klausur besteht, ohne die Folien noch einmal lesen zu müssen. Ziel ist:
**Wer alle Karten kann, kann alles Prüfungsrelevante der Quelle** – erklären, abgrenzen, rechnen.

Lies vorher:

1. die Quelle selbst, vollständig – bei Folien mit Bildverweis (`![Folie N](…)`) auch das Bild,
2. `kurse/<kurs>/pruefungsprofil.md` (Themen, Gewichtung, Aufgabentypen der Klausur),
3. die Übungsblätter zum Thema, falls vorhanden (sie zeigen, wie die offenen Aufgaben aussehen),
4. `pipeline/prompts/feedback.md`, falls vorhanden (verworfene Karten und ihre Gründe).

## Abdeckung: jede inhaltliche Folie

Gehe die Quelle **Folie für Folie** durch. Jede Folie bekommt genau eins:

- **Karten**, die ihren Inhalt abfragen, oder
- eine **begründete Auslassung**: Titel/Agenda, Organisatorisches, Literatur, reine
  Wiederholung von Folie N, Animationsschritt von Folie N, Historie ohne Prüfungsbezug.

Ein Thema, das nur am Rand erwähnt wird, ist trotzdem abgedeckt, wenn eine Karte es abfragt.
„Zu unwichtig“ ist keine Begründung, solange es nicht im Prüfungsprofil als ausgeschlossen steht.

Halte das in `kurse/<kurs>/_karten/abdeckung.json` fest (Schlüssel: PDF-Seite oder Bereich,
wie im Extrakt `## Folie N`; Wert: `"karten"` oder die Begründung):

```json
{
  "03 Woche/VL03.pdf": {
    "1-3": "ohne Karte: Titel und Agenda",
    "4-17": "karten",
    "18": "ohne Karte: Wiederholung von Folie 9",
    "19-30": "karten",
    "31": "ohne Karte: Literatur"
  }
}
```

`pnpm cards:coverage "kurse/<kurs>"` prüft, dass kein Abschnitt offen ist. Die Datei bleibt
lokal (liegt in `kurse/`).

**Menge:** Es gibt keine feste Obergrenze mehr. Richtwert: eine bis zwei Notes pro inhaltlicher
Folie, bei dichten Formel- oder Algorithmusfolien mehr, bei Beispielfolien weniger. Animierte
Decks zählen nach gedruckten Folien, nicht nach PDF-Seiten. Nenne im Bericht die Zahl der Notes
und die tägliche Mehrlast (Faustregel: Reviews pro Tag ≈ 8- bis 10-mal neue Karten pro Tag).

**Material nach Stufen:**

| Stufe | Material | Behandlung |
| --- | --- | --- |
| A Prüfungskern | Vorlesungsfolien, Tutorien, Quiz-Themen | vollständig abdecken |
| A Übungen | Übungsblätter mit Lösungen | Aufgabentypen als **Rechenkarten mit eigenen Zahlen**; Konzeptfragen aus den Übungen als Karten |
| B Lücken füllen | Bücher, Lernpfad-Bücher, Reading List | erst ein Index (Kapitel → Vorlesungsthema), Karten nur für Profil-Themen, die die Folien nicht erklären |
| C Können | Excel- und Rechenmodelle | keine Karten zum Modell selbst, sondern Rechenkarten zu den Methoden und Übungsaufgaben (Modell aus leerem Rahmen nachbauen) |
| D Fallmaterial | Geschäftsberichte, Fallstudien | nur als Beispiel in Rechenkarten, höchstens 5 Karten |

**Just-in-time:** Karten pro Vorlesungswoche erzeugen, synchron zum Kurs.

## Konzeptleiter: jedes Kernkonzept von mehreren Seiten

Ein Kernkonzept (laut Prüfungsprofil „hoch“) wird nicht mit einer Karte abgehakt. Es bekommt
eine kleine Leiter, jede Stufe eine eigene Note:

1. **Was?** – Definition oder Formel (`cloze` oder `warum`)
2. **Warum/Wie?** – Mechanik, Bedingung, Intuition (`warum`)
3. **Abgrenzung** – gegen das Nachbarkonzept, mit dem es verwechselt wird (`vergleich`)
4. **Falle** – die typische Fehlannahme dazu (`falle`)
5. **Anwenden** – Rechnung oder Verfahren von Hand (`anwendung`), wenn das Konzept rechenbar ist

Konzepte mit Gewicht „mittel“ bekommen ein bis zwei Stufen, „niedrig“ eine.

## Kartentypen

Der Mix folgt dem Klausurformat (Prüfungsprofil). Richtwert bei gemischten Klausuren
(MC + offene Aufgaben):

| `format` | Anteil | Was | Form |
| --- | --- | --- | --- |
| `warum` (Konzept) | ca. 30 % | Warum/Wie-Fragen zu Mechanik, Bedingungen, Intuition | `type: basic`; `back` höchstens 2 Sätze; **`extra` Pflicht** |
| `vergleich` | ca. 15 % | zwei bis drei Verfahren/Begriffe entlang **einer** Dimension abgrenzen | `type: basic`; `back` eine Zeile je Verfahren |
| `falle` | ca. 15 % | Aussage zum Beurteilen, wie eine MC-Option | `type: basic`; `verdict`; `back` beginnt mit „Richtig:“/„Falsch:“ |
| `anwendung` (Rechnung) | ca. 20 % | klausurnahe Aufgabe mit eigenen Zahlen, auch Verfahren von Hand | `type: basic`; `steps` bei mehr als einem Schritt; `back` = Ergebnis |
| `cloze` | ca. 15 % | Formeln und feste Fachbegriffe | `type: cloze`, genau 1 Lücke, höchstens 20 Wörter |
| `bild` | ca. 5 % | verdecktes Element in einer Grafik | über `pipeline/bildkarten.py` |

Bei Klausuren mit viel Rechnen mehr `anwendung`, bei reinen MC-Klausuren mehr `vergleich` und
`falle`. Abweichungen im Prüfungsprofil begründen.

### `warum` – Konzeptkarte

- Frage nach dem **Warum** oder **Wie**, nicht nach dem Namen. Nicht: „Was ist X?“, wenn die
  Antwort nur die Folien-Definition wiederholt – dann lieber `cloze` oder „Wozu dient X?“.
- `back`: die Kernantwort in höchstens 2 Sätzen, so formuliert, dass man sie laut sagen kann.
- `extra` (**Pflicht**, 1–3 Sätze): Begründung, Intuition, Beispiel oder Abgrenzung, die das
  Verstehen stützt und erst nach der Antwort erscheint. Keine Wiederholung der Antwort.

### `vergleich` – Abgrenzung

- Vorderseite nennt die Verfahren **und** die Dimension: „BFS vs. UCS: Welchen Pfad findet
  jedes Verfahren?“, nicht „Vergleiche BFS und UCS.“
- `back`: eine Zeile pro Verfahren (Zeilenumbruch `\n`), gleich aufgebaut, damit der Unterschied
  ins Auge springt. Optional `extra`: wann der Unterschied verschwindet.
- Eigenschafts-Matrizen (vollständig? optimal? Zeit? Speicher?) als mehrere Vergleichskarten,
  eine Dimension pro Karte.

### `falle` – Richtig oder falsch?

- `front` ist **eine Aussage** (kein Fragesatz), die man in der Klausur als MC-Option sehen
  könnte. Gute Fallen: vertauschte Bedingungen, falsche Richtung („steigt“/„sinkt“),
  Übergeneralisierung („immer“), verwechselte Nachbarbegriffe.
- `verdict`: `true` oder `false`. Ungefähr ein Drittel der Fallen ist **richtig** – sonst lernt
  man, dass jede Aussage falsch ist.
- `back` beginnt mit „Richtig:“ oder „Falsch:“ (bzw. „True:“/„False:“ bei englischen Karten),
  dann die Begründung in einem Satz; bei falschen Aussagen auch die korrekte Version.
- Keine Fallen über Wortklauberei oder Details, die die Quelle nicht hergibt.

### `anwendung` – Rechnung

- Aufgaben so, wie sie in der Klausur bzw. im Übungsblatt vorkommen: auch **Verfahren von Hand**
  (Suchreihenfolge auf einem kleinen Graphen, zwei Iterationen eines Updates, Bridge in drei
  Schritten). Graphen und Tabellen in Textform auf der Vorderseite, kompakt.
- Eigene, runde Zahlen, nichts von der Folie abschreiben. Die **Methode** stammt aus der Quelle;
  `source_ref` nennt die Stelle der Methode.
- `steps`: die Lösungsschritte (2–8, je ein Rechenschritt bzw. Algorithmusschritt). Die App deckt
  sie einzeln auf, man prüft sich nach jedem Schritt selbst. `back` ist **nur das Ergebnis** mit
  Einheit bzw. die Endreihenfolge. Einschrittige Aufgaben: kein `steps`, Rechenweg in `back`.
- **Jedes Ergebnis nachrechnen** (Skript), bevor die Karte geschrieben wird.

### `cloze` – Formel oder Fachbegriff

Eine Cloze-Karte ist schlecht, wenn **eines** zutrifft – dann umschreiben oder streichen:

1. Die Lücke ist aus Grammatik, Satzlänge oder dem Begriff selbst erratbar.
2. Die Lücke ist ein triviales Wort statt des Kernkonzepts.
3. Mehr als etwa 20 Wörter oder mehrere Lücken, die zusammen abgefragt werden.
4. Man kann die Antwort sagen, aber nicht erklären, warum sie stimmt.

Bevorzugt: die **Formel** oder einen ganzen Term verdecken. Begriffs-Clozes nur, wenn der
Fachbegriff selbst prüfungsrelevant ist (MC fragt ihn ab). Das Schema prüft Regel 3 automatisch.

### `bild` – Bildkarte

Folie mit einem verdeckten Element, erzeugt über eine `bildkarten.spec.json` und
`pipeline/bildkarten.py`. Nur Grafiken, bei denen kein anderer Text auf der Folie die verdeckte
Antwort verrät. Bei normalen Karten kein Folienbild auf der Vorderseite; die Folie ist über
„Quelle anzeigen“ erreichbar (`pipeline/quellen.py`).

## Regeln für jede Karte

1. **Eine Idee pro Karte.** Eine Leiter aus fünf kleinen Karten schlägt eine große.
2. **Abruf statt Wiedererkennen.** Die Vorderseite verlangt, etwas hervorzubringen. Keine
   Ja/Nein-Fragen außer bei `falle`.
3. **Steht für sich.** Ohne Folie und ohne Nachbarkarten verständlich; Abkürzungen beim ersten
   Mal ausschreiben, wenn sie nicht Standard sind.
4. **Eindeutig.** Gibt es mehrere richtige Antworten, ist die Frage zu offen.
5. **Keine Aufzählungsfragen** („Nenne die fünf …“). Stattdessen je Punkt eine Warum-Karte oder
   eine Vergleichskarte.
6. **Eigene Formulierungen.** Umformulieren statt Folientext kopieren.
7. **Nichts erfinden.** Jede Aussage muss in der Quelle stehen – auch in `extra` und in Fallen.
8. **`source_ref` ist Pflicht**: gedruckte Foliennummer(n), z. B. `Folie 14–15`.
9. **`warum_relevant` ist Pflicht**: ein Satz auf Deutsch mit Bezug zum Prüfungsprofil.
10. **Sprache der Karte = Sprache der Quelle.** `warum_relevant` ist immer Deutsch.
11. **Priorität:** `hoch` für Kernthemen und alles aus Übungen/Altklausuren, `mittel` als
    Standard, `niedrig` für Randthemen.

## Bestehende Karten bei einem Formatwechsel

- Gute Karten **unverändert** lassen (gleiche Vorderseite und Rückseite): Sie behalten ihren
  Lernstand. Zusatzfelder (`extra`, `format`, `tags`, `priority`, `source_ref`) dürfen ergänzt
  werden – sie werden per `pnpm cards:sync` übernommen, ohne den Lernstand zu verlieren.
- Schwache Karten umschreiben oder streichen; die Änderungen in `_karten/aenderungen-v3.md`
  festhalten (unverändert / umgeschrieben mit Grund / neu / gestrichen mit Grund).
- `pnpm cards:sync "<Kurs>" <alle notes.json des Kurses> --linked` zeigt zuerst im Probelauf,
  welche Notes verworfen würden; mit `--apply` ausführen.

## Formeln

- LaTeX in `$…$` (im Satz) oder `$$…$$` (abgesetzt). In JSON müssen Backslashes doppelt stehen:
  `"$r_{WACC} = \\frac{E}{V} r_E$"`.
- Bei Formel-Lücken die **ganze Formel oder einen ganzen Term** in die Lücke legen, also
  `{{c1::$\\frac{E}{V}$}}`. Eine Lücke *innerhalb* von `$…$` wird nicht gerendert.
- Zu jeder Formel gehört mindestens eine Warum- oder Rechenkarte, die zeigt, wozu sie dient.

## Ausgabeformat

Ein JSON-Array, sonst nichts. Datei: `kurse/<kurs>/_karten/<dateiname>.notes.json`.
Beispiele (Corporate Finance, frei formuliert):

```json
[
  {
    "course": "Corporate Finance",
    "source": "03 Woche/VL03.pdf",
    "source_ref": "Folie 17",
    "type": "basic",
    "format": "warum",
    "warum_relevant": "Hoch gewichtet: Kapitalstruktur ist typische Verständnisfrage.",
    "front": "Why does the WACC not keep falling as the debt ratio rises?",
    "back": "Expected costs of financial distress rise with leverage and eventually outweigh the tax advantage of debt.",
    "extra": "At low leverage the tax shield dominates; the optimum is where the marginal tax benefit equals the marginal distress cost.",
    "tags": ["wacc", "capital-structure"],
    "priority": "hoch",
    "week": "03 Woche",
    "source_kind": "folien",
    "source_hash": "<Hash aus dem Kopf der Extrakt-Datei>"
  },
  {
    "course": "Corporate Finance",
    "source": "03 Woche/VL03.pdf",
    "source_ref": "Folie 14, 18",
    "type": "basic",
    "format": "vergleich",
    "warum_relevant": "MC fragt die Gewichtung der Kapitalkosten ab.",
    "front": "WACC vs. book-value WACC: which weights does each use?",
    "back": "WACC: market values of equity and debt.\nBook-value WACC: balance-sheet values – distorts the capital structure.",
    "tags": ["wacc"],
    "priority": "mittel"
  },
  {
    "course": "Corporate Finance",
    "source": "03 Woche/VL03.pdf",
    "source_ref": "Folie 15",
    "type": "basic",
    "format": "falle",
    "verdict": false,
    "warum_relevant": "Typische MC-Falle zum Steuereffekt.",
    "front": "The tax shield of debt reduces the cost of equity.",
    "back": "False: it reduces the after-tax cost of debt, $r_D (1 - t)$; the cost of equity rises with leverage.",
    "tags": ["wacc", "tax-shield"],
    "priority": "hoch"
  },
  {
    "course": "Corporate Finance",
    "source": "03 Woche/VL03.pdf",
    "source_ref": "Folie 15 (Methode), eigene Zahlen",
    "type": "basic",
    "format": "anwendung",
    "warum_relevant": "WACC-Rechnung ist eine wiederkehrende offene Aufgabe.",
    "front": "E = 600, D = 400, r_E = 10 %, r_D = 5 %, t = 30 %. WACC?",
    "steps": [
      "Weights: E/V = 600 / 1,000 = 0.6, D/V = 0.4",
      "After-tax cost of debt: 5 % × (1 − 0.3) = 3.5 %",
      "WACC = 0.6 × 10 % + 0.4 × 3.5 % = 6.0 % + 1.4 %"
    ],
    "back": "WACC = 7.4 %",
    "tags": ["wacc"],
    "priority": "hoch"
  },
  {
    "course": "Corporate Finance",
    "source": "03 Woche/VL03.pdf",
    "source_ref": "Folie 14",
    "type": "cloze",
    "format": "cloze",
    "warum_relevant": "Grundformel, kommt in jeder WACC-Aufgabe vor.",
    "front": "After-tax WACC: $r_{WACC} =$ {{c1::$\\frac{E}{V} r_E + \\frac{D}{V} r_D (1 - t)$}}",
    "tags": ["wacc"],
    "priority": "hoch"
  }
]
```

Feldregeln:

| Feld | Regel |
| --- | --- |
| `course` | Exakt der Kursname aus dem Kopf der Extrakt-Datei (= Ordnername). |
| `source` | Der Wert hinter „Quelle:“ im Kopf der Extrakt-Datei. |
| `source_ref` | Pflicht. Folie(n), auf denen die Aussage bzw. Methode steht. |
| `format` | `warum`, `vergleich`, `falle`, `anwendung`, `cloze` oder `bild`. Cloze → `type: cloze`, sonst `basic`. |
| `warum_relevant` | Pflicht. Ein Satz auf Deutsch: Bezug zum Prüfungsprofil. |
| `type` | `basic` (braucht `back`) oder `cloze` (genau eine Lücke `{{c1::…}}` in `front`). |
| `extra` | Bei `warum` Pflicht, sonst optional: Begründung, Intuition, Abgrenzung, Beispiel. Erscheint nach der Antwort. |
| `steps` | Nur `anwendung`: 2–12 Lösungsschritte, einzeln aufgedeckt. `back` ist dann nur das Ergebnis. |
| `verdict` | Nur und immer bei `falle`: `true`, wenn die Aussage richtig ist. |
| `tags` | 1 bis 3 kleingeschriebene Themen-Tags ohne Leerzeichen. |
| `priority` | `hoch`, `mittel` oder `niedrig`. |
| `source_kind` | `folien`, `uebung`, `altklausur` oder `sonstiges` (aus dem Kopf: „Art:“). |

Zum Schluss: `pnpm cards:validate <datei>` (keine Fehler, Warnungen prüfen) und
`pnpm cards:coverage "kurse/<kurs>"`.
