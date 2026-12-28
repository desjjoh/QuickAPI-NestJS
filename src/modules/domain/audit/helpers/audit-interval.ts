export const auditIntervalMinutes = 15;
const intervalMilliseconds = auditIntervalMinutes * 60 * 1000;

export function auditIntervalStart(instant: Date): Date {
  return new Date(
    Math.floor(instant.getTime() / intervalMilliseconds) * intervalMilliseconds,
  );
}
