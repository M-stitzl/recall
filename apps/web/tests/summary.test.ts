import { describe, expect, it } from "vitest";
import { parseSummaries, summaryHeadings } from "@recall/schema";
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
