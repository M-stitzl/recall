import { describe, expect, it } from "vitest";
import { parseSummaries, summaryCitationRefs, summaryHeadings } from "@recall/schema";
import { renderMarkdown } from "@/lib/render";

const body = "## Überblick\n\nDer Kurs behandelt **LBOs**. ".padEnd(260, "x");

function summary(overrides: Record<string, unknown> = {}) {
  return {
    course: "Private Equity",
    scope: "00-kurs",
    title: "Gesamtüberblick",
    markdown: body,
    sources: ["02 Introduction/PE_Introduction_Slides_v2.pdf"],
    ...overrides,
  };
}

describe("parseSummaries", () => {
  it("akzeptiert ein Array und ein einzelnes Objekt", () => {
    expect(parseSummaries([summary()]).ok).toBe(true);
    const single = parseSummaries(summary());
    expect(single.ok && single.summaries[0].position).toBe(0);
  });

  it("verlangt einen gültigen scope", () => {
    const result = parseSummaries([summary({ scope: "Woche 1" })]);
    expect(result.ok).toBe(false);
  });

  it("verlangt Quellen und Mindestlänge", () => {
    expect(parseSummaries([summary({ sources: [] })]).ok).toBe(false);
    expect(parseSummaries([summary({ markdown: "kurz" })]).ok).toBe(false);
  });

  it("lehnt HTML im Markdown ab", () => {
    const result = parseSummaries([summary({ markdown: `${body}<script>alert(1)</script>` })]);
    expect(result.ok).toBe(false);
    expect(parseSummaries([summary({ markdown: `${body}<img src=x onerror=alert(1)>` })]).ok).toBe(false);
  });

  it("hält Vergleiche in Formeln nicht für HTML", () => {
    const markdown = `${body}\n\n$r_{M} < r_{U}$ und\n\n- gute Schuldner > 5x, schwache < 1,5x`;
    expect(parseSummaries([summary({ markdown })]).ok).toBe(true);
  });

  it("erkennt doppelte Abschnitte im selben Kurs", () => {
    const result = parseSummaries([summary(), summary({ title: "Nochmal" })]);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues[0].message).toContain("doppelt");
  });
});

describe("Inhaltsverzeichnis und Anker", () => {
  const markdown = "# Titel\n\n## Wert & Rendite\n\n### MoM\n\n## Wert & Rendite\n\n#### klein";

  it("liefert ## und ### mit eindeutigen Ankern", () => {
    expect(summaryHeadings(markdown)).toEqual([
      { level: 2, text: "Wert & Rendite", slug: "wert-rendite" },
      { level: 3, text: "MoM", slug: "mom" },
      { level: 2, text: "Wert & Rendite", slug: "wert-rendite-2" },
    ]);
  });

  it("setzt dieselben Anker im gerenderten HTML", () => {
    const html = renderMarkdown(markdown, { anchors: true });
    for (const { slug } of summaryHeadings(markdown)) expect(html).toContain(`id="${slug}"`);
    expect(html).not.toContain('id="titel"');
    expect(renderMarkdown(markdown)).not.toContain("id=");
  });

  it("schreibt Umlaute im Anker aus", () => {
    expect(summaryHeadings("## Größe der Übernahme")[0].slug).toBe("grosse-der-ubernahme");
  });
});

describe("renderMarkdown: Hinweiskästen und Trennlinien", () => {
  it("rendert > als blockquote und escaped den Inhalt", () => {
    const html = renderMarkdown("> **Klausurtipp:** <b>x</b>\n>\n> zweiter Absatz\n\nDanach");
    expect(html).toContain("<blockquote><p><strong>Klausurtipp:</strong> &lt;b&gt;x&lt;/b&gt;</p><p>zweiter Absatz</p></blockquote>");
    expect(html).toContain("<p>Danach</p>");
  });

  it("rendert --- als Trennlinie", () => {
    expect(renderMarkdown("a\n\n---\n\nb")).toBe("<p>a</p>\n<hr>\n<p>b</p>");
  });
});

