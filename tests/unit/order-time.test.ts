import { orderForModel } from "../../agent/src/tools/executor.ts";
import { expect, it } from "vitest";

it("gives the model order times in Indian time, not UTC", () => {
  const order = { restaurant: {}, items: [], status_history: [], created_at: "2026-12-21T07:30:00.000Z", estimated_delivery: "2026-12-21T08:02:00.000Z" };
  expect(orderForModel(order as never).estimated_delivery).toMatch(/1:32\s?pm/i);
});
