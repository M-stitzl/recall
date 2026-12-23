import { describe, expect, it } from "vitest";
import { fitWithin } from "@/lib/note-images";

describe("fitWithin", () => {
  it.each([
    [4032, 3024, 2000, 1500], // Handyfoto quer
    [3024, 4032, 1500, 2000], // hochkant
    [800, 600, 800, 600], // kleine Bilder werden nicht vergrößert
    [10000, 1, 2000, 1], // nie 0 Pixel hoch
  ])("%i×%i → %i×%i", (width, height, w, h) => {
    expect(fitWithin(width, height)).toEqual({ width: w, height: h });
  });
});