describe("Folien in Zusammenfassungen", () => {
  const ref = "05 Inferential data analysis II/VL05.pdf#6";
  const path = `${"0".repeat(8)}-0000-0000-0000-${"0".repeat(12)}/${"a".repeat(64)}.png`;
  const withImage = `${body}\n\n![Folie 6: Entscheidungsbaum](${ref})\n`;

  it("verlangt zu jedem Folienverweis einen Eintrag in images", () => {
    expect(parseSummaries([summary({ markdown: withImage })]).ok).toBe(false);
    const ok = parseSummaries([summary({ markdown: withImage, images: [{ ref, label: "Folie 6", path }] })]);
    expect(ok.ok).toBe(true);
    expect(ok.ok && ok.summaries[0].images[0].path).toBe(path);
  });

  it("lehnt doppelte Einträge in images ab", () => {
    const images = [{ ref, path }, { ref, path }];
    expect(parseSummaries([summary({ markdown: withImage, images })]).ok).toBe(false);
  });

  it("lehnt fremde Speicherpfade ab", () => {
    const result = parseSummaries([summary({ markdown: withImage, images: [{ ref, path: "../geheim.png" }] })]);
    expect(result.ok).toBe(false);
  });

  it("rendert bekannte Folien als Bild ohne Link und escaped die Beschriftung", () => {
    const html = renderMarkdown(`![Baum <b>x</b>](${ref})`, {
      images: new Map([[ref, { path, label: "Folie 6: <Baum>" }]]),
    });
    expect(html).toContain(`<img data-slide-path="${path}"`);
    expect(html).not.toContain("src=");
    expect(html).toContain("Baum &lt;b&gt;x&lt;/b&gt;"); // Beschriftung aus der Markdown-Zeile
    expect(html).not.toContain("<b>");
    expect(html).not.toContain("Folie 6: &lt;Baum&gt;");
  });

  it("zeigt unbekannte Verweise und ungültige Pfade nur als Beschriftung", () => {
    expect(renderMarkdown(`![Folie 6](${ref})`)).toBe('<p class="summary-slide-missing">Folie 6</p>');
    const html = renderMarkdown(`![Folie 6](${ref})`, {
      images: new Map([[ref, { path: "javascript:alert(1)", label: "" }]]),
    });
    expect(html).not.toContain("<img");
  });
});

describe("Quellenangaben als Buttons", () => {
  const path = `${"0".repeat(8)}-0000-0000-0000-${"0".repeat(12)}/${"b".repeat(64)}.png`;
  const item = { kind: "image" as const, label: "Folie 21", path };
  const citation = {
    ref: "Tut3 F21; Berg/Gottschalg 2005",
    parts: [
      { label: "Tut3 · Folie 21", items: [item] },
      { label: "Berg/Gottschalg <2005>", items: [] },
    ],
  };
  const citations = new Map([[citation.ref, citation]]);

  it("ersetzt die Angabe in Absatz, Liste, Tabelle und Kasten", () => {
    const ref = `*(${citation.ref})*`;
    const html = renderMarkdown(`Text ${ref}\n\n- Punkt ${ref}\n\n| a | b |\n| --- | --- |\n| x | ${ref} |\n\n> Hinweis ${ref}`, { citations });
    expect(html.match(/<button type="button" class="cite"/g)).toHaveLength(4);
    expect(html).toContain(`data-cite="${citation.ref}" data-part="0" aria-haspopup="dialog">Tut3 · Folie 21</button>`);
    expect(html).not.toContain("*(");
  });

  it("lässt Teile ohne Folie als Text stehen und escaped", () => {
    const html = renderMarkdown(`*(${citation.ref})*`, { citations });
    expect(html).toContain('<span class="cite-text">Berg/Gottschalg &lt;2005&gt;</span>');
    const unknown = renderMarkdown('Text *(VL9 "F1" & <b>)*', { citations });
    expect(unknown).toContain('<span class="cite-text">(VL9 &quot;F1&quot; &amp; &lt;b&gt;)</span>');
    expect(unknown).not.toContain("<button");
  });

  it("verändert Texte ohne Quellenliste nicht", () => {
    expect(renderMarkdown("Text *(VL1 F2)*")).toBe("<p>Text *(VL1 F2)*</p>");
  });

  it("findet jede Angabe einmal und prüft das Import-Format", () => {
    expect(summaryCitationRefs("a *(X F1)* b *(X F1)* c *(Y F2)*, f(x) * (z) * 2")).toEqual(["X F1", "Y F2"]);
    expect(parseSummaries([summary({ citations: [citation] })]).ok).toBe(true);
    expect(parseSummaries([summary({ citations: [{ ref: "X", parts: [] }] })]).ok).toBe(false);
    expect(parseSummaries([summary({ citations: [{ ref: "X", parts: [{ label: "X", items: [{ kind: "image", label: "F" }] }] }] })]).ok).toBe(false);
  });
});
