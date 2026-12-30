import katex from "katex";
import { SLIDE_PATH_PATTERN, SUMMARY_IMAGE_LINE, replaceClozes, replaceSummaryCitations, uniqueSlug } from "@recall/schema";

/**
 * Wandelt Kartentext in sicheres HTML um.
 *  - Formeln: $…$ (inline) und $$…$$ (abgesetzt) werden mit KaTeX gerendert.
 *  - Cloze: {{c1::Antwort::Hinweis}} wird je nach Karte verdeckt oder aufgedeckt.
 *  - Leichtes Markup: **fett**, `code`, Zeilenumbrüche.
 * Aller übrige Text wird HTML-escaped; es wird nie fremdes HTML durchgereicht.
 */

export type RenderOptions = {
  /** Nummer der abgefragten Lücke (Karten-Ordinal). Ohne Angabe sind alle Lücken sichtbar. */
  clozeOrdinal?: number;
  /** true = Antwortseite: die abgefragte Lücke ist aufgedeckt und hervorgehoben. */
  revealed?: boolean;
  /** true = alle Lücken aufgedeckt und hervorgehoben (Freigabe, Vorschau im Editor). */
  highlightAll?: boolean;
};

const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => ESCAPES[char]);
}

function renderMath(source: string, displayMode: boolean): string {
  try {
    return katex.renderToString(source, { displayMode, throwOnError: false, output: "html" });
  } catch {
    return `<code>${escapeHtml(source)}</code>`;
  }
}

