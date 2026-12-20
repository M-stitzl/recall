import { describe, expect, it } from "vitest";
import { BUFFER_DAYS, planChapters, planNewCards } from "@/lib/plan";

const now = new Date(2026, 11, 20, 9, 0); // 20.12.2026

describe("planNewCards", () => {
  const base = { remaining: 0, doneToday: 0, cap: 20, enabled: true, now };

  it("ohne Termin oder abgeschaltet gilt das Tageslimit", () => {
    expect(planNewCards({ ...base, examDate: null, remaining: 100 })).toMatchObject({ budget: 20, phase: "ohne-termin" });
    expect(planNewCards({ ...base, examDate: "2027-02-11", remaining: 100, enabled: false }).budget).toBe(20);
    expect(planNewCards({ ...base, examDate: null, doneToday: 15 }).budget).toBe(5);
  });

  it("verteilt die offenen Karten auf die Tage bis zum Puffer", () => {
    // 11.02.2027 ist 53 Tage entfernt → 46 Lerntage; 161 Karten → 4 pro Tag
    const plan = planNewCards({ ...base, examDate: "2027-02-11", remaining: 161 });
    expect(plan).toMatchObject({ phase: "plan", learnDays: 53 - BUFFER_DAYS, perDay: 4, budget: 4, overCap: false });
  });

  it("bleibt über den Tag stabil und rechnet erledigte Karten ab", () => {
    const morning = planNewCards({ ...base, examDate: "2027-02-11", remaining: 161 });
    const later = planNewCards({ ...base, examDate: "2027-02-11", remaining: 158, doneToday: 3 });
    expect(later.perDay).toBe(morning.perDay);
    expect(later.budget).toBe(1);
  });

  it("hält das Tageslimit ein und meldet, wenn es nicht reicht", () => {
    const plan = planNewCards({ ...base, examDate: "2027-01-05", remaining: 400 });
    expect(plan.budget).toBe(20);
    expect(plan.overCap).toBe(true);
  });

  it("keine neuen Karten im Endspurt, nach der Klausur wieder das normale Tageslimit", () => {
    expect(planNewCards({ ...base, examDate: "2026-12-25", remaining: 50 })).toMatchObject({ budget: 0, phase: "endspurt" });
    expect(planNewCards({ ...base, examDate: "2026-12-01", remaining: 50 })).toMatchObject({ budget: 20, phase: "vorbei" });
  });
});

describe("planChapters", () => {
  it("rechnet Kapitel pro Woche bis 18 Tage vor der Klausur", () => {
    // bis 24.01.2027: 35 Tage = 5 Wochen; 5 Kapitel offen → 1 pro Woche
    const plan = planChapters({ examDate: "2027-02-11", total: 5, done: 0, now });
    expect(plan.phase).toBe("kapitel");
    expect(plan.perWeek).toBe(1);
    expect(plan.deadline?.toISOString().slice(0, 10)).toBe(new Date(2027, 0, 24).toISOString().slice(0, 10));
  });

  it("wechselt zu Probeklausuren, wenn alles durch ist oder die Frist vorbei", () => {
    expect(planChapters({ examDate: "2027-02-11", total: 5, done: 5, now }).phase).toBe("probeklausuren");
    expect(planChapters({ examDate: "2027-01-01", total: 5, done: 1, now }).phase).toBe("probeklausuren");
    expect(planChapters({ examDate: "2026-12-24", total: 5, done: 1, now }).phase).toBe("endspurt");
    expect(planChapters({ examDate: null, total: 5, done: 1, now }).phase).toBe("ohne-termin");
  });
});
