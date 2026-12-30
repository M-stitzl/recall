import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { getAdmin, login, makeNotes, resetTestUser } from "./helpers";

const COURSE = "E2E Corporate Finance";

let userId: string;

test.beforeEach(async () => {
  userId = await resetTestUser();
});

async function count(table: string, filters: Record<string, string | number> = {}): Promise<number> {
  let query = getAdmin().from(table).select("id", { count: "exact", head: true }).eq("user_id", userId);
  for (const [column, value] of Object.entries(filters)) query = query.eq(column, value);
  const { count: total, error } = await query;
  if (error) throw error;
  return total ?? 0;
}

async function importNotes(page: Page, notes: unknown[]) {
  await page.goto("/import");
  await page.getByLabel("… oder JSON einfügen").fill(JSON.stringify(notes));
  await expect(page.getByTestId("import-summary")).toContainText(`${notes.length} gültige Notes`);
  await page.getByRole("button", { name: "Importieren" }).click();
}

test("ohne Anmeldung geht es nur zum Login, fremde Adressen kommen nicht hinein", async ({ page }) => {
  await page.goto("/");
  await page.waitForURL("**/login");

  await page.getByRole("button", { name: "Konto anlegen" }).click();
  await page.getByLabel("E-Mail-Adresse").fill("fremd@example.com");
  await page.getByLabel(/Passwort/).fill("ein-langes-testpasswort");
  await page.getByRole("button", { name: "Konto anlegen" }).first().click();
  await expect(page.locator("main [role=alert]")).toContainText("nicht freigeschaltet");
});

test("Import → Freigabe → Lernsession → Statistik", async ({ page }, testInfo) => {
  const useKeyboard = testInfo.project.name === "desktop";
  const notes = makeNotes(COURSE, 20);

  // Fehlgeschlagene API-Aufrufe im Testprotokoll sichtbar machen.
  page.on("response", async (response) => {
    if (response.url().includes("/rest/v1/") && response.status() >= 400) {
      console.log("API-Fehler", response.status(), response.url(), await response.text().catch(() => ""));
    }
  });
  page.on("requestfailed", (request) => console.log("Request fehlgeschlagen", request.url(), request.failure()?.errorText));
  page.on("pageerror", (error) => console.log("Seitenfehler", error.message));

  // Steuerbare Uhr: Lernschritte warten wirklich ihre Minuten ab, der Test spult vor.
  // Ab 9 Uhr, damit auch der 4-Stunden-Schritt unabhängig von der Uhrzeit des Testlaufs am selben Tag liegt.
  const morning = new Date();
  morning.setHours(9, 0, 0, 0);
  await page.clock.install({ time: morning });
  await login(page);

  // --- Import -------------------------------------------------------------
  await importNotes(page, notes);
  await expect(page.getByRole("status")).toContainText("21 Notes importiert");
  expect(await count("notes", { status: "draft" })).toBe(21);
  expect(await count("cards")).toBe(0); // Entwürfe erzeugen keine Karten

  // Derselbe Import noch einmal: alles Duplikate.
  await importNotes(page, notes);
  await expect(page.getByRole("status")).toContainText("0 Notes importiert, 21 Duplikate übersprungen");

  // Ungültiges JSON wird abgelehnt, bevor etwas importiert wird.
  await page.getByLabel("… oder JSON einfügen").fill(JSON.stringify([{ ...(notes[0] as object), source_ref: "" }]));
  await expect(page.locator("main [role=alert]")).toContainText("Quellenverweis");
  await expect(page.getByRole("button", { name: "Importieren" })).toBeDisabled();

  // --- Freigabe-Queue -----------------------------------------------------
  await page.goto("/review");
  const draft = page.getByTestId("draft-note");
  await expect(draft).toContainText("Testfrage 1:");

  // Erste Note verwerfen (mit Grund).
  if (useKeyboard) {
    await page.keyboard.press("r");
    await page.keyboard.press("2");
  } else {
    await page.getByRole("button", { name: /^Verwerfen/ }).click();
    await page.getByRole("button", { name: /Zu trivial/ }).click();
  }
  await expect(draft).toContainText("Testfrage 2:");

  // Die übrigen 19 Basic-Notes annehmen.
  for (let i = 2; i <= 20; i++) {
    await expect(draft).toContainText(`Testfrage ${i}:`);
    if (useKeyboard) await page.keyboard.press("a");
    else await page.getByRole("button", { name: /^Annehmen/ }).click();
  }

  // Die Cloze-Note trägt den Hinweis der Selbstprüfung; bearbeiten und annehmen.
  await expect(draft).toContainText("Hinweise aus der Selbstprüfung");
  await expect(draft).toContainText("Formel unvollständig");
  await expect(draft.locator(".katex").first()).toBeVisible();
  if (useKeyboard) await page.keyboard.press("e");
  else await page.getByRole("button", { name: /^Bearbeiten/ }).click();
  await page.getByLabel("Zusatz (optional)").fill("Vom Test bearbeitet");
  await page.getByRole("button", { name: "Speichern und annehmen" }).click();

  await expect(page.getByText("Alles gesichtet")).toBeVisible();
  await expect(page.getByText("20 angenommen · 1 verworfen")).toBeVisible();

  expect(await count("notes", { status: "approved" })).toBe(20);
  expect(await count("notes", { status: "rejected" })).toBe(1);
  expect(await count("cards")).toBe(20); // 19 Basic + 1 Cloze-Lücke
  const { data: rejected } = await getAdmin()
    .from("notes")
    .select("reject_reason")
    .eq("user_id", userId)
    .eq("status", "rejected")
    .single();
  expect(rejected?.reject_reason).toBe("Zu trivial / nicht prüfungsrelevant");

  // --- Dashboard ----------------------------------------------------------
  await page.goto("/");
  await expect(page.getByTestId("due-total")).toHaveText("20 Karten"); // Tageslimit: 20 neue Karten
  await page.getByRole("link", { name: "Lernen beginnen" }).click();
  await page.waitForURL("**/study");

  // --- Lernsession: 20 Karten durchlernen -------------------------------------
  const card = page.getByTestId("study-card");
  let ratings = 0;
  let sawCloze = false;
  let sawLongWait = false;
  for (let step = 0; step < 140; step++) {
    const done = page.getByText("Stapel geschafft.");
    const show = page.getByRole("button", { name: "Antwort zeigen" });
    const waiting = page.getByTestId("study-waiting");
    await expect(done.or(show).or(waiting)).toBeVisible();
    if (await done.isVisible()) break;
    if (await waiting.isVisible()) {
      // Nur noch Lernkarten mit späterem Termin: keine wird vorgezogen.
      await expect(waiting).toContainText(/Kurze Pause|Fürs Erste fertig/);
      const long = (await waiting.innerText()).includes("Fürs Erste fertig");
      if (long) {
        sawLongWait = true;
        await expect(waiting).toContainText(/um \d\d:\d\d Uhr/);
      }
      await page.clock.fastForward(long ? "04:00:00" : "11:00");
      continue;
    }

    const isCloze = (await card.locator(".cloze-hidden").count()) > 0;
    await expect(page.getByTestId("answer")).toHaveCount(0);
    if (useKeyboard) await page.keyboard.press("Space");
    else await show.click();
    await expect(page.getByTestId("answer")).toBeVisible();

    if (isCloze) {
      sawCloze = true;
      await expect(card.locator(".cloze-revealed")).toBeVisible();
      await expect(card).toContainText("Vom Test bearbeitet");
    }

    // Unter jedem Button steht das nächste Intervall.
    await expect(page.getByTestId("grade-1")).toContainText("Min");
    await expect(page.getByTestId("grade-4")).toContainText(/[0-9]+ Tage?/);

    // Erste Karte: „Nochmal“ (kommt wieder). Danach abwechselnd „Gut“ und „Einfach“.
    const grade = ratings === 0 ? 1 : ratings % 2 === 0 ? 3 : 4;
    if (useKeyboard) await page.keyboard.press(String(grade));
    else await page.getByTestId(`grade-${grade}`).click();
    ratings += 1;
  }
  await expect(page.getByText("Stapel geschafft.")).toBeVisible();
  expect(sawCloze).toBe(true);
  expect(sawLongWait).toBe(true); // 4-Stunden-Schritt mit Uhrzeit
  expect(ratings).toBeGreaterThan(20);

  // Alle Bewertungen sind angekommen: Log und Kartenzustand stimmen überein. Die letzte wird
  // beim Verlassen der Session gesendet und ist in der Übersicht schon berücksichtigt.
  await page.getByRole("link", { name: "Zur Übersicht" }).click();
  await expect(page.getByText("Für heute erledigt")).toBeVisible();
  await expect.poll(() => count("review_logs")).toBe(ratings);
  expect(await count("review_logs", { state: 0 })).toBe(20);
  expect(await count("cards", { state: 2 })).toBe(20);
  expect(await count("cards", { state: 0 })).toBe(0); // alle 20 Karten heute gelernt
  expect(await page.evaluate(() => localStorage.getItem("recall-outbox-v1"))).toBe("[]");

  // --- Statistik ------------------------------------------------------------
  await page.goto("/stats");
  await expect(page.getByText(`${ratings} Bewertungen · 20 aktive Karten`)).toBeVisible();
  await expect(page.getByText("95,2 %")).toBeVisible(); // Freigabequote 20 von 21
});

