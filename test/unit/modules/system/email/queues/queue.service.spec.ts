import { EmailQueueService } from '@/modules/system/email/queues/queue.service';
import { EMAIL_JOB_SEND } from '@/modules/system/email/queues/queue.tokens';

describe('EmailQueueService durable delivery', () => {
  const deliveryId = '01234567-89ab-4cde-8fab-0123456789ab';
  const queue = { getJob: jest.fn(), add: jest.fn() };
  const service = new EmailQueueService(queue as never);
  beforeEach(() => jest.resetAllMocks());

  it('rejects invalid identifiers before accessing Redis', async () => {
    await expect(
      service.enqueueDelivery('private@example.test'),
    ).rejects.toThrow('Malformed email delivery job.');
    expect(queue.getJob).not.toHaveBeenCalled();
    expect(queue.add).not.toHaveBeenCalled();
  });

  it.each([
    { deliveryId, to: 'private@example.test' },
    { deliveryId: '22222222-2222-4222-8222-222222222222' },
  ])(
    'refuses to retry stored data outside the requested delivery',
    async (data) => {
      const retry = jest.fn();
      queue.getJob.mockResolvedValue({
        data,
        getState: async () => 'failed',
        retry,
      });
      await expect(service.enqueueDelivery(deliveryId)).rejects.toThrow(
        'Invalid stored email delivery job.',
      );
      expect(retry).not.toHaveBeenCalled();
    },
  );

  it('queues only the stable ID with bounded Redis retention', async () => {
    await service.enqueueDelivery(deliveryId);
    expect(queue.add).toHaveBeenCalledWith(
      EMAIL_JOB_SEND,
      { deliveryId },
      expect.objectContaining({
        jobId: `email-${deliveryId}`,
        removeOnComplete: { age: 86400 },
        removeOnFail: { age: 86400 },
      }),
    );
  });

  it.each(['active', 'waiting', 'delayed'])(
    'does not duplicate %s jobs',
    async (state) => {
      const retry = jest.fn();
      queue.getJob.mockResolvedValue({
        data: { deliveryId },
        getState: async () => state,
        retry,
      });
      await service.enqueueDelivery(deliveryId);
      expect(queue.add).not.toHaveBeenCalled();
      expect(retry).not.toHaveBeenCalled();
    },
  );

  it.each(['failed', 'completed'])(
    'retries %s jobs using their original identifier',
    async (state) => {
      const retry = jest.fn();
      queue.getJob.mockResolvedValue({
        data: { deliveryId },
        getState: async () => state,
        retry,
      });
      await service.enqueueDelivery(deliveryId);
      expect(retry).toHaveBeenCalledWith(state, { resetAttemptsMade: true });
      expect(queue.add).not.toHaveBeenCalled();
    },
  );
});
