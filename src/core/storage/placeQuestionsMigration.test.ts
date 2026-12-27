import type { Card } from "@shared/cards";
import { fencedSpans, GOOGLE_DATA_FENCE } from "@shared/outsideData";
import type { IntegrationAsk } from "@shared/writeAsk";
import { expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { withPlaceQuestion } from "../orchestrator/placeQuestion";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { CardStore } from "./cardStore";
import { type AppDatabase, openDatabase } from "./db";
import { migration as placeQuestions } from "./migration-steps/place-questions";
import { MIGRATIONS } from "./migrations";

const ASKED_AT = Date.parse("2026-12-15T10:00:00.000Z");
const MESSAGE = "**Send** `Paid <invoice 2214>` to $& lena?";
const QUESTION = "Allow Infinitary to use send_message?";
const REST = "<h3>Why</h3><blockquote>To answer Lena.</blockquote>";
/** The question as a card saved before the migration holds it. */
const SAVED = `<p style="white-space:pre-wrap"><strong>Send</strong> <code>Paid &lt;invoice 2214&gt;</code> to $&amp; lena?</p>`;
const SAVED_QUESTION = `<p><strong>${QUESTION}</strong></p>`;

const ask = (id: string, question?: string): IntegrationAsk => ({
  id,
  kind: "integration",
  integration: "google",
  connection: "google#1",
  place: "Google",
  action: "send_message",
  label: "Send an email",
  effect: "sends",
  signature: "send_message:sends",
  reason: "To answer Lena.",
  input: "{}",
  at: ASKED_AT,
  confirm: { message: MESSAGE, ...(question ? { question } : {}), options: [], state: "{}" },
});

const card = (id: string, body: string, taskId = "t-1"): Card => ({
  id,
  taskId,
  author: "host",
  priority: 10,
  title: "Gmail asks",
  meta: "Google",
  body,
  actions: [{ id: "later", label: "Not now", default: true }],
  status: "ready",
  createdAt: ASKED_AT,
});

const offer = (cards: CardStore, cardId: string, body: string) =>
  cards.observe({
    id: `offer-${cardId}`,
    kind: "offer",
    cardId,
    lifecycleId: `life-${cardId}`,
    taskId: "t-1",
    at: ASKED_AT,
    actor: "host",
    source: "host",
    offerId: `offer-${cardId}`,
    payload: {
      basis: "put",
      fingerprint: "",
      author: "host",
      title: "Gmail asks",
      meta: "Google",
      body,
      actions: [],
    },
  });

const everywhere = (db: AppDatabase) =>
  JSON.stringify(
    ["cards", "card_revisions", "card_observations"].map((table) =>
      db.prepare(`SELECT * FROM ${table}`).all(),
    ),
  );

/**
 * INF-18841: "one list in the code names every place the crew uses now that
 * keeps Google or X content". A question asked before the update moves to
 * the one row that is on the list, and out of the card, its earlier versions
 * and the offers recorded of it.
 */
it("marks each question kept before it with the day it was asked, and takes its copies out of the cards", () => {
  const dir = scratchDir("infinitary-place-questions-migration-");
  const old = openDatabase(dir, MIGRATIONS.indexOf(placeQuestions));
  const before = new TaskService({ db: old, strict: true });
  seedTask(before, { id: "t-1", title: "Answer Lena", status: "idle" });
  seedDelivery(before, "t-1", { writeAsks: [ask("ia-1", QUESTION), ask("ia-2")] });
  const kept = new CardStore(old);
  kept.upsert(card("integration-ask-ia-1", `${SAVED}${SAVED_QUESTION}<p>Asked twice.</p>`));
  kept.revise(card("integration-ask-ia-1", `${SAVED}${SAVED_QUESTION}${REST}`));
  kept.upsert(card("integration-ask-ia-2", `${SAVED}${REST}`));
  kept.upsert(card("integration-ask-ia-gone", `${SAVED}${SAVED_QUESTION}${REST}`));
  offer(kept, "integration-ask-ia-1", `${SAVED}${SAVED_QUESTION}${REST}`);
  const other = `<p style="white-space:pre-wrap">The plan, as written.</p>${REST}`;
  kept.upsert(card("plan-1", other));
  offer(kept, "plan-1", other);
  expect(everywhere(old)).toContain("invoice 2214");
  old.close();

  const db = openDatabase(dir);
  try {
    const tasks = new TaskService({ db, strict: true });
    const asks = tasks.get("t-1")?.delivery?.writeAsks ?? [];
    const words = asks.flatMap((one) =>
      one.kind === "integration" && one.confirm
        ? [one.confirm.message, one.confirm.question ?? ""].flatMap(fencedSpans)
        : [],
    );
    expect(words).toEqual(
      [MESSAGE, QUESTION, MESSAGE].map((said) =>
        expect.objectContaining({ label: GOOGLE_DATA_FENCE, at: ASKED_AT, words: said }),
      ),
    );

    const cards = new CardStore(db);
    expect(everywhere(db)).not.toContain("invoice 2214");
    expect(everywhere(db)).not.toContain("use send_message");
    const shown = (id: string) => {
      const saved = cards.get(id);
      if (!saved) throw new Error(`${id} went`);
      expect(saved.body).toContain(id === "plan-1" ? "The plan" : REST);
      return withPlaceQuestion(saved, tasks).body;
    };
    // The captain's screens still draw each question its ask keeps.
    expect(shown("integration-ask-ia-1")).toBe(`${SAVED}${SAVED_QUESTION}${REST}`);
    expect(shown("integration-ask-ia-2")).toBe(`${SAVED}${REST}`);
    expect(shown("integration-ask-ia-gone")).not.toContain("invoice 2214");
    expect(shown("plan-1")).toBe(other);
    expect(cards.history("integration-ask-ia-1").map((one) => one.body)).toEqual([
      expect.stringContaining("<p>Asked twice.</p>"),
    ]);
    expect(cards.observations("plan-1")).toEqual([
      expect.objectContaining({ payload: expect.objectContaining({ body: other }) }),
    ]);
  } finally {
    db.close();
  }
});