test("Kurs und eigene Karte anlegen, Einstellungen speichern", async ({ page }) => {
  await login(page);

  await page.goto("/courses");
  await page.getByRole("button", { name: "Neuer Kurs" }).click();
  await page.getByLabel("Name").fill("E2E Asset Management");
  await page.getByLabel("Klausurdatum").fill("2027-02-15");
  await page.getByRole("button", { name: "Kurs anlegen" }).click();
  await page.getByRole("link", { name: /E2E Asset Management/ }).click();

  await page.getByRole("button", { name: "Neue Karte" }).click();
  await page.getByLabel("Typ").selectOption("cloze");
  await page.getByLabel(/Text mit Lücken/).fill("CAPM: $E[r] = r_f + {{c1::\\beta}}$ … {{c1::Beta}} misst {{c2::systematisches Risiko}}");
  await page.getByRole("button", { name: "Karte anlegen" }).click();
  await expect(page.getByRole("button", { name: "Karte anlegen" })).toHaveCount(0);
  await expect(page.getByRole("listitem").filter({ hasText: "CAPM" })).toBeVisible();
  expect(await count("cards")).toBe(2); // eigene Karten sind sofort aktiv

  await page.goto("/settings");
  await page.getByLabel("Neue Karten pro Tag").fill("7");
  await page.getByRole("button", { name: "Speichern" }).click();
  await expect(page.getByRole("status")).toHaveText("Gespeichert.");
  const { data: settings } = await getAdmin()
    .from("settings")
    .select("new_per_day")
    .eq("user_id", userId)
    .single();
  expect(settings?.new_per_day).toBe(7);
});

test("Bewertungen ohne Netz bleiben erhalten und werden nachgesendet", async ({ page, context }) => {
  await getAdmin().rpc("import_notes_for", {
    p_user: userId,
    p_notes: makeNotes("E2E Offline", 3),
    p_status: "approved",
    p_origin: "user",
  });
  await login(page);
  await page.goto("/study");
  await expect(page.getByRole("button", { name: "Antwort zeigen" })).toBeVisible();

  // Funkloch mitten in der Session: zwei Karten bewerten.
  await context.setOffline(true);
  for (let i = 0; i < 2; i++) {
    await page.getByRole("button", { name: "Antwort zeigen" }).click();
    await page.getByTestId("grade-4").click();
  }
  await expect(page.getByText("2 Bewertungen warten auf Synchronisierung")).toBeVisible();
  expect(await count("review_logs")).toBe(0);

  // Die App-Hülle lädt auch ohne Netz (Service Worker), die Bewertungen bleiben gespeichert.
  await page.reload();
  await expect(page.getByRole("alert").filter({ hasText: "Du bist offline" })).toBeVisible();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("recall-outbox-v1") ?? "[]").length)).toBe(2);

  // Zurück im Netz: automatisch nachsenden, nichts doppelt.
  await context.setOffline(false);
  await expect.poll(() => count("review_logs")).toBe(2);
  expect(await count("cards", { state: 2 })).toBe(2);
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem("recall-outbox-v1")))
    .toBe("[]");
});

test("Anmeldung mit E-Mail und Passwort, Fehler bei falschem Passwort", async ({ page }) => {
  const password = "ein-langes-testpasswort-123";
  const { error } = await getAdmin().auth.admin.updateUserById(userId, { password });
  if (error) throw error;

  await page.goto("/login");
  await page.getByLabel("E-Mail-Adresse").fill("e2e@recall.test");
  await page.getByLabel(/Passwort/).fill("falsches-passwort-000");
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page.locator("main [role=alert]")).toContainText("Passwort ist falsch");

  await page.getByLabel(/Passwort/).fill(password);
  await page.getByRole("button", { name: "Anmelden" }).click();
  await page.waitForURL("**/");
  await expect(page.getByRole("heading", { name: "Heute" })).toBeVisible();

  // Die Sitzung überlebt einen Neustart der Seite (wichtig für die iPhone-App).
  await page.reload();
  await expect(page.getByRole("heading", { name: "Heute" })).toBeVisible();
});

