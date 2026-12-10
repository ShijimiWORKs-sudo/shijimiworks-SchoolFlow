import test from "node:test";
import assert from "node:assert/strict";
import { createDemoRepository } from "../../apps/mobile/src/demo";
import {
  actionDate,
  dateLabel,
  demoError,
  emptyAction,
  normalizeAction,
} from "../../apps/mobile/src/format";

function repository() {
  const memory = new Map<string, string>();
  let id = 0;
  return createDemoRepository(
    {
      getItem: async (key) => memory.get(key) ?? null,
      setItem: async (key, value) => {
        memory.set(key, value);
      },
      removeItem: async (key) => {
        memory.delete(key);
      },
    },
    { id: () => `presentation-${++id}`, now: () => "2026-12-10T00:00:00.000Z" },
  );
}
test("mobile Japanese date-time entry exports the intended Tokyo instant through the real demo adapter", async () => {
  const repo = repository();
  const result = await repo.createManual(
    normalizeAction({
      ...emptyAction("event"),
      title: "合成の開始終了",
      date_mode: "datetime",
      start_at: "2027-04-13 09:00",
      end_at: "2027-04-13 10:00",
    }),
    "create-time",
  );
  const exported = await repo.exportIcs(result.itemIds![0], {
    presentation: "original",
    confirmed_end_date: null,
    confirmed_end_at: null,
    title: "合成の開始終了",
    notes: "",
  });
  assert.match(exported.icsText, /DTSTART:20270413T000000Z/);
  assert.match(exported.icsText, /DTEND:20270413T010000Z/);
});
test("mobile entry does not normalize impossible calendar dates into another day", async () => {
  const repo = repository();
  await assert.rejects(
    repo.createManual(
      normalizeAction({
        ...emptyAction("event"),
        title: "合成の無効日",
        date_mode: "datetime",
        start_at: "2027-02-30 09:00",
        end_at: "2027-02-30 10:00",
      }),
      "invalid-time",
    ),
    { code: "INVALID_DATE" },
  );
});
test("material preparation day is distinct from the required day and drives its due date", async () => {
  const repo = repository();
  const value = normalizeAction({
    ...emptyAction("material"),
    title: "合成の準備",
    date_mode: "date",
    required_on: "2027-04-13",
    prepare_on: "2027-04-12",
  });
  const result = await repo.createManual(value, "material");
  assert.equal(result.state.items[0].value.due_date, "2027-04-12");
  assert.equal(result.state.items[0].value.required_on, "2027-04-13");
  assert.match(actionDate(result.state.items[0].value), /2027年4月12日/);
  assert.match(dateLabel("2027-04-13"), /火/);
});
test("specific Japanese validation instructions are preserved for the form", () => {
  assert.equal(
    demoError(
      Object.assign(new Error("終了日時を開始より後にしてください。"), {
        code: "INVALID_INPUT",
      }),
    ),
    "終了日時を開始より後にしてください。",
  );
});
