"""Erzeugt die Quellenansicht („Quelle anzeigen“) für Karten.

    pipeline/.venv/Scripts/python pipeline/quellen.py "kurse/<Kurs>/_karten/<Datei>.notes.json" [weitere …]

Für jede Note wird `source_ref` gelesen und `source_view` in die notes-Datei geschrieben:
  - „Folie 14“, „Folie 18–20“, „Folie 2, 16“ → die ganze(n) Folie(n) als Bild (höchstens 4).
    Die Nummer ist die **gedruckte** Foliennummer; bei animierten Decks wird der letzte
    Animationsschritt dieser Folie genommen.
  - „…; Übung 1 F14“           → zusätzlich Folie 14 der Lösung zu Übung 1 (falls im Kurs vorhanden).
  - „Step 2“, „Wrap-up“        → der Abschnitt des Lernpfad-Buchs (Markdown) als Text.
  - „…; PINOVA Folie 27, 29“   → zusätzlich diese Folien des PINOVA-Gastvortrags.
  - Excel-Quelle               → der Abschnitt des Blatts aus dem Extrakt als Text.
Bilder und Texte landen in kurse/<Kurs>/_quellen/. Danach hochladen mit
`pnpm cards:upload-images <notes.json> --linked` (lädt Bildkarten und Quellen hoch).

Zusammenfassungen (`*.summary.json`, liegen in kurse/<Kurs>/_zusammenfassung/):
    pipeline/.venv/Scripts/python pipeline/quellen.py "kurse/<Kurs>/_zusammenfassung/zusammenfassung.summary.json"
Jede Markdown-Zeile `![Beschriftung](<Quelle>#<Folie>)` wird als ganze Folie gerendert und in
`images` eingetragen ({ref, label, file}); hochladen ebenfalls mit `pnpm cards:upload-images`.
Jede Quellenangabe `*(Tut3 F21; IceLake F12)*` wird über `_zusammenfassung/quellen.json` aufgelöst und
in `citations` eingetragen (in der App ein Button, der die Folien einblendet). Aufbau der Datei:
    {"Tut3": {"file": "04 …/Tut3_Solution.pdf"},                 F-Nummer = gedruckte Foliennummer
     "IceLake": {"file": "01 …/IceLake.pdf", "pages": true},     F-Nummer = PDF-Seite
     "Übung 1 Aufg. 2": {"file": "05 …/Ex1.pdf", "slides": "12–22"},   ganze Angabe
     "Lernpfad Step 1": {"file": "05 …/Lernpfad.md", "section": "Step 1"},
     "Berg/Gottschalg 2005": null}                               bleibt Text (z. B. Paper)
"""

from __future__ import annotations

import hashlib
import json
import re
import sys
from functools import lru_cache
from pathlib import Path

DPI = 110
MAX_PAGES = 4


def manifest(course_dir: Path) -> dict[str, dict]:
    data = json.loads((course_dir / "manifest.json").read_text(encoding="utf-8"))
    return {entry["file_path"]: entry for entry in data["sources"]}


@lru_cache(maxsize=None)
def printed_numbers(pdf: Path) -> dict[int, int]:
    """Gedruckte Foliennummer → PDF-Seite (letzte Seite mit dieser Nummer = fertige Animation)."""
    import pymupdf

    mapping: dict[int, int] = {}
    with pymupdf.open(pdf) as document:
        detected = 0
        for index, page in enumerate(document, start=1):
            width, height = page.rect.width, page.rect.height
            numbers = [
                int(word[4])
                for word in page.get_text("words")
                if word[4].isdigit() and word[1] > height * 0.8 and word[0] > width * 0.85
            ]
            if numbers:
                detected += 1
                mapping[numbers[-1]] = index
        # Ohne verlässliche Erkennung: gedruckte Nummer = PDF-Seite
        if detected < document.page_count * 0.5:
            return {i: i for i in range(1, document.page_count + 1)}
        # Einzelne Lücken (Nummer steht auf der Folie woanders): zwischen den Nachbarn suchen.
        for number in range(min(mapping), max(mapping)):
            before, after = mapping.get(number - 1), mapping.get(number + 1)
            if number in mapping or not before:
                continue
            end = after or min((p for n, p in mapping.items() if n > number), default=before + 1)
            hits = [i for i in range(before + 1, end)
                    if str(number) in {word[4] for word in document[i - 1].get_text("words")}]
            if hits:
                mapping[number] = hits[-1]
    return mapping


