import { Job } from 'bullmq';
import { logger } from '@/config/logger.config';
import { EmailDeadLetterQueueProcessor } from '@/modules/system/email/processors/dlq.processor';
import { emailDeadLetter } from '@/modules/system/email/queues/jobs.types';
jest.mock('@/config/logger.config', () => ({
  logger: { info: jest.fn(), error: jest.fn() },
}));

describe('EmailDeadLetterQueueProcessor', () => {
  const processor = new EmailDeadLetterQueueProcessor();
  const deliveryId = '01234567-89ab-4cde-8fab-0123456789ab';
  const valid = emailDeadLetter({ deliveryId }, 3).data;
  const malformed = emailDeadLetter({}, 3).data;
  beforeEach(() => jest.clearAllMocks());
  it.each([valid, malformed])('logs validated fields only', async (data) => {
    await processor.process({ id: 'private@example.test', data } as Job);
    expect(logger.info).toHaveBeenCalledWith(
      data,
      'Email dead letter received.',
    );
  });
  it.each([
    {},
    {
      originalData: { to: 'private@example.test' },
      meta: { failedReason: '123456', stacktrace: [] },
    },
    { ...valid, stacktrace: ['secret'] },
    { ...valid, reasonCode: 'private@example.test' },
    { ...valid, deliveryId: 'invalid' },
    { ...malformed, deliveryId },
    { ...valid, attemptsMade: -1 },
  ])('rejects unsafe envelopes without logging them', async (data) => {
    await expect(processor.process({ data } as Job)).rejects.toThrow(
      'Malformed email dead-letter job payload.',
    );
    expect(logger.info).not.toHaveBeenCalled();
  });
});
