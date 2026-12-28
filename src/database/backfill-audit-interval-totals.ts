import { parseArgs } from 'node:util';
import { logger } from '@/config/logger.config';
import {
  AuditIntervalTotalsBackfillError,
  backfillAuditIntervalTotals,
} from './audit-interval-totals-backfill';
import dataSource from './typeorm.datasource';

async function run() {
  const { values } = parseArgs({
    options: { from: { type: 'string' }, until: { type: 'string' } },
  });
  const { from, until } = values;

  if (!from || !until) {
    throw new AuditIntervalTotalsBackfillError(
      'Pass --from and --until (exclusive) as UTC dates in YYYY-MM-DD format.',
    );
  }

  await dataSource.initialize();

  try {
    return await backfillAuditIntervalTotals(dataSource, from, until);
  } finally {
    await dataSource.destroy();
  }
}

void run().then(
  ({ intervals, events }) =>
    logger.info(
      { intervals, events },
      `Audit interval totals backfilled and verified. Intervals: ${intervals}. Events: ${events}.`,
    ),
  (error: unknown) => {
    const code =
      error !== null && typeof error === 'object' && 'code' in error
        ? String(error.code)
        : undefined;
    const detail =
      error instanceof AuditIntervalTotalsBackfillError
        ? error.message
        : undefined;

    logger.error(
      {
        code,
        detail,
        errorType: error instanceof Error ? error.name : 'UnknownError',
      },
      detail
        ? `Audit interval totals backfill failed. ${detail}`
        : 'Audit interval totals backfill failed.',
    );
    process.exitCode = 1;
  },
);