def slide_numbers(ref: str) -> list[int]:
    """„Folie 14“, „Folie 18–20“, „Folie 2, 16“ → Foliennummern (höchstens MAX_PAGES)."""
    part = r"\d+(?:\s*[–-]\s*\d+)?"
    match = re.match(rf"\s*Folie\s+({part}(?:\s*,\s*{part})*)", ref)
    if not match:
        return []
    numbers: list[int] = []
    for start, end in re.findall(r"(\d+)(?:\s*[–-]\s*(\d+))?", match.group(1)):
        numbers.extend(range(int(start), int(end or start) + 1))
    return numbers[:MAX_PAGES]


def render(pdf: Path, page_number: int, out_dir: Path) -> Path:
    import pymupdf

    target = out_dir / f"{pdf.stem}-p{page_number:03d}.png"
    if not target.exists():
        with pymupdf.open(pdf) as document:
            document[page_number - 1].get_pixmap(dpi=DPI).save(target)
    return target


def section(markdown: str, heading_pattern: str) -> str | None:
    lines = markdown.splitlines()
    start = next((i for i, line in enumerate(lines) if re.match(heading_pattern, line)), None)
    if start is None:
        return None
    level = len(lines[start]) - len(lines[start].lstrip("#"))
    end = next(
        (i for i in range(start + 1, len(lines))
         if lines[i].startswith("#") and len(lines[i]) - len(lines[i].lstrip("#")) <= level),
        len(lines),
    )
    return "\n".join(lines[start:end]).strip() + "\n"


def write_text(out_dir: Path, name: str, title: str, body: str) -> Path:
    target = out_dir / f"{name}.md"
    target.write_text(f"# {title}\n\n{body}", encoding="utf-8", newline="\n")
    return target


def views_for(note: dict, course_dir: Path, notes_dir: Path, sources: dict[str, dict]) -> list[dict]:
    out_dir = course_dir / "_quellen"
    out_dir.mkdir(exist_ok=True)
    source = note["source"]
    ref = note.get("source_ref", "")
    path = course_dir / source
    items: list[dict] = []
    rel = lambda p: Path("..", p.relative_to(course_dir)).as_posix()  # noqa: E731

    main_ref = ref.split(";")[0]
    if path.suffix.lower() == ".pdf":
        mapping = printed_numbers(path)
        for number in slide_numbers(main_ref):
            page = mapping.get(number)
            if page:
                items.append({"kind": "image", "label": f"Folie {number}", "file": rel(render(path, page, out_dir))})
    elif path.suffix.lower() == ".md":
        text = path.read_text(encoding="utf-8")
        step = re.match(r"\s*(Step \d+|Wrap-up|Start here)", main_ref)
        if step:
            body = section(text, rf"^#{{2,4}} {re.escape(step.group(1))}")
            if body:
                name = f"{path.stem}-{step.group(1).lower().replace(' ', '-')}"
                items.append({"kind": "text", "label": f"Lernpfad: {step.group(1)}",
                              "file": rel(write_text(out_dir, name, path.stem, body))})
    elif path.suffix.lower() == ".xlsx":
        extract = course_dir / "_extrakt" / f"{source}.md"
        if extract.exists():
            sheet = main_ref.split("(")[0].strip()
            body = section(extract.read_text(encoding="utf-8"), rf"^## Blatt {re.escape(sheet)}\s*$")
            if body:
                name = f"{path.stem}-{re.sub(r'[^a-z0-9]+', '-', sheet.lower()).strip('-')}"
                items.append({"kind": "text", "label": f"Excel-Blatt: {sheet}",
                              "file": rel(write_text(out_dir, name, path.name, body))})

    # Zusatzverweise auf Übungslösungen: „Übung 1 F14“
    for exercise, slide in re.findall(r"Übung (\d+) F(\d+)", ref):
        candidates = [p for p in sources if re.search(rf"Exercise{exercise}_.*solution", p, re.I)]
        if candidates:
            pdf = course_dir / candidates[0]
            page = printed_numbers(pdf).get(int(slide))
            if page:
                items.append({"kind": "image", "label": f"Übung {exercise}, Folie {slide}",
                              "file": rel(render(pdf, page, out_dir))})

    # Zusatzverweise auf den Gastvortrag: „PINOVA Folie 27, 29“
    for part in ref.split(";")[1:]:
        match = re.match(r"\s*PINOVA\s+(Folie\s.+)", part)
        candidates = [p for p in sources if "PINOVA" in p and p.lower().endswith(".pdf")]
        if not match or not candidates:
            continue
        pdf = course_dir / candidates[0]
        for number in slide_numbers(match.group(1)):
            page = printed_numbers(pdf).get(number)
            if page:
                items.append({"kind": "image", "label": f"PINOVA, Folie {number}",
                              "file": rel(render(pdf, page, out_dir))})
    return items


