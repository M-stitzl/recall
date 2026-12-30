# Zusammenfassung erzeugen (Lernskript v1)

Versionierter Prompt-Baustein für `/zusammenfassung`. Änderungen an Aufbau und Qualität der
Zusammenfassungen laufen über diese Datei.

**v1 (12.12.2026):** erste Fassung. Ein Überblick für den ganzen Kurs plus ein Abschnitt pro
Vorlesungsblock, aus allen extrahierten Quellen, auf das Prüfungsprofil zugeschnitten.

## Ziel

Ein Lernskript, mit dem man sich **in der letzten Woche vor der Klausur** den ganzen Stoff
zurückholt: kürzer als die Folien, vollständig in allem, was prüfungsrelevant ist, und nach dem
Klausurformat gewichtet. Die Karteikarten üben den Abruf; die Zusammenfassung liefert den
Zusammenhang, den einzelne Karten nicht zeigen.

## Lies vorher

1. `kurse/<kurs>/pruefungsprofil.md` – Format, Gewichtung, Aufgabentypen, Formeln.
2. `kurse/<kurs>/manifest.json` – welche Quellen es gibt (Art, Woche).
3. **Alle** Extrakte unter `kurse/<kurs>/_extrakt/`, vollständig. Folienbilder ansehen, wenn der
   Text einer Folie allein nicht verständlich ist (Grafiken, Tabellen, Frameworks).
4. Übungen und Lösungen: Sie zeigen, wie gerechnet und gefragt wird.
5. Vorhandene Karten (`_karten/*.notes.json`) nur zum Abgleich der Begriffe, nicht als Quelle.

## Abschnitte (`scope`)

| scope | Titel | Inhalt |
| --- | --- | --- |
| `00-kurs` | Überblick | Der rote Faden des Kurses auf einer Seite, Klausurformat, die 10–15 Dinge, die sicher sitzen müssen, Formelsammlung, Lernplan bis zur Klausur |
| `<nn>-<block>` | Name des Blocks | ein Abschnitt pro Vorlesungsordner bzw. Themenblock, in Kursreihenfolge (`position` = Ordnernummer) |

`scope` nur aus a–z, 0–9 und Bindestrich, aus dem Ordnernamen abgeleitet, z. B.
`04-investment-process-i`. Ein Ordner ohne prüfungsrelevante Inhalte (nur Organisatorisches)
bekommt keinen Abschnitt; das steht dann im Überblick.

## Aufbau eines Block-Abschnitts

```markdown
## Worum es geht
Zwei bis vier Sätze: Fragestellung des Blocks und wie er an den vorigen anschließt.

## <Thema 1>
Erklärung in eigenen Worten: Definition → Mechanik/Intuition → Abgrenzung → Beispiel.
Formeln in $…$ bzw. $$…$$ mit Erklärung jeder Größe.

> **Klausur:** Wie das Thema laut Prüfungsprofil abgefragt wird (MC-Falle, Rechenweg, typische Zahl).

## <Thema 2> …

## Typische Fallen
- Aussage, die falsch ist → warum, und was richtig ist.

## Rechenwege
Je Aufgabentyp aus Übungen: Schritte als nummerierte Liste, ein **eigenes** Zahlenbeispiel
durchgerechnet (Ergebnis per Skript nachrechnen).
```

Kein Selbsttest (seit 30.12.2026): Am Kapitelende zeigt die App die Übungen aus `/aufgaben`.

Überschriften: `##` für Themen, `###` für Unterthemen. Die App baut daraus das Inhaltsverzeichnis.

## Aufbau des Überblicks (`00-kurs`)

1. `## Klausur auf einen Blick` – Format, Dauer, Hilfsmittel, Aufgabentypen, Gewichtung als Tabelle.
2. `## Der rote Faden` – die Logik des Kurses in einem Absatz pro Block.
3. `## Was sicher sitzen muss` – nummerierte Liste der 10–15 wichtigsten Aussagen/Methoden,
   je mit Verweis auf den Block.
4. `## Formelsammlung` – Tabelle Formel | Bedeutung | Block.
5. `## Begriffe, die verwechselt werden` – Tabelle Begriff A | Begriff B | Unterschied.
6. `## Lernplan bis zur Klausur` – Wochen bis zum Klausurtermin (aus dem Profil), je Woche:
   welche Blöcke, welche Übungen nachrechnen. Wenn der Termin unbekannt ist: als Reihenfolge.
