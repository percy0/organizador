export function initialPeriodDeadline(defaultDeadline, periodEndDate, now = new Date()) {
  if (defaultDeadline.getTime() + 24 * 60 * 60 * 1000 >= now.getTime()) {
    return defaultDeadline;
  }

  const [year, month, day] = periodEndDate.split("-").map(Number);
  const periodEnd = new Date(Date.UTC(year, month - 1, day, 23, 59));
  return periodEnd > now ? periodEnd : defaultDeadline;
}