CITATION = re.compile(r"\*\(([^()*\n]+)\)\*")


def expand(numbers: str) -> list[int]:
    """„7–8“, „9–F11“, „13, F20“ → Foliennummern."""
    found: list[int] = []
    for start, end in re.findall(r"(\d+)(?:\s*[–-]\s*F?(\d+))?", numbers):
        found.extend(range(int(start), int(end or start) + 1))
    return found


def compress(numbers: list[int]) -> str:
    groups: list[list[int]] = []
    for number in numbers:
        if groups and number == groups[-1][-1] + 1:
            groups[-1].append(number)
        else:
            groups.append([number])
    return ", ".join(str(g[0]) if len(g) == 1 else f"{g[0]}–{g[-1]}" for g in groups)


def citation_part(part: str, config: dict, course_dir: Path, out_dir: Path) -> dict:
    rel = lambda p: Path("..", p.relative_to(course_dir)).as_posix()  # noqa: E731
    match = re.fullmatch(r"(.+?) F(\d.*)", part)
    name = part if part in config or not match else match.group(1)
    if name not in config:
        raise SystemExit(f"Kürzel fehlt in quellen.json: {name!r} (aus {part!r})")
    entry = config[name]
    if entry is None:
        return {"label": part, "items": []}
    source = course_dir / entry["file"]
    if "section" in entry:
        body = section(source.read_text(encoding="utf-8"), rf"^#{{2,4}} {re.escape(entry['section'])}\b")
        if not body:
            raise SystemExit(f"Abschnitt {entry['section']!r} nicht in {source.name}")
        file = write_text(out_dir, f"{source.stem}-{entry['section'].lower().replace(' ', '-')}", source.stem, body)
        return {"label": name, "items": [{"kind": "text", "label": entry["section"], "file": rel(file)}]}
    mapping = printed_numbers(source)
    printed = {page: number for number, page in mapping.items()}
    wanted = expand(entry["slides"] if "slides" in entry else match.group(2))
    # Beschriftet wird immer mit der Nummer, die auf der Folie steht.
    pages = wanted if entry.get("pages") else [mapping[n] for n in wanted if n in mapping]
    if not pages:
        raise SystemExit(f"Keine Folie gefunden: {part!r}")
    if not entry.get("pages") and len(pages) < len(wanted):
        print(f"    Hinweis: {part}: ohne Folie {compress([n for n in wanted if n not in mapping])}")
    numbers = [printed.get(page, page) for page in pages]
    word = "Folie" if len(pages) == 1 else "Folien"
    return {
        "label": f"{name} · {word} {compress(numbers)}",
        "items": [{"kind": "image", "label": f"Folie {number}", "file": rel(render(source, page, out_dir))}
                  for page, number in zip(pages, numbers)],
    }


