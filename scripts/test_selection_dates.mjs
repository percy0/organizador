import assert from "node:assert/strict";
import test from "node:test";

import {
  acceptedSelectionProposalRound,
  displayedFinalDates,
  isFinalSelectionDate,
  isVoteDateAllowed,
  selectionProposalOutcome
} from "../public/scripts/selection-dates.mjs";

test("an approved proposal is shown as final before its timestamp snapshot arrives", () => {
  const proposedDates = ["2026-11-28", "2026-11-30"];
  const round = {
    acceptedProposalId: "proposal-1",
    candidateDates: ["2026-11-27", "2026-11-29"],
    selectedDates: proposedDates
  };

  assert.equal(displayedFinalDates(round), proposedDates);
});

test("a round without a finalized selection continues to show automatic candidates", () => {
  const candidates = ["2026-11-27", "2026-11-29"];

  assert.equal(displayedFinalDates({ candidateDates: candidates, selectedDates: [] }), candidates);
});

test("legacy finalized selections continue to take precedence over candidates", () => {
  const selectedDates = ["2026-11-28"];

  assert.equal(displayedFinalDates({
    candidateDates: ["2026-11-27"],
    selectedDates,
    selectionFinalizedAt: { toDate() {} }
  }), selectedDates);
});

test("accepted proposal dates are final before the server timestamp arrives", () => {
  const round = {
    acceptedProposalId: "proposal-2",
    candidateDates: ["2026-11-27"],
    selectedDates: ["2026-11-28"]
  };

  assert.equal(isFinalSelectionDate(round, "2026-11-28"), true);
  assert.equal(isFinalSelectionDate(round, "2026-11-27"), false);
});

test("an accepted proposal immediately replaces the calendar's final dates", () => {
  const updatedRound = acceptedSelectionProposalRound({
    selectedDates: ["2026-11-27"],
    candidateDates: ["2026-11-27"],
    pendingProposalId: "proposal-2"
  }, {
    id: "proposal-2",
    selected: ["2026-11-28"],
    moderatorUid: "moderator-1",
    reason: "Cambio de plan"
  });

  assert.deepEqual(displayedFinalDates(updatedRound), ["2026-11-28"]);
  assert.equal(updatedRound.pendingProposalId, null);
});

test("past dates stay locked even if their stored expiry is stale", () => {
  const round = {
    dateVotingExpiresAt: {
      "2026-11-26": new Date("2026-12-01T00:00:00.000Z")
    }
  };

  assert.equal(isVoteDateAllowed(
    "2026-11-26",
    round,
    new Date("2026-11-27T12:00:00.000Z")
  ), false);
});

test("a moderator can explicitly unlock a past date", () => {
  const round = {
    unlockedPastDates: ["2026-11-26"],
    dateVotingExpiresAt: {
      "2026-11-26": new Date("2026-11-25T00:00:00.000Z")
    }
  };

  assert.equal(isVoteDateAllowed(
    "2026-11-26",
    round,
    new Date("2026-11-27T12:00:00.000Z")
  ), true);
});

test("the current date remains votable until its expiry", () => {
  const round = {
    dateVotingExpiresAt: {
      "2026-11-27": new Date("2026-11-28T00:00:00.000Z")
    }
  };

  assert.equal(isVoteDateAllowed(
    "2026-11-27",
    round,
    new Date("2026-11-27T12:00:00.000Z")
  ), true);
});

test("a majority proposal is applied after all eligible members approve", () => {
  assert.equal(selectionProposalOutcome("majority", ["a", "b"], [], 2), "approved");
});

test("a majority proposal is rejected after all members vote against it", () => {
  assert.equal(selectionProposalOutcome("majority", ["a"], ["b"], 2), "rejected");
});

test("a unanimous proposal cannot be applied with a single rejection", () => {
  assert.equal(selectionProposalOutcome("unanimous", ["a"], ["b"], 2), "rejected");
});

test("a proposal stays pending while its result can still change", () => {
  assert.equal(selectionProposalOutcome("majority", ["a"], [], 3), "pending");
});
