export function displayedFinalDates(round) {
  const selectedDates = round?.selectedDates;
  return (round?.acceptedProposalId || round?.selectionFinalizedAt)
    && Array.isArray(selectedDates)
    && selectedDates.length
    ? selectedDates
    : round?.candidateDates;
}

export function isFinalSelectionDate(round, date) {
  return Boolean(
    (round?.acceptedProposalId || round?.selectionFinalizedAt)
    && Array.isArray(round?.selectedDates)
    && round.selectedDates.includes(date)
  );
}

export function acceptedSelectionProposalRound(round, proposal) {
  return {
    ...round,
    selectedDates: proposal.selected,
    selectionFinalizedBy: proposal.moderatorUid,
    selectionReason: proposal.reason,
    acceptedProposalId: proposal.id,
    pendingProposalId: null,
    selectionNoticeSentAt: null
  };
}

export function isVoteDateAllowed(date, round, now = new Date()) {
  if (!round || typeof date !== "string") return false;
  if (Array.isArray(round.unlockedPastDates) && round.unlockedPastDates.includes(date)) {
    return true;
  }
  if (date < now.toISOString().slice(0, 10)) return false;

  const expiry = round.dateVotingExpiresAt?.[date];
  const expiryTime = expiry?.toDate
    ? expiry.toDate().getTime()
    : expiry instanceof Date ? expiry.getTime() : NaN;
  return Number.isFinite(expiryTime) && now.getTime() < expiryTime;
}

export function selectionProposalOutcome(votingMode, yesVotes, noVotes, eligibleCount) {
  const yesCount = Array.isArray(yesVotes) ? yesVotes.length : 0;
  const noCount = Array.isArray(noVotes) ? noVotes.length : 0;
  const votesCast = yesCount + noCount;
  const eligible = Math.max(0, Number(eligibleCount) || 0);

  if (votingMode === "unanimous") {
    if (noCount > 0) return "rejected";
    return eligible > 0 && votesCast >= eligible && yesCount === eligible
      ? "approved"
      : "pending";
  }

  if (votesCast >= eligible) return yesCount > noCount ? "approved" : "rejected";
  const remainingVotes = Math.max(0, eligible - votesCast);
  return yesCount + remainingVotes <= noCount ? "rejected" : "pending";
}
