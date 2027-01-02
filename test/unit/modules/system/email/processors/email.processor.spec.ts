import { Job } from 'bullmq';
import { EmailQueueProcessor } from '@/modules/system/email/processors/email.processor';

describe('EmailQueueProcessor', () => {
  const deliveryId = '01234567-89ab-4cde-8fab-0123456789ab';
  const legacy = {
    to: 'person@example.test',
    subject: 'Verify',
    htmlBody: '123456',
    messageStream: 'outbound',
  };
  it('resolves the ID and replaces provider errors before BullMQ persists them', async () => {
    const deliver = jest
      .fn()
      .mockRejectedValue(new Error('person@example.test code=123456'));
    const processor = new EmailQueueProcessor({ deliver } as never);
    await expect(
      processor.process({ data: { deliveryId } } as Job),
    ).rejects.toThrow('Email delivery failed; durable intent remains pending.');
    expect(deliver).toHaveBeenCalledWith(deliveryId);
  });
  it.each([
    legacy,
    { deliveryId, ...legacy },
    { deliveryId, metadata: {} },
    { deliveryId: 'invalid' },
    null,
    'invalid',
  ])(
    'rejects malformed or payload-bearing jobs before delivery',
    async (data) => {
      const deliver = jest.fn();
      const processor = new EmailQueueProcessor({ deliver } as never);
      await expect(processor.process({ data } as Job)).rejects.toThrow(
        'Malformed email delivery job.',
      );
      expect(deliver).not.toHaveBeenCalled();
    },
  );
});
