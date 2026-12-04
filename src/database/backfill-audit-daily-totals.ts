import { parseArgs } from 'node:util';
import { logger } from '@/config/logger.config';
import {
  AuditDailyTotalsBackfillError,
  backfillAuditDailyTotals,
} from './audit-daily-totals-backfill';
import dataSource from './typeorm.datasource';

async function run() {
  const { values } = parseArgs({
    options: { 'source-time-zone': { type: 'string' } },
  });
  const timeZone = values['source-time-zone']?.trim();

  if (!timeZone) {
    throw new AuditDailyTotalsBackfillError(
      'Pass --source-time-zone with the historical audit timestamp time zone.',
    );
  }

  await dataSource.initialize();

  try {
    return await backfillAuditDailyTotals(dataSource, timeZone);
  } finally {
    await dataSource.destroy();
  }
}

void run().then(
  ({ days, events }) =>
    logger.info(
      { days, events },
      `Audit daily totals backfilled and verified. Days: ${days}. Events: ${events}.`,
    ),
  (error: unknown) => {
    const code =
      error !== null && typeof error === 'object' && 'code' in error
        ? String(error.code)
        : undefined;
    const detail =
      error instanceof AuditDailyTotalsBackfillError
        ? error.message
        : undefined;

    logger.error(
      {
        code,
        detail,
        errorType: error instanceof Error ? error.name : 'UnknownError',
      },
      detail
        ? `Audit daily totals backfill failed. ${detail}`
        : 'Audit daily totals backfill failed.',
    );
    process.exitCode = 1;
  },
);