test("Alle Entwürfe auf einmal annehmen", async ({ page }) => {
  await getAdmin().rpc("import_notes_for", { p_user: userId, p_notes: makeNotes("E2E Sammelfreigabe", 4) });
  await login(page);
  await page.goto("/review");
  await expect(page.getByTestId("draft-note")).toBeVisible();

  await page.getByRole("button", { name: "Alle annehmen" }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("Alle 5 offenen Entwürfe annehmen?");
  await expect(dialog).toContainText("1 davon haben einen Hinweis");

  // Abbrechen ändert nichts.
  await dialog.getByRole("button", { name: "Abbrechen" }).click();
  expect(await count("notes", { status: "draft" })).toBe(5);

  await page.getByRole("button", { name: "Alle annehmen" }).click();
  await page.getByRole("button", { name: "Ja, alle annehmen" }).click();
  await expect(page.getByText("Alles gesichtet")).toBeVisible();
  await expect(page.getByText("5 angenommen · 0 verworfen")).toBeVisible();
  expect(await count("notes", { status: "approved" })).toBe(5);
  expect(await count("cards")).toBe(5); // 4 Basic + 1 Cloze
});

test("Bildkarte: verdecktes Element auf der Vorderseite, aufgedeckt auf der Rückseite", async ({ page }) => {
  const admin = getAdmin();
  const image = `${userId}/e2e-slide.png`;
  const png = readFileSync(path.join(__dirname, "../public/icons/icon-512.png"));
  const { error: uploadError } = await admin.storage
    .from("slides")
    .upload(image, png, { contentType: "image/png", upsert: true });
  if (uploadError) throw uploadError;

  const { error } = await admin.rpc("import_notes_for", {
    p_user: userId,
    p_status: "approved",
    p_notes: [
      {
        course: "E2E Bildkarten",
        source: "VL01.pdf",
        source_ref: "Folie 18",
        type: "basic",
        format: "bild",
        warum_relevant: "Testkarte für die E2E-Tests.",
        front: "Which party is hidden in the fund structure?",
        back: "The general partner (GP).",
        image_path: image,
        occlusion: { x: 0.3, y: 0.3, w: 0.4, h: 0.2 },
      },
    ],
  });
  if (error) throw error;

  await login(page);
  await page.goto("/study");
  const slide = page.getByTestId("slide-image");
  await expect(slide.locator("img")).toBeVisible();
  await expect(page.getByTestId("occlusion-hidden")).toBeVisible();
  await expect(page.getByTestId("occlusion-revealed")).toHaveCount(0);

  await page.getByRole("button", { name: "Antwort zeigen" }).click();
  await expect(page.getByTestId("occlusion-revealed")).toBeVisible();
  await expect(page.getByTestId("answer")).toContainText("general partner");

  // Zugriffsregel des privaten Speichers: eigener Ordner ja, fremder Ordner nein.
  const foreignPath = "00000000-0000-0000-0000-000000000000/fremd.png";
  await admin.storage.from("slides").upload(foreignPath, png, { contentType: "image/png", upsert: true });
  const results = await page.evaluate(
    async ({ own, foreign }) => {
      const raw = localStorage.getItem("recall-auth");
      const token = raw ? (JSON.parse(raw) as { access_token: string }).access_token : "";
      const base = document.querySelector<HTMLImageElement>("[data-testid=slide-image] img")!.src.split("/storage/v1/")[0];
      const sign = (objectPath: string) =>
        fetch(`${base}/storage/v1/object/sign/slides/${objectPath}`, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, apikey: token, "Content-Type": "application/json" },
          body: JSON.stringify({ expiresIn: 60 }),
        }).then((response) => response.status);
      return { own: await sign(own), foreign: await sign(foreign) };
    },
    { own: image, foreign: foreignPath },
  );
  expect(results.own).toBe(200);
  expect(results.foreign).not.toBe(200);
});