function renderInline(text: string): string {
  return escapeHtml(text)
    .replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>")
    .replace(/`([^`\n]+)`/g, "<code>$1</code>")
    .replace(/\r?\n/g, "<br>");
}

const MATH_PATTERN = /\$\$([\s\S]+?)\$\$|\$([^\s$](?:[^$\n]*?[^\s$])?)\$(?!\d)/g;

/** Text ohne Cloze-Syntax: Formeln rendern, Rest escapen. */
function renderRich(text: string): string {
  let html = "";
  let last = 0;
  for (const match of text.matchAll(MATH_PATTERN)) {
    html += renderInline(text.slice(last, match.index));
    html += match[1] !== undefined ? renderMath(match[1], true) : renderMath(match[2], false);
    last = match.index + match[0].length;
  }
  return html + renderInline(text.slice(last));
}

type Protected = { text: string; restore: (html: string) => string };

/** Schützt Lücken per Platzhalter, damit Formeln innerhalb und außerhalb getrennt rendern. */
function protectClozes(text: string, options: RenderOptions): Protected {
  const slots: string[] = [];
  const replaced = replaceClozes(text, ({ ordinal, answer, hint }) => {
    const asked = options.clozeOrdinal !== undefined && ordinal === options.clozeOrdinal;
    let html: string;
    if (options.highlightAll) {
      html = `<span class="cloze cloze-revealed">${renderRich(answer)}</span>`;
    } else if (asked && !options.revealed) {
      const label = hint ? escapeHtml(hint) : "…";
      html = `<span class="cloze cloze-hidden">[${label}]</span>`;
    } else if (asked) {
      html = `<span class="cloze cloze-revealed">${renderRich(answer)}</span>`;
    } else {
      html = renderRich(answer);
    }
    slots.push(html);
    return `\u0000${slots.length - 1}\u0000`;
  });
  return {
    text: replaced,
    restore: (html) => html.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => slots[Number(i)]),
  };
}

/** Hinweistext für \text{…}: ohne Zeichen, die LaTeX stören. */
function latexText(text: string): string {
  return text.replace(/[\\{}$&#%^_~]/g, "");
}

/**
 * Lücken innerhalb einer Formel ($\alpha = {{c1::\frac{…}{…}}}$) direkt in LaTeX übersetzen –
 * ein HTML-Platzhalter würde die Formel zerreißen.
 */
function clozesInMath(text: string, options: RenderOptions): string {
  return text.replace(MATH_PATTERN, (all: string, display?: string, inline?: string) => {
    const source = display ?? inline ?? "";
    if (!source.includes("{{c")) return all;
    const replaced = replaceClozes(source, ({ ordinal, answer, hint }) => {
      const asked = options.clozeOrdinal !== undefined && ordinal === options.clozeOrdinal;
      if (asked && !options.revealed && !options.highlightAll) {
        return `\\boxed{\\text{${hint ? latexText(hint) : "…"}}}`;
      }
      return asked || options.highlightAll ? `\\boxed{${answer}}` : `{${answer}}`;
    });
    return display !== undefined ? `$$${replaced}$$` : `$${replaced}$`;
  });
}

export function renderText(text: string, options: RenderOptions = {}): string {
  const guarded = protectClozes(clozesInMath(text, options), options);
  return guarded.restore(renderRich(guarded.text));
}

export type MarkdownOptions = {
  /** Überschriften bekommen eine id (Anker fürs Inhaltsverzeichnis, wie `summaryHeadings`). */
  anchors?: boolean;
  /**
   * Eingebundene Folien (`![Beschriftung](ref)` auf eigener Zeile) → Speicherpfad im Bucket „slides“.
   * Das Bild bekommt nur `data-slide-path`; den kurzlebigen Link setzt die Seite nach dem Rendern.
   * Unbekannte Verweise erscheinen nur als Beschriftung.
   */
  images?: ReadonlyMap<string, { path: string; label: string }>;
  /**
   * Quellenangaben `*(Tut3 F21; IceLake F12)*` als Buttons: ein Teil mit Folien bekommt
   * `data-cite` (Angabe) und `data-part` (Nummer des Teils), die Seite öffnet dazu die Folien.
   * Teile ohne Folien und unbekannte Angaben erscheinen als Text.
   */
  citations?: ReadonlyMap<string, { parts: { label: string; items: unknown[] }[] }>;
};

function renderCitation(ref: string, parts: { label: string; items: unknown[] }[] | undefined): string {
  if (!parts) return `<span class="cite-text">(${escapeHtml(ref)})</span>`;
  const html = parts.map((part, index) =>
    part.items.length > 0
      ? `<button type="button" class="cite" data-cite="${escapeHtml(ref)}" data-part="${index}" aria-haspopup="dialog">${escapeHtml(part.label)}</button>`
      : `<span class="cite-text">${escapeHtml(part.label)}</span>`,
  );
  return `<span class="cites">${html.join(" ")}</span>`;
}

/**
 * Schlankes, sicheres Markdown für zitierte Textabschnitte (Lernpfad-Kapitel, Excel-Blätter) und
 * Zusammenfassungen: Überschriften, Absätze, Listen, Tabellen, Hinweiskästen (`> …`) und
 * Trennlinien (`---`). Aller Text wird escaped; Formeln wie in Karten.
 */
export function renderMarkdown(markdown: string, options: MarkdownOptions = {}): string {
  // Quellenangaben erst herausnehmen, sonst würden ihre Buttons mit escaped.
  const { citations } = options;
  const renderPlain = (text: string): string => {
    if (!citations) return renderRich(text);
    const slots: string[] = [];
    const guarded = replaceSummaryCitations(text, (ref) => {
      slots.push(renderCitation(ref, citations.get(ref)?.parts));
      return `\u0001${slots.length - 1}\u0001`;
    });
    return renderRich(guarded).replace(/\u0001(\d+)\u0001/g, (_all, i: string) => slots[Number(i)]);
  };
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const html: string[] = [];
  const slugs = new Map<string, number>();
  let quote: string[] = [];
  let paragraph: string[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  let table: string[][] = [];

  const flushParagraph = () => {
    if (paragraph.length) html.push(`<p>${renderPlain(paragraph.join(" "))}</p>`);
    paragraph = [];
  };
  const flushList = () => {
    if (list) {
      const tag = list.ordered ? "ol" : "ul";
      html.push(`<${tag}>${list.items.map((item) => `<li>${renderPlain(item)}</li>`).join("")}</${tag}>`);
    }
    list = null;
  };
  const flushTable = () => {
    if (table.length) {
      const [head, ...body] = table;
      const cells = (row: string[], tag: string) => row.map((cell) => `<${tag}>${renderPlain(cell)}</${tag}>`).join("");
      html.push(
        `<div class="md-table"><table><thead><tr>${cells(head, "th")}</tr></thead><tbody>${body
          .map((row) => `<tr>${cells(row, "td")}</tr>`)
          .join("")}</tbody></table></div>`,
      );
    }
    table = [];
  };
  const flushQuote = () => {
    if (quote.length) {
      const inner = quote
        .join("\n")
        .split(/\n\s*\n/)
        .map((block) => `<p>${renderPlain(block.trim())}</p>`)
        .join("");
      html.push(`<blockquote>${inner}</blockquote>`);
    }
    quote = [];
  };
  const flushAll = () => {
    flushParagraph();
    flushList();
    flushTable();
    flushQuote();
  };

  for (const raw of lines) {
    const line = raw.trim();
    const image = SUMMARY_IMAGE_LINE.exec(line);
    if (image) {
      flushAll();
      const known = options.images?.get(image[2].trim());
      // Beschriftung aus der Markdown-Zeile (aktueller als das gespeicherte label)
      const caption = renderPlain(image[1].trim());
      if (known && SLIDE_PATH_PATTERN.test(known.path)) {
        html.push(
          `<figure class="summary-slide"><img data-slide-path="${escapeHtml(known.path)}" alt="${escapeHtml(image[1].trim())}"><figcaption>${caption}</figcaption></figure>`,
        );
      } else {
        html.push(`<p class="summary-slide-missing">${caption}</p>`);
      }
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    const bullet = /^[-*]\s+(.*)$/.exec(line);
    const numbered = /^\d+\.\s+(.*)$/.exec(line);
    const quoted = /^>\s?(.*)$/.exec(line);
    if (quoted) {
      flushParagraph();
      flushList();
      flushTable();
      quote.push(quoted[1]);
      continue;
    }
    flushQuote();
    if (!line) {
      flushAll();
    } else if (/^(-{3,}|\*{3,})$/.test(line)) {
      flushAll();
      html.push("<hr>");
    } else if (heading) {
      flushAll();
      const level = Math.min(4, Math.max(2, heading[1].length));
      const title = heading[2].replace(/\s*#+$/, "");
      const id =
        options.anchors && (heading[1].length === 2 || heading[1].length === 3)
          ? ` id="${escapeHtml(uniqueSlug(title.replace(/\*\*/g, "").replace(/`/g, ""), slugs))}"`
          : "";
      html.push(`<h${level}${id}>${renderPlain(title)}</h${level}>`);
    } else if (line.startsWith("|")) {
      flushParagraph();
      flushList();
      const cells = line.replace(/^\||\|$/g, "").split("|").map((cell) => cell.trim());
      if (!cells.every((cell) => /^:?-{3,}:?$/.test(cell))) table.push(cells);
    } else if (bullet || numbered) {
      flushParagraph();
      flushTable();
      const ordered = Boolean(numbered);
      if (!list || list.ordered !== ordered) {
        flushList();
        list = { ordered, items: [] };
      }
      list.items.push((bullet ?? numbered)![1]);
    } else {
      flushList();
      flushTable();
      paragraph.push(line);
    }
  }
  flushAll();
  return html.join("\n");
}

/** Reiner Text ohne Markup – für Listen und Vorschauen. */
export function plainPreview(text: string, maxLength = 140): string {
  const flat = replaceClozes(text, (cloze) => cloze.answer)
    .replace(/\s+/g, " ")
    .trim();
  return flat.length > maxLength ? `${flat.slice(0, maxLength - 1)}…` : flat;
}
