import { backfillAuditIntervalTotals } from '@/database/audit-interval-totals-backfill';

describe('audit interval backfill range', () => {
  it.each([
    ['2026-02-29', '2026-03-02'],
    ['2026-01-01', 'invalid'],
    ['2026-02-01', '2026-02-01'],
    ['2026-02-01', '2026-01-01'],
  ])('rejects %s to %s before touching any rows', async (from, until) => {
    const transaction = jest.fn();
    await expect(
      backfillAuditIntervalTotals({ transaction } as never, from, until),
    ).rejects.toThrow();
    expect(transaction).not.toHaveBeenCalled();
  });

  it('verifies each UTC day before proceeding to the next batch', async () => {
    const query = jest.fn().mockResolvedValue([{ slot: 1, event_count: '3' }]);
    const expected = {
      interval_start: new Date('2024-02-29T00:15:00Z'),
      event_count: 3,
    };
    const totals = {
      findBy: jest
        .fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ ...expected, event_count: 1 }]),
      create: jest.fn((row) => row),
      insert: jest.fn(),
    };
    const transaction = jest.fn((work) =>
      work({ query, getRepository: () => totals }),
    );
    await expect(
      backfillAuditIntervalTotals(
        { transaction } as never,
        '2024-02-29',
        '2024-03-02',
      ),
    ).rejects.toThrow('2024-02-29');
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(totals.insert).toHaveBeenCalledWith([expected]);
    expect(query).toHaveBeenCalledWith(expect.any(String), [
      new Date('2024-02-29'),
      15,
      new Date('2024-02-29'),
      new Date('2024-03-01'),
    ]);
  });
});