test("Eigene Bilder: beim Bearbeiten hinzufügen, anzeigen und wieder entfernen", async ({ page }) => {
  const admin = getAdmin();
  const file = path.join(__dirname, "../public/icons/icon-512.png");
  const { error } = await admin.rpc("import_notes_for", {
    p_user: userId,
    p_status: "approved",
    p_notes: makeNotes("E2E Bilder", 1).slice(0, 1),
  });
  if (error) throw error;
  const saved = async () => {
    const { data } = await admin.from("notes").select("id, images").eq("user_id", userId).single();
    return data as { id: string; images: { path: string; side: string }[] };
  };
  const exists = async (objectPath: string) =>
    (await admin.storage.from("slides").download(objectPath)).error === null;

  await login(page);
  await page.goto("/study");
  await page.getByRole("button", { name: "Antwort zeigen" }).click();
  await page.getByTestId("card-edit").click();
  await page.getByLabel("Bild zur Vorderseite hinzufügen").setInputFiles(file);
  await expect(page.getByTestId("images-front").getByTestId("image-draft")).toHaveCount(1);

  // Screenshot aus der Zwischenablage landet auf der Rückseite, wenn der Cursor dort steht.
  await page.locator("#note-back").evaluate(async (field) => {
    const canvas = document.createElement("canvas");
    canvas.width = 3000;
    canvas.height = 1000;
    const blob = await new Promise<Blob>((resolve) => canvas.toBlob((b) => resolve(b!), "image/png"));
    const data = new DataTransfer();
    data.items.add(new File([blob], "screenshot.png", { type: "image/png" }));
    field.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await expect(page.getByTestId("images-back").getByTestId("image-draft")).toHaveCount(1);
  await page.getByRole("button", { name: "Speichern" }).click();
  await expect(page.getByTestId("edit-panel")).toHaveCount(0);

  // Sofort auf der Karte sichtbar, das große Bild verkleinert.
  await expect(page.getByTestId("card-images-front").locator("img")).toBeVisible();
  const back = page.getByTestId("card-images-back").locator("img");
  await expect(back).toBeVisible();
  await expect.poll(() => back.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(2000);

  const first = await saved();
  expect(first.images.map((image) => image.side)).toEqual(["front", "back"]);
  for (const image of first.images) expect(image.path.startsWith(`${userId}/karten/`)).toBe(true);

  // Nach dem Neuladen: Vorderseite zeigt nur ihr Bild, die Rückseite erst nach dem Aufdecken.
  await page.reload();
  await expect(page.getByTestId("card-images-front").locator("img")).toBeVisible();
  await expect(page.getByTestId("card-images-back")).toHaveCount(0);

  // Entfernen in der Kursansicht löscht auch die Datei.
  await page.goto("/courses");
  await page.getByRole("link", { name: /E2E Bilder/ }).click();
  const row = page.getByRole("listitem").filter({ hasText: "Testfrage 1" });
  await expect(row).toContainText("2 Bilder");
  await row.hover();
  await row.getByRole("button", { name: "Bearbeiten" }).click();
  await page.getByRole("button", { name: "Bild 1 (Vorderseite) entfernen" }).click();
  await page.getByRole("button", { name: "Speichern" }).click();
  await expect(row).toContainText("1 Bild");
  await expect.poll(async () => (await saved()).images.length).toBe(1);
  await expect.poll(() => exists(first.images[0].path)).toBe(false);
  expect(await exists(first.images[1].path)).toBe(true);

  // Pfade außerhalb des eigenen Ordners lehnt die Datenbank ab.
  const foreign = await admin
    .from("notes")
    .update({ images: [{ path: "00000000-0000-0000-0000-000000000000/karten/a.png", side: "front" }] })
    .eq("id", first.id);
  expect(foreign.error?.message).toContain("notes_images_valid");
});

test("Bildpfade in fremden Ordnern werden beim Import abgelehnt", async () => {
  const { error } = await getAdmin().rpc("import_notes_for", {
    p_user: userId,
    p_notes: [
      {
        course: "E2E Bildkarten",
        source: "VL01.pdf",
        source_ref: "Folie 1",
        type: "basic",
        format: "bild",
        warum_relevant: "Test",
        front: "Q",
        back: "A",
        image_path: "00000000-0000-0000-0000-000000000000/fremd.png",
        occlusion: { x: 0.1, y: 0.1, w: 0.1, h: 0.1 },
      },
    ],
  });
  expect(error?.message).toContain("image_path_foreign_folder");
});

test("Quelle anzeigen: ganze Folie bzw. Textabschnitt per Button", async ({ page }) => {
  const admin = getAdmin();
  const slidePath = `${userId}/e2e-source-slide.png`;
  const textPath = `${userId}/e2e-source-step.md`;
  const png = readFileSync(path.join(__dirname, "../public/icons/icon-512.png"));
  await admin.storage.from("slides").upload(slidePath, png, { contentType: "image/png", upsert: true });
  await admin.storage
    .from("slides")
    .upload(textPath, Buffer.from("# Lernpfad\n\n### Step 2: Uses and sources\n\nSenior debt is sized on EBITDA.\n\n| Assumption | Value |\n| --- | --- |\n| Leverage | 3.5x |\n"), {
      contentType: "text/markdown",
      upsert: true,
    });

  const note = (front: string, view: object) => ({
    course: "E2E Quellen",
    source: "VL01.pdf",
    source_ref: "Folie 7",
    type: "basic",
    format: "warum",
    warum_relevant: "Test.",
    front,
    back: "Answer.",
    source_view: view,
  });
  const { error } = await admin.rpc("import_notes_for", {
    p_user: userId,
    p_status: "approved",
    p_notes: [
      note("Card with slide?", { items: [{ kind: "image", label: "Folie 7", path: slidePath }] }),
      note("Card with text?", { items: [{ kind: "text", label: "Lernpfad: Step 2", path: textPath }] }),
      note("Card with both?", {
        items: [
          { kind: "text", label: "Lernpfad: Step 2", path: textPath },
          { kind: "image", label: "PINOVA, Folie 7", path: slidePath },
        ],
      }),
    ],
  });
  if (error) throw error;

  await login(page);
  await page.goto("/study");
  const seen = new Set<string>();
  for (let i = 0; i < 3; i++) {
    await page.getByRole("button", { name: "Antwort zeigen" }).click();
    // Vor dem Aufklappen ist keine Quelle geladen.
    await expect(page.getByTestId("source-panel")).toHaveCount(0);
    const front = (await page.getByTestId("study-card").innerText()).split("\n")[0];
    if (front.includes("both")) {
      // Folie und Text: ein Button für beides, die Folie steht oben.
      await expect(page.getByTestId("source-toggle")).toHaveText("Folie und Text anzeigen");
    }
    await page.getByTestId("source-toggle").click();
    if (front.includes("both")) {
      await expect(page.getByTestId("source-panel").locator("figcaption")).toHaveText(["PINOVA, Folie 7", "Lernpfad: Step 2"]);
      seen.add("both");
    } else if (front.includes("slide")) {
      await expect(page.getByTestId("source-panel").getByTestId("slide-image").locator("img")).toBeVisible();
      await expect(page.getByTestId("source-panel")).toContainText("Folie 7");
      seen.add("slide");
    } else {
      await expect(page.getByTestId("source-text")).toContainText("Senior debt is sized on EBITDA.");
      await expect(page.getByTestId("source-text").locator("td", { hasText: "3.5x" })).toBeVisible();
      seen.add("text");
    }
    await page.getByTestId("source-toggle").click();
    await expect(page.getByTestId("source-panel")).toHaveCount(0);
    await page.getByTestId("grade-4").click();
  }
  expect([...seen].sort()).toEqual(["both", "slide", "text"]);
});

test("Folie lädt nicht: automatisch neu versuchen, sonst Fehlermeldung statt weißer Fläche", async ({ page }) => {
  const admin = getAdmin();
  const slidePath = `${userId}/e2e-retry.png`;
  const png = readFileSync(path.join(__dirname, "../public/icons/icon-512.png"));
  await admin.storage.from("slides").upload(slidePath, png, { contentType: "image/png", upsert: true });
  const { error } = await admin.rpc("import_notes_for", {
    p_user: userId,
    p_status: "approved",
    p_notes: [
      {
        ...(makeNotes("E2E Neuladen", 1)[0] as object),
        source_view: { items: [{ kind: "image", label: "Folie 1", path: slidePath }] },
      },
    ],
  });
  if (error) throw error;

  let failures = 1;
  let requests = 0;
  // Nur das Bild selbst (GET mit Token), nicht die Anfrage nach dem Link.
  await page.route(/\/object\/sign\/slides\/.*token=/, (route) => {
    requests += 1;
    return failures-- > 0 ? route.abort() : route.continue();
  });
  await login(page);
  await page.goto("/study");
  await page.getByRole("button", { name: "Antwort zeigen" }).click();
  await page.getByTestId("source-toggle").click();
  const panel = page.getByTestId("source-panel");
  await expect(panel.locator("img")).toBeVisible();
  expect(requests).toBe(2);

  // Dauerhaft gestört: Meldung mit Knopf, der nach der Störung hilft.
  await page.getByTestId("source-toggle").click();
  await page.reload();
  failures = 3;
  await page.getByRole("button", { name: "Antwort zeigen" }).click();
  await page.getByTestId("source-toggle").click();
  await expect(panel.getByRole("alert")).toContainText("konnte nicht geladen werden");
  await panel.getByRole("button", { name: "Erneut laden" }).click();
  await expect(panel.locator("img")).toBeVisible();
});

test("Quellenansicht mit fremdem Speicherpfad wird beim Import abgelehnt", async () => {
  const { error } = await getAdmin().rpc("import_notes_for", {
    p_user: userId,
    p_notes: [
      {
        course: "E2E Quellen",
        source: "VL01.pdf",
        source_ref: "Folie 1",
        type: "basic",
        format: "warum",
        warum_relevant: "Test",
        front: "Q?",
        back: "A",
        source_view: { items: [{ kind: "image", label: "Folie 1", path: "00000000-0000-0000-0000-000000000000/x.png" }] },
      },
    ],
  });
  expect(error?.message).toContain("source_view_not_uploaded_or_foreign");
});

test("Rechnung mit Schritten und Richtig/Falsch-Karte in der Lernsession", async ({ page }) => {
  const admin = getAdmin();
  const base = {
    source: "VL02.pdf",
    source_ref: "Folie 4",
    type: "basic",
    warum_relevant: "Testkarte für die E2E-Tests.",
  };
  const { error } = await admin.rpc("import_notes_for", {
    p_user: userId,
    p_status: "approved",
    p_notes: [
      {
        ...base,
        course: "E2E Rechnung",
        format: "anwendung",
        front: "E = 600, D = 400. Weights?",
        steps: ["V = 600 + 400 = 1,000", "E/V = 0.6"],
        back: "D/V = 0.4",
      },
      {
        ...base,
        course: "E2E Falle",
        format: "falle",
        verdict: false,
        front: "Breadth-first search always finds the least-cost path.",
        back: "False: it finds the path with the fewest actions.",
      },
    ],
  });
  if (error) throw error;
  const { data: courses } = await admin.from("courses").select("id, name").eq("user_id", userId);
  const courseId = (name: string) => courses!.find((c) => c.name === name)!.id as string;

  await login(page);

  // Rechnung: Schritte einzeln, danach das Ergebnis und die Bewertung.
  await page.goto(`/study?course=${courseId("E2E Rechnung")}`);
  await expect(page.getByTestId("steps")).toHaveCount(0);
  await page.getByTestId("own-answer").fill("0,6 und 0,4");
  await page.getByTestId("next-step").click();
  await expect(page.getByTestId("steps").locator("li")).toHaveCount(1);
  await expect(page.getByTestId("answer")).toHaveCount(0);
  await page.getByTestId("next-step").click();
  await expect(page.getByTestId("steps").locator("li")).toHaveCount(2);
  await expect(page.getByTestId("next-step")).toHaveText("Ergebnis zeigen");
  await page.getByTestId("next-step").click();
  await expect(page.getByTestId("answer")).toContainText("D/V = 0.4");
  await expect(page.getByTestId("grade-3")).toBeVisible();
  // Eigene Antwort steht zum Vergleich da; die Quellenangabe als Text nicht mehr.
  await expect(page.getByTestId("own-answer-shown")).toContainText("0,6 und 0,4");
  await expect(page.getByTestId("study-card")).not.toContainText("Folie 4");

  // Bearbeiten während des Lernens: Änderung erscheint sofort und landet in der Note.
  await page.getByTestId("card-edit").click();
  await page.getByTestId("edit-panel").getByRole("textbox", { name: "Rückseite" }).fill("D/V = 0.40 (40 %)");
  await page.getByTestId("edit-panel").getByRole("button", { name: "Speichern" }).click();
  await expect(page.getByTestId("edit-panel")).toHaveCount(0);
  await expect(page.getByTestId("answer")).toContainText("D/V = 0.40 (40 %)");
  const { data: edited } = await admin.from("notes").select("back").eq("user_id", userId).eq("front", "E = 600, D = 400. Weights?").single();
  expect(edited?.back).toBe("D/V = 0.40 (40 %)");

  // Pausieren: Karte verlässt die Session ohne Bewertung.
  await page.getByTestId("card-suspend").click();
  await expect(page.getByText("Nichts mehr fällig.")).toBeVisible();
  expect(await count("notes", { status: "suspended" })).toBe(1);
  expect(await count("review_logs")).toBe(0);

  // Falle: erst urteilen, dann Auflösung mit Rückmeldung.
  await page.goto(`/study?course=${courseId("E2E Falle")}`);
  await expect(page.getByText("Richtig oder falsch?")).toBeVisible();
  await expect(page.getByRole("button", { name: "Antwort zeigen" })).toHaveCount(0);
  await page.getByTestId("judge-true").click();
  await expect(page.getByTestId("verdict")).toHaveText("Daneben – die Aussage ist falsch.");
  await expect(page.getByTestId("answer")).toContainText("fewest actions");
  await page.getByTestId("grade-1").click();
  await page.goto("/"); // Verlassen speichert die letzte Bewertung
  await expect.poll(() => count("review_logs")).toBe(1);
});

test("Falle: Richtig/Falsch ist bei der nächsten Karte nicht mehr markiert", async ({ page }) => {
  const course = "E2E Falle Markierung";
  const claim = (front: string) => ({
    course,
    source: "VL01.pdf",
    source_ref: "Folie 4",
    type: "basic",
    format: "falle",
    verdict: false,
    front,
    back: "False.",
    priority: "hoch",
    tags: [],
    warum_relevant: "Testkarte für die E2E-Tests.",
  });
  const { error } = await getAdmin().rpc("import_notes_for", {
    p_user: userId,
    p_status: "approved",
    p_notes: [claim("Claim one."), claim("Claim two.")],
  });
  if (error) throw error;
  const { data: row } = await getAdmin().from("courses").select("id").eq("user_id", userId).eq("name", course).single();

  await login(page);
  await page.goto(`/study?course=${row!.id}`);
  const touch = test.info().project.name === "mobile";
  const press = (id: string) => (touch ? page.getByTestId(id).tap() : page.getByTestId(id).click());
  const look = (id: string) =>
    page.getByTestId(id).evaluate((element) => {
      const style = getComputedStyle(element);
      return `${style.backgroundColor} ${style.borderColor}`;
    });

  const front = page.getByTestId("study-card").getByText(/^Claim (one|two)\.$/);
  const first = (await front.textContent())!;
  await press("judge-true");
  await press("grade-1");
  // Der Zeiger steht noch dort, wo jetzt „Richtig“ der nächsten Karte liegt.
  await expect(front).not.toHaveText(first);
  await expect(page.getByTestId("judge-true")).toBeVisible();
  await page.waitForTimeout(400); // Farbübergang der Buttons abwarten
  expect(await look("judge-true")).toBe(await look("judge-false"));
});

test("Zusammenfassung: Import per RPC, Ersetzen und Anzeige mit Inhaltsverzeichnis", async ({ page }) => {
  const course = "E2E Zusammenfassung";
  const text = (topic: string) =>
    `## Worum es geht\n\n${"Ein Satz zum Thema. ".repeat(12)}\n\n## ${topic}\n\nDie Formel $EV = EBITDA \\times M$ gilt.\n\n> **Klausur:** Equity Value = EV − Net Debt.\n\n### Übung\n\nRechnen.`;
  const summaries = [
    { course, scope: "00-kurs", title: "Überblick", position: 0, markdown: text("Größen"), sources: ["VL01.pdf"] },
    { course, scope: "01-block", title: "Block eins", position: 1, markdown: text("Hebel"), sources: ["VL02.pdf"] },
  ];
  const first = await getAdmin().rpc("import_summaries_for", { p_user: userId, p_summaries: summaries });
  expect(first.error).toBeNull();
  expect(first.data).toMatchObject({ written: 2, removed: 0 });

  // Ersetzen: ein Abschnitt fällt weg, erneuter Import legt nichts doppelt an
  const second = await getAdmin().rpc("import_summaries_for", {
    p_user: userId,
    p_summaries: [summaries[0]],
    p_replace_course: true,
  });
  expect(second.data).toMatchObject({ written: 1, removed: 1 });
  await getAdmin().rpc("import_summaries_for", { p_user: userId, p_summaries: summaries });
  expect(await count("summaries")).toBe(2);

  await login(page);
  const { data: courseRow } = await getAdmin().from("courses").select("id").eq("user_id", userId).eq("name", course).single();
  await page.goto(`/course?id=${courseRow!.id}`);
  await page.getByRole("link", { name: "Zusammenfassung" }).click();
  await page.waitForURL("**/summary?id=*");
  await expect(page.getByRole("heading", { name: "Größen" })).toBeVisible();
  await expect(page.locator(".summary-text .katex").first()).toBeVisible();
  await expect(page.locator(".summary-text blockquote")).toContainText("Klausur:");
  await page.getByRole("tab", { name: "Block eins" }).click();
  await expect(page.getByRole("heading", { name: "Hebel" })).toBeVisible();
  await page.getByRole("link", { name: "Übung" }).click();
  await expect(page).toHaveURL(/#ubung$/);
  if (test.info().project.name === "desktop") {
    // Seitenleiste am Desktop: die angesprungene (letzte) Überschrift ist markiert
    await expect(page.getByRole("link", { name: "Übung" })).toHaveAttribute("aria-current", "location");
  }
});

test("Zusammenfassung: eingebundene Folie und Export als PDF", async ({ page }) => {
  const admin = getAdmin();
  const slidePath = `${userId}/${"e".repeat(64)}.png`;
  const png = readFileSync(path.join(__dirname, "../public/icons/icon-512.png"));
  const { error: uploadError } = await admin.storage
    .from("slides")
    .upload(slidePath, png, { contentType: "image/png", upsert: true });
  if (uploadError) throw uploadError;

  const course = "E2E Folien";
  const ref = "05 Woche/VL05.pdf#6";
  const markdown = (topic: string, image: boolean) =>
    `## ${topic}\n\n${"Ein Satz zum Thema. ".repeat(12)}\n\n${image ? `![Folie 6: Entscheidungsbaum](${ref})\n\n` : ""}> **Klausur:** Testwahl.`;
  const summaries = [
    { course, scope: "00-kurs", title: "Überblick", position: 0, markdown: markdown("Testwahl", true), sources: ["05 Woche/VL05.pdf"], images: [{ ref, label: "Folie 6: Entscheidungsbaum", path: slidePath }] },
    { course, scope: "01-block", title: "Block zwei", position: 1, markdown: markdown("Regression", false), sources: ["06 Woche/VL06.pdf"] },
  ];

  // Bilder außerhalb des eigenen Ordners lehnt der Import ab
  const foreign = await admin.rpc("import_summaries_for", {
    p_user: userId,
    p_summaries: [{ ...summaries[0], images: [{ ref, path: `00000000-0000-0000-0000-000000000000/${"e".repeat(64)}.png` }] }],
  });
  expect(foreign.error?.message).toContain("summary_image_not_uploaded_or_foreign");

  const { error } = await admin.rpc("import_summaries_for", { p_user: userId, p_summaries: summaries });
  expect(error).toBeNull();

  await page.addInitScript(() => {
    (window as unknown as { printed: number }).printed = 0;
    window.print = () => {
      (window as unknown as { printed: number }).printed += 1;
      window.dispatchEvent(new Event("afterprint"));
    };
  });
  await login(page);
  const { data: courseRow } = await admin.from("courses").select("id").eq("user_id", userId).eq("name", course).single();
  await page.goto(`/summary?id=${courseRow!.id}`);

  const slide = page.locator("[data-testid=summary-text] figure.summary-slide img");
  await expect(slide).toHaveAttribute("src", /\/storage\/v1\/object\/sign\/slides\//);
  await expect.poll(() => slide.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  await expect(page.locator("figure.summary-slide figcaption")).toHaveText("Folie 6: Entscheidungsbaum");

  // „Als PDF“: Druckfassung mit allen Abschnitten, dann Druckdialog
  await page.getByRole("button", { name: "Als PDF" }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { printed: number }).printed)).toBe(1);
  await expect(page.getByRole("button", { name: "Als PDF" })).toBeEnabled(); // Button wieder frei
  // Abschnittswechsel: Strg+P druckt wieder nur den gewählten Abschnitt
  await page.getByRole("tab", { name: "Block zwei" }).first().click();
  await expect(page.locator("[data-testid=summary-print]")).toHaveCount(0);
});

test("Zusammenfassung: Quellen-Button blendet Folien ein, Übungen stehen am Kapitelende", async ({ page }) => {
  const admin = getAdmin();
  const png = readFileSync(path.join(__dirname, "../public/icons/icon-512.png"));
  const slides = ["a", "b"].map((letter) => `${userId}/${letter.repeat(64)}.png`);
  for (const slide of slides) {
    const { error } = await admin.storage.from("slides").upload(slide, png, { contentType: "image/png", upsert: true });
    if (error) throw error;
  }
  const course = "E2E Quellen";
  const citation = (paths: string[]) => ({
    ref: "Tut3 F21–22; Paper 2005",
    parts: [
      { label: "Tut3 · Folien 21–22", items: paths.map((p, i) => ({ kind: "image", label: `Folie ${21 + i}`, path: p })) },
      { label: "Paper 2005", items: [] },
    ],
  });
  const summary = {
    course, scope: "01-block", title: "Block eins", position: 1, sources: ["Tut3.pdf"],
    markdown: `## Hebel\n\n${"Ein Satz zum Thema. ".repeat(12)} *(Tut3 F21–22; Paper 2005)*`,
    citations: [citation(slides)],
  };
  const foreign = await admin.rpc("import_summaries_for", {
    p_user: userId,
    p_summaries: [{ ...summary, citations: [citation([`00000000-0000-0000-0000-000000000000/${"a".repeat(64)}.png`])] }],
  });
  expect(foreign.error?.message).toContain("summary_citation_not_uploaded_or_foreign");
  expect((await admin.rpc("import_summaries_for", { p_user: userId, p_summaries: [summary] })).error).toBeNull();
  const task = (key: string, answer: number) => ({
    key, chapter: "01-block", purpose: "uebung", kind: "zahl", prompt: `Aufgabe ${key}`, points: 2, minutes: 7, answer, solution: `Lösung ${key}`,
  });
  const imported = await admin.rpc("import_tasks_for", { p_user: userId, p_data: { course, tasks: [task("u1", 5), task("u2", 7)] } });
  expect(imported.error).toBeNull();

  await login(page);
  const { data: courseRow } = await admin.from("courses").select("id").eq("user_id", userId).eq("name", course).single();
  await page.goto(`/summary?id=${courseRow!.id}`);
  const text = page.getByTestId("summary-text");
  await expect(text).toContainText("Paper 2005");
  await expect(text).not.toContainText("*(");
  await text.getByRole("button", { name: "Tut3 · Folien 21–22" }).click();
  const dialog = page.getByTestId("citation-dialog");
  const image = dialog.locator("img");
  await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  await expect(dialog.getByTestId("citation-position")).toHaveText("Folie 21 · 1 von 2");
  await dialog.getByRole("button", { name: "Weiter" }).click();
  await expect(dialog.getByTestId("citation-position")).toHaveText("Folie 22 · 2 von 2");
  await expect(dialog.getByRole("button", { name: "Weiter" })).toBeDisabled();
  await dialog.getByRole("button", { name: "Schließen" }).click();
  await expect(dialog).toHaveCount(0);

  // Übungen: einzeln auflösen, Entwurf übersteht das Neuladen, gemeinsam speichern
  const exercises = page.getByTestId("summary-exercises");
  await expect(exercises).toContainText("2 Aufgaben, zusammen etwa 14 Minuten");
  await exercises.getByLabel("Ergebnis").first().fill("5");
  await exercises.getByRole("button", { name: "Lösung zu Aufgabe 1 zeigen" }).click();
  await expect(exercises.getByTestId("task-score")).toHaveText("2/2");
  await expect(exercises.getByText("Lösung u2")).toHaveCount(0);
  await page.reload();
  await expect(exercises.getByLabel("Ergebnis").first()).toHaveValue("5");
  await expect(exercises.getByTestId("task-score")).toHaveText("2/2");
  await exercises.getByLabel("Ergebnis").nth(1).fill("8");
  await exercises.getByRole("button", { name: "Alle auflösen" }).click();
  await exercises.getByRole("button", { name: "Ergebnis speichern" }).click();
  await expect(exercises.getByTestId("taskset-result")).toHaveText("Gespeichert: 2 von 4 Punkten.");
  expect(await count("task_attempts", { context: "kapitel" })).toBe(2);
  const { data: progress } = await admin.from("chapter_progress").select("steps").eq("user_id", userId).eq("chapter", "01-block").single();
  expect((progress!.steps as Record<string, string>).aufgabe).toBeTruthy();
});

test("Zusammenfassung: Druckfassung enthält alle Abschnitte", async ({ page }) => {
  const course = "E2E Druck";
  const summaries = ["Erster", "Zweiter", "Dritter"].map((title, index) => ({
    course,
    scope: `0${index}-teil`,
    title,
    position: index,
    markdown: `## ${title} Abschnitt\n\n${"Text zum Abschnitt. ".repeat(14)}`,
    sources: ["VL.pdf"],
  }));
  const { error } = await getAdmin().rpc("import_summaries_for", { p_user: userId, p_summaries: summaries });
  expect(error).toBeNull();
  // Druckdialog bleibt „offen“ (kein afterprint), damit die Druckfassung geprüft werden kann
  await page.addInitScript(() => {
    window.print = () => {};
  });
  await login(page);
  const { data: courseRow } = await getAdmin().from("courses").select("id").eq("user_id", userId).eq("name", course).single();
  await page.goto(`/summary?id=${courseRow!.id}`);
  await page.getByRole("button", { name: "Als PDF" }).click();
  await page.emulateMedia({ media: "print" });
  const printed = page.locator("[data-testid=summary-print]");
  await expect(printed).toBeVisible();
  await expect(printed.locator("section > h1")).toHaveText(["Erster", "Zweiter", "Dritter"]);
  await expect(page.getByRole("navigation", { name: "Hauptnavigation" })).toBeHidden();
  await expect(page.locator("[data-testid=summary-text]")).toBeHidden();
});

test("Kapitelpfad: Vortest → Lesen → leeres Blatt → Kapitelkarten → Aufgabe, dann Klausurmodus", async ({ page }) => {
  const admin = getAdmin();
  const course = "E2E Lernpfad";
  const basic = (i: number, source: string) => ({
    course, source, source_ref: `Folie ${i}`, type: "basic", format: "warum", warum_relevant: "Test.",
    front: `Kapitelfrage ${source} ${i}?`, back: `Antwort ${i}`, tags: ["e2e"], priority: "mittel",
  });
  // VL01 → Kapitel 1, VL02 → Kapitel 2
  const notes = [basic(1, "VL01.pdf"), basic(2, "VL01.pdf"), basic(3, "VL02.pdf")];
  const imported = await admin.rpc("import_notes_for", { p_user: userId, p_notes: notes });
  expect(imported.error).toBeNull();
  const text = "Ein Satz zum Thema. ".repeat(12);
  const summaries = [
    { course, scope: "00-kurs", title: "Überblick", position: 0, markdown: `## Klausur\n\n${text}`, sources: ["VL01.pdf", "VL02.pdf"] },
    { course, scope: "01-tests", title: "Hypothesentests", position: 1, markdown: `## Worum es geht\n\n${text}\n\n## Power\n\n${text}\n\n> **Klausur:** Was erhöht die Power?`, sources: ["VL01.pdf"] },
    { course, scope: "02-regression", title: "Regression", position: 2, markdown: `## Regression\n\n${text}`, sources: ["VL02.pdf"] },
  ];
  expect((await admin.rpc("import_summaries_for", { p_user: userId, p_summaries: summaries })).error).toBeNull();
  const tasks = {
    course,
    exam: { date: "2099-02-11", minutes: 30 },
    tasks: [
      { key: "v1", chapter: "01-tests", purpose: "vortest", kind: "mc", prompt: "Was erhöht die Power?", points: 1, minutes: 1, solution: "Größere Stichprobe.",
        options: [{ text: "Größeres n", correct: true }, { text: "Kleineres α", correct: false }] },
      { key: "u1", chapter: "01-tests", purpose: "uebung", kind: "zahl", prompt: "Berechne $df$ für $n = 25$ (Einstichproben-t-Test).", points: 2, minutes: 3, answer: 24, solution: "$df = n - 1 = 24$" },
      { key: "u2", chapter: "01-tests", purpose: "uebung", kind: "offen", prompt: "Erkläre den p-Wert.", points: 3, minutes: 5, solution: "P(Daten | H0).",
        rubric: [{ criterion: "Bedingte Wahrscheinlichkeit unter H0", points: 2 }, { criterion: "Nicht P(H0)", points: 1 }] },
      { key: "k1", chapter: "02-regression", purpose: "klausur", kind: "mc", prompt: "Was misst R²?", points: 2, minutes: 2, solution: "Erklärte Varianz.",
        options: [{ text: "Erklärte Varianz", correct: true }, { text: "Steigung", correct: false }] },
    ],
  };
  const taskImport = await admin.rpc("import_tasks_for", { p_user: userId, p_data: tasks });
  expect(taskImport.error).toBeNull();
  expect(taskImport.data).toEqual({ written: 4, removed: 0 });

  await login(page);
  const { data: courseRow } = await admin.from("courses").select("id, exam_date, exam_minutes").eq("user_id", userId).eq("name", course).single();
  expect(courseRow).toMatchObject({ exam_date: "2099-02-11", exam_minutes: 30 });
  const courseId = courseRow!.id as string;

  // Kursseite: Lernpfad mit zwei Kapiteln (der Überblick ist kein Kapitel)
  await page.goto(`/course?id=${courseId}`);
  await expect(page.getByRole("heading", { name: "Lernpfad" })).toBeVisible();
  await expect(page.getByText("0 von 2 Kapiteln durch")).toBeVisible();
  await expect(page.getByTestId("plan-text")).toContainText("pro Woche");
  await page.getByRole("link", { name: /Weiter: Hypothesentests/ }).click();

  // 1. Vortest
  await expect(page.getByRole("heading", { name: "Hypothesentests" })).toBeVisible();
  const pretest = page.getByTestId("step-vortest");
  await pretest.getByLabel("Kleineres α").check();
  await pretest.getByRole("button", { name: "Auflösen" }).click();
  await expect(pretest.getByTestId("task-score")).toHaveText("0/1");
  await pretest.getByRole("button", { name: "Speichern und weiter" }).click();

  // 2. Lesen
  const read = page.getByTestId("step-lesen");
  await expect(read.getByRole("link", { name: /Kapitel lesen/ })).toHaveAttribute("href", `/summary?id=${courseId}&scope=01-tests`);
  await read.getByRole("button", { name: "Gelesen" }).click();

  // 3. Leeres Blatt
  const sheet = page.getByTestId("step-blatt");
  await sheet.getByLabel(/Kernlogik aus dem Kopf/).fill("Power hängt von n, Effekt und α ab.");
  await sheet.getByRole("button", { name: "Vergleichen" }).click();
  await expect(sheet.getByTestId("key-points")).toContainText("Power");
  await expect(sheet.getByTestId("key-points")).toContainText("Klausur: Was erhöht die Power?");
  await expect(sheet.getByTestId("key-points")).not.toContainText("Worum es geht");
  await sheet.getByLabel(/Klausur: Was erhöht/).check();
  await sheet.getByRole("button", { name: "Speichern und weiter" }).click();

  // 4. Karten: nur die zwei des Kapitels freigeben
  const cards = page.getByTestId("step-karten");
  await expect(cards).toContainText("0 freigegeben, 2 warten");
  await cards.getByRole("link", { name: "2 Karten freigeben" }).click();
  await expect(page.getByRole("heading", { name: "Freigabe: Kapitel" })).toBeVisible();
  await page.getByRole("button", { name: "Alle annehmen" }).click();
  await page.getByRole("button", { name: "Ja, alle annehmen" }).click();
  await expect(page.getByText("2 angenommen · 0 verworfen")).toBeVisible();
  expect(await count("notes", { status: "approved" })).toBe(2); // Kapitel 2 bleibt Entwurf
  await page.getByRole("link", { name: "Zurück zum Kapitel" }).click();
  await page.getByTestId("step-karten").getByRole("link", { name: "Kapitelkarten lernen" }).click();
  await expect(page.getByTestId("study-card")).toContainText(/Kapitelfrage VL01\.pdf/);
  await page.getByRole("link", { name: "Session beenden" }).click();
  await page.getByTestId("step-karten").getByRole("button", { name: "Erledigt" }).click();

  // 5. Aufgabe: Zahl richtig, offene Aufgabe selbst bewerten
  const exercise = page.getByTestId("step-aufgabe");
  await exercise.getByLabel("Ergebnis").fill("24");
  await exercise.getByLabel("Deine Antwort").fill("Wahrscheinlichkeit der Daten, wenn H0 stimmt.");
  await exercise.getByRole("button", { name: "Auflösen" }).click();
  await expect(exercise.getByRole("button", { name: "Ergebnis speichern" })).toBeDisabled();
  await exercise.getByLabel(/Bedingte Wahrscheinlichkeit/).check();
  await exercise.getByRole("button", { name: "Ergebnis speichern" }).click();
  await expect(exercise.getByTestId("taskset-result")).toHaveText("Gespeichert: 4 von 5 Punkten.");
  expect(await count("task_attempts", { context: "kapitel" })).toBe(2);
  // Nach dem Speichern bleibt das Ergebnis stehen (kein Neuaufbau, kein Zuklappen)
  await expect(exercise.getByRole("button", { name: /Aufgabe.*\(erledigt\)/ })).toBeVisible();
  await expect(exercise.getByTestId("taskset-result")).toBeVisible();
  // Neuer Durchgang: alle Eingaben leer
  await exercise.getByRole("button", { name: "Nochmal rechnen" }).click();
  await expect(exercise.getByLabel("Ergebnis")).toHaveValue("");
  await expect(exercise.getByLabel("Deine Antwort")).toHaveValue("");

  await page.goto(`/course?id=${courseId}`);
  await expect(page.getByText("1 von 2 Kapiteln durch")).toBeVisible();

  // Klausurmodus: alles im Pool (10 Min. ≤ 15 Min.), MC richtig, offene Aufgabe 0 Punkte
  await page.getByRole("link", { name: "Klausurmodus" }).click();
  await page.getByRole("button", { name: "15 Min." }).click();
  await page.getByRole("button", { name: "Probeklausur starten" }).click();
  await expect(page.getByTestId("exam-clock")).toHaveText(/^1[45]:\d\d$/);
  await expect(page.getByTestId("task")).toHaveCount(3);
  await page.getByLabel("Erklärte Varianz").check();
  await page.reload(); // die laufende Klausur übersteht das Neuladen
  await expect(page.getByLabel("Erklärte Varianz")).toBeChecked();
  page.once("dialog", (dialog) => void dialog.accept());
  await page.getByRole("button", { name: "Abgeben" }).first().click();
  await expect(page.getByTestId("exam-result")).toContainText("offene Aufgaben noch bewerten");
  await page.getByRole("button", { name: "Nichts davon erfüllt" }).click();
  await expect(page.getByTestId("exam-result")).toContainText("2 von 7 Punkten");
  await page.getByRole("button", { name: "Ergebnis speichern" }).click();
  await expect(page.getByTestId("exam-history")).toContainText("2/7");
  await expect(page.getByRole("link", { name: "Fehler wiederholen (2)" })).toBeVisible();
});

test("Lernsession: Zahl und Stufenbalken folgen jeder Bewertung", async ({ page }) => {
  const course = "E2E Fortschritt";
  const { error } = await getAdmin().rpc("import_notes_for", {
    p_user: userId,
    p_status: "approved",
    p_notes: makeNotes(course, 3).slice(0, 3),
  });
  if (error) throw error;
  const { data: row } = await getAdmin().from("courses").select("id").eq("user_id", userId).eq("name", course).single();

  const morning = new Date();
  morning.setHours(9, 0, 0, 0);
  await page.clock.install({ time: morning });
  await login(page);
  await page.goto(`/study?course=${row!.id}`);

  const open = page.getByTestId("open-count");
  const stage = (key: string) => page.getByTestId(`stage-${key}`);
  const rate = async (grade: number) => {
    await page.getByRole("button", { name: "Antwort zeigen" }).click();
    await page.getByTestId(`grade-${grade}`).click();
  };

  await expect(open).toHaveText("noch 3");
  await expect(stage("fresh")).toHaveText("3neu");
  await rate(4); // Einfach: für heute fertig
  await expect(open).toHaveText("noch 2");
  await expect(stage("done")).toHaveText("1geschafft");
  await rate(3); // Gut: 10-Minuten-Schritt, bleibt offen
  await expect(open).toHaveText("noch 2");
  await expect(stage("medium")).toHaveText("1in 10 Min");
  await expect(stage("fresh")).toHaveText("1neu");
  await page.clock.fastForward("11:00");
  await rate(4);
  await rate(3); // zweites „Gut“: kommt erst in 4 Stunden wieder
  await expect(page.getByTestId("study-waiting")).toBeVisible();
  await expect(stage("done")).toHaveText("2geschafft");
  await expect(stage("later")).toHaveText("1später heute");
  await page.clock.fastForward("04:00:00");
  await expect(open).toHaveText("noch 1");
  await expect(stage("review")).toHaveText("1Wiederholung");
});

test("Vorherige Karte: die neue Bewertung ersetzt die alte", async ({ page }) => {
  const { error } = await getAdmin().rpc("import_notes_for", {
    p_user: userId,
    p_status: "approved",
    p_notes: makeNotes("E2E Zurück", 2).slice(0, 2),
  });
  if (error) throw error;
  await login(page);
  await page.goto("/study");

  const card = page.getByTestId("study-card");
  const undo = page.getByTestId("undo-review");
  const open = page.getByTestId("open-count");
  await expect(card).toContainText("Testfrage 1:");
  await expect(undo).toHaveCount(0);
  await page.getByTestId("own-answer").fill("Mein Versuch");
  await page.getByRole("button", { name: "Antwort zeigen" }).click();
  await page.getByTestId("grade-4").click();
  await expect(card).toContainText("Testfrage 2:");
  await expect(open).toHaveText("noch 1");

  // Zurück: Antwort und eigene Eingabe sind wieder da, gespeichert ist noch nichts.
  await undo.click();
  await expect(card).toContainText("Testfrage 1:");
  await expect(page.getByTestId("own-answer-shown")).toContainText("Mein Versuch");
  await expect(open).toHaveText("noch 2");
  await expect(undo).toHaveCount(0);
  expect(await count("review_logs")).toBe(0);

  // Neu bewerten; mit der nächsten Karte wird genau diese Bewertung gespeichert.
  await page.getByTestId("grade-3").click();
  await expect(card).toContainText("Testfrage 2:");
  await page.getByRole("button", { name: "Antwort zeigen" }).click();
  await page.getByTestId("grade-4").click();
  await expect.poll(() => count("review_logs")).toBe(1);
  expect(await count("review_logs", { rating: 3 })).toBe(1);

  // Auch vom Pausenbildschirm aus, hier für die zweite Karte.
  await expect(page.getByTestId("study-waiting")).toBeVisible();
  await undo.click();
  await expect(card).toContainText("Testfrage 2:");
  await page.getByTestId("grade-2").click();
  await page.getByRole("link", { name: "Zur Übersicht" }).click();
  await expect.poll(() => count("review_logs")).toBe(2);
  expect(await count("review_logs", { rating: 2 })).toBe(1);
  expect(await count("review_logs", { rating: 4 })).toBe(0);
});
