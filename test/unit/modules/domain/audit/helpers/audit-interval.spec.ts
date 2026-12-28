import { auditIntervalStart } from '@/modules/domain/audit/helpers/audit-interval';

describe('UTC audit intervals', () => {
  it.each([
    ['00:00:00.000', '00:00'],
    ['00:14:59.999', '00:00'],
    ['00:15:00.000', '00:15'],
    ['00:29:59.999', '00:15'],
    ['00:30:00.000', '00:30'],
    ['00:44:59.999', '00:30'],
    ['00:45:00.000', '00:45'],
    ['23:59:59.999', '23:45'],
  ])('groups %s into %s', (time, start) => {
    const instant = new Date(`2026-12-01T${time}Z`);
    expect(auditIntervalStart(instant)).toEqual(
      new Date(`2026-12-01T${start}:00Z`),
    );
    expect(instant.toISOString()).toBe(`2026-12-01T${time}Z`);
  });
});