def summary_citations(path: Path) -> None:
    """Löst die Quellenangaben im Text auf und trägt ihre Folien in `citations` ein."""
    config_path = path.parent / "quellen.json"
    if not config_path.exists():
        print("  keine quellen.json: Quellenangaben bleiben Text")
        return
    course_dir = path.resolve().parent.parent
    config = json.loads(config_path.read_text(encoding="utf-8"))
    summaries = json.loads(path.read_text(encoding="utf-8"))
    for summary in summaries:
        citations = []
        for ref in dict.fromkeys(m.strip() for m in CITATION.findall(summary["markdown"])):
            # Neuer Teil nach „;“ oder nach „, “ vor einem weiteren Kürzel („VL01 F18, VL05 F6“)
            parts = re.split(r";\s*|,\s+(?=[^\W\d]\w+ F\d)", ref)
            citations.append({"ref": ref, "parts": [
                citation_part(part.strip(), config, course_dir, course_dir / "_quellen") for part in parts]})
        for item in (i for c in citations for p in c["parts"] for i in p["items"]):
            # Schon hochgeladene Folien behalten ihren Pfad (Pfad = Inhalts-Hash).
            digest = hashlib.sha256((path.parent / item["file"]).resolve().read_bytes()).hexdigest()
            for old in UPLOADED.get(digest, []):
                item["path"] = old
        summary["citations"] = citations
        slides = {i["file"] for c in citations for p in c["parts"] for i in p["items"]}
        print(f"  {summary['scope']}: {len(citations)} Quellenangaben, {len(slides)} Folien/Texte")
    path.write_text(json.dumps(summaries, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")


# Hash → Speicherpfade aus dem vorigen Stand der Datei
UPLOADED: dict[str, list[str]] = {}


def remember_uploads(path: Path) -> None:
    for remote in re.findall(r'"path": "([0-9a-f-]{36}/[0-9a-f]{64}\.\w+)"', path.read_text(encoding="utf-8")):
        UPLOADED[remote.split("/")[1].split(".")[0]] = [remote]


IMAGE_LINE = re.compile(r"^!\[([^\]\n]{1,200})\]\(([^()\n]+)#(\d{1,4})\)$")


def summary_images(path: Path) -> None:
    """Rendert die in Zusammenfassungen eingebundenen Folien und trägt sie in `images` ein."""
    course_dir = path.resolve().parent.parent
    out_dir = course_dir / "_quellen"
    out_dir.mkdir(exist_ok=True)
    summaries = json.loads(path.read_text(encoding="utf-8"))
    rel = lambda p: Path("..", p.relative_to(course_dir)).as_posix()  # noqa: E731
    total = 0
    for summary in summaries:
        old = {item.get("ref"): item for item in summary.get("images") or []}
        images: list[dict] = []
        for line in summary["markdown"].replace("\r\n", "\n").split("\n"):
            match = IMAGE_LINE.match(line.strip())
            if not match:
                continue
            # ref genau wie im Markdown (wie summaryImageRefs in packages/schema), Seite als Zahl
            label, source, number = match.group(1).strip(), match.group(2).strip(), int(match.group(3))
            ref = f"{match.group(2)}#{match.group(3)}".strip()
            if any(item["ref"] == ref for item in images):
                continue
            pdf = course_dir / source
            if pdf.suffix.lower() != ".pdf" or not pdf.exists():
                raise SystemExit(f"{summary['scope']}: Quelle nicht gefunden oder kein PDF: {source}")
            page = printed_numbers(pdf).get(number)
            if not page:
                raise SystemExit(f"{summary['scope']}: Folie {number} nicht in {source}")
            item = {"ref": ref, "label": label, "file": rel(render(pdf, page, out_dir))}
            # Hochgeladenen Pfad nur behalten, wenn der Inhalt gleich ist (Pfad = Inhalts-Hash).
            previous = old.get(ref)
            digest = hashlib.sha256((path.parent / item["file"]).resolve().read_bytes()).hexdigest()
            if previous and previous.get("path") and digest in previous["path"]:
                item["path"] = previous["path"]
            images.append(item)
        if images:
            summary["images"] = images
        else:
            summary.pop("images", None)
        total += len(images)
        print(f"  {summary['scope']}: {len(images)} Folien")
    path.write_text(json.dumps(summaries, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    print(f"{path.name}: {total} Folien eingebunden")


def main() -> None:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    if len(sys.argv) < 2:
        raise SystemExit(__doc__)

    for arg in sys.argv[1:]:
        if arg.endswith(".summary.json"):
            remember_uploads(Path(arg))
            summary_images(Path(arg))
            summary_citations(Path(arg))
            continue
        notes_path = Path(arg).resolve()
        notes_dir = notes_path.parent
        course_dir = notes_dir.parent
        sources = manifest(course_dir)
        notes = json.loads(notes_path.read_text(encoding="utf-8"))
        without = []
        for note in notes:
            items = views_for(note, course_dir, notes_dir, sources)
            if items:
                # Bereits hochgeladene Dateien behalten ihren Speicherpfad.
                old = {item.get("file"): item.get("path") for item in (note.get("source_view") or {}).get("items", [])}
                for item in items:
                    if old.get(item["file"]):
                        item["path"] = old[item["file"]]
                note["source_view"] = {"items": items}
            else:
                note.pop("source_view", None)
                without.append(note.get("source_ref", ""))
        notes_path.write_text(json.dumps(notes, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
        print(f"{notes_path.name}: {len(notes) - len(without)} von {len(notes)} Karten mit Quellenansicht")
        for ref in without:
            print(f"  ohne Ansicht: {ref!r}")


if __name__ == "__main__":
    main()