7. `## Lücken der Unterlagen` – was laut Profil prüfungsrelevant ist, aber in den Unterlagen
   fehlt (z. B. Gastvorträge ohne Folien, nicht geladene Lernpfade). Ehrlich benennen.

## Regeln

1. **Eigene Formulierungen.** Kein Folientext abschreiben, keine Folien-Aufzählungen
   übernehmen. Erklären, nicht stichpunktartig wiedergeben.
2. **Nichts erfinden.** Jede inhaltliche Aussage stammt aus den Quellen. Allgemeinwissen nur zur
   Erklärung eines Quelleninhalts und dann knapp. Unklare Stellen als solche markieren.
3. **Quellenverweise** am Ende eines Themas in Kurzform, z. B. `*(Intro F7–9; Tut3 F38)*`.
   Immer genau so (Stern, Klammer): Die App macht daraus Buttons, die die Folien zeigen. Jedes Kürzel
   steht in `_zusammenfassung/quellen.json`; danach `pipeline/quellen.py` laufen lassen und stichprobenartig
   prüfen, ob die Folie passt (gedruckte Nummer und PDF-Seite können abweichen: `"pages": true`).
4. **Gewichtung wie im Profil:** „hoch“ ausführlich mit Beispiel und Klausurhinweis, „mittel“
   kompakt, „niedrig“ in einem Satz oder einer Tabellenzeile.
5. **Klausurformat beachten:** MC → Abgrenzungen und Fallen betonen; Rechnen → Rechenwege mit
   Zahlen; Freitext/Essay → Argumentationsgerüste (These, Begründung, Beispiel, Grenzen);
   Open Book → Struktur und Vorgehen statt Definitionen zum Auswendiglernen.
6. **Sprache:** Deutsch; Fachbegriffe in der Kurssprache (meist Englisch) beibehalten und beim
   ersten Auftreten kurz übersetzen.
7. **Nur Markdown**, kein HTML. Erlaubt: Überschriften, Absätze, Listen, Tabellen, `> ` für
   Klausurhinweise, `**fett**`, `` `code` ``, `---`, Formeln in `$…$`/`$$…$$` (in JSON
   Backslashes verdoppeln).
8. **Länge:** so kurz wie möglich, so lang wie nötig. Richtwert pro Block 800–2.500 Wörter,
   Überblick 800–1.500 Wörter.
9. **Folien einbinden (seit 13.12.2026), sparsam:** Eine Folie gehört in die Zusammenfassung,
   wenn sie etwas zeigt, das Text schlecht wiedergibt – Entscheidungsbaum, Prozessgrafik,
   Framework, Diagramm mit Achsen/Verteilungen, Pfadmodell. Nicht für Textfolien, Tabellen,
   die sich als Markdown-Tabelle schreiben lassen, oder Fotos. Richtwert: höchstens 1–2 pro
   Thema, 3–8 pro Block. Eigene Zeile direkt nach dem Absatz, den sie illustriert:
   `![Folie 6: Entscheidungsbaum für die Testwahl](05 Woche/VL05.pdf#6)` – Pfad wie in
   `sources`, Nummer wie im Extrakt (`## Folie N`). Die Beschriftung sagt, was man auf der
   Folie ablesen soll. Vorher das Folienbild ansehen (`_extrakt/…/_bilder/`). Danach
   `pipeline/quellen.py <datei.summary.json>` (rendert und trägt `images` ein) und
   `pnpm cards:upload-images <datei.summary.json> --linked`, erst dann importieren.

## Ausgabe

Eine Datei `kurse/<kurs>/_zusammenfassung/zusammenfassung.summary.json`, ein JSON-Array:

```json
[
  {
    "course": "<exakt der Kursname = Ordnername>",
    "scope": "00-kurs",
    "title": "Überblick",
    "position": 0,
    "markdown": "## Klausur auf einen Blick\n\n…",
    "sources": ["02 Introduction/PE_Introduction_Slides_v2.pdf", "…"]
  }
]
```

`sources` = alle für den Abschnitt ausgewerteten Dateien (Pfad wie im Manifest).
Zum Schluss: `pnpm summaries:validate "<datei>"` muss fehlerfrei durchlaufen; Warnungen prüfen.
Ein Python-Skript zum Zusammenbauen ist sinnvoll: Markdown in `_zusammenfassung/<scope>.md`
schreiben, dann zu JSON zusammenfügen – so bleiben die Texte lesbar und Backslashes korrekt.
