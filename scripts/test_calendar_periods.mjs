import assert from "node:assert/strict";
import test from "node:test";

import { initialPeriodDeadline } from "../public/scripts/calendar-periods.mjs";

test("keeps the active month instead of advancing when its default deadline passed", () => {
  const deadline = initialPeriodDeadline(
    new Date("2026-11-25T23:59:00.000Z"),
    "2026-11-30",
    new Date("2026-11-27T12:00:00.000Z")
  );

  assert.equal(deadline.toISOString(), "2026-11-30T23:59:00.000Z");
});

test("preserves the default deadline while it is still within its grace period", () => {
  const defaultDeadline = new Date("2026-11-25T23:59:00.000Z");

  assert.equal(
    initialPeriodDeadline(
      defaultDeadline,
      "2026-11-30",
      new Date("2026-11-26T12:00:00.000Z")
    ),
    defaultDeadline
  );
});
