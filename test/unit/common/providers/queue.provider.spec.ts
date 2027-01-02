const queueInstances: MockQueue[] = [];
const eventInstances: MockQueueEvents[] = [];
class MockQueue {
  public name: string;
  public on = jest.fn();
  public add = jest.fn().mockResolvedValue(undefined);
  public getJob = jest.fn();
  public close = jest.fn().mockResolvedValue(undefined);
  constructor(name: string) {
    this.name = name;
    queueInstances.push(this);
  }
}
class MockQueueEvents {
  public handlers = new Map<string, (...args: unknown[]) => unknown>();
  public on = jest.fn(
    (event: string, handler: (...args: unknown[]) => unknown) => {
      this.handlers.set(event, handler);
    },
  );
  public waitUntilReady = jest.fn().mockResolvedValue(undefined);
  public close = jest.fn().mockResolvedValue(undefined);
  constructor() {
    eventInstances.push(this);
  }
}
jest.mock('bullmq', () => ({ Queue: MockQueue, QueueEvents: MockQueueEvents }));

import { QueueEventsProvider } from '@/common/providers/queue.provider';

import { logger } from '@/config/logger.config';
import { LC } from '@/common/handlers/lifecycle.handler';
import { emailDeadLetter } from '@/modules/system/email/queues/jobs.types';
import { EMAIL_RETENTION } from '@/modules/system/email/queues/queue.tokens';

jest.mock('@/config/logger.config', () => ({
  logger: { error: jest.fn(), warn: jest.fn(), fatal: jest.fn() },
}));
jest.mock('@/common/handlers/lifecycle.handler', () => ({
  LC: { shutdown: jest.fn() },
}));

describe('QueueEventsProvider email retry and DLQ routing', () => {
  const deliveryId = 'b911cab4-3a81-41ba-8fbb-dba1883acc17';
  const secret = 'person@example.test code=OTP_SECRET';
  const event = { jobId: secret, failedReason: secret };
  const job = {
    data: { deliveryId },
    opts: { attempts: 3 },
    attemptsMade: 3,
    stacktrace: [secret],
    id: secret,
  };
  let provider: QueueEventsProvider;
  const failed = () => eventInstances[0].handlers.get('failed')!(event);
  beforeEach(async () => {
    jest.clearAllMocks();
    queueInstances.length = 0;
    eventInstances.length = 0;
    provider = new QueueEventsProvider({
      queueName: 'email-queue',
      connection: {},
      deadLetterQueueName: 'email-dlq',
      deadLetter: emailDeadLetter,
      retention: EMAIL_RETENTION,
    });
    await provider.onModuleInit();
  });
  afterEach(() => {
    for (const fn of [
      logger.error,
      logger.warn,
      logger.fatal,
      queueInstances[1].add,
    ])
      expect(JSON.stringify((fn as jest.Mock).mock.calls)).not.toMatch(
        /person@example|OTP_SECRET/,
      );
  });
  it('waits for exhaustion and deduplicates validated delivery failures', async () => {
    const [source, dlq] = queueInstances;
    source.getJob
      .mockResolvedValueOnce({ ...job, attemptsMade: 2 })
      .mockResolvedValue(job);
    await failed();
    expect(dlq.add).not.toHaveBeenCalled();
    await failed();
    await failed();
    expect(dlq.add).toHaveBeenCalledTimes(2);
    for (const call of dlq.add.mock.calls)
      expect(call).toEqual([
        'email-dlq',
        {
          deliveryId,
          reasonCode: 'EMAIL_DELIVERY_FAILED',
          attemptsMade: 3,
          timestamp: expect.any(Number),
        },
        {
          jobId: `dead-letter-email-${deliveryId}`,
          removeOnComplete: { age: 86400 },
          removeOnFail: { age: 86400 },
        },
      ]);
  });
  it('never forwards legacy or mixed payloads, raw IDs or exceptions', async () => {
    const [source, dlq] = queueInstances;
    source.getJob.mockResolvedValue({
      ...job,
      data: { deliveryId, htmlBody: secret },
    });
    await failed();
    expect(dlq.add).toHaveBeenCalledWith(
      'email-dlq',
      {
        reasonCode: 'MALFORMED_EMAIL_JOB',
        attemptsMade: 3,
        timestamp: expect.any(Number),
      },
      { jobId: undefined, ...EMAIL_RETENTION },
    );
  });
  it('sanitizes forwarding, stall and Redis failures and shuts down once', async () => {
    queueInstances[0].getJob.mockResolvedValue(job);
    queueInstances[1].add.mockRejectedValue(new Error(secret));
    await failed();
    expect(logger.error).toHaveBeenCalled();
    eventInstances[0].handlers.get('stalled')!(event);
    eventInstances[0].handlers.get('error')!(new Error(secret));
    eventInstances[0].handlers.get('error')!(new Error(secret));
    expect(LC.shutdown).toHaveBeenCalledTimes(1);
  });
  it('ignores expired jobs and closes clients safely', async () => {
    await failed();
    expect(queueInstances[1].add).not.toHaveBeenCalled();
    await provider.onApplicationShutdown();
    for (const queue of queueInstances)
      expect(queue.close).toHaveBeenCalledTimes(1);
    expect(eventInstances[0].close).toHaveBeenCalled();
  });
});
