import { getQueueToken } from '@nestjs/bullmq';
import { ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import type { Job } from 'bullmq';
import type { EmailQueuePayload } from '@/modules/system/email/queues/jobs.types';
import { ServerClient } from 'postmark';

import { EmailQueueProcessor } from '@/modules/system/email/processors/email.processor';
import { EmailDeadLetterQueueProcessor } from '@/modules/system/email/processors/dlq.processor';
import { EmailQueueService } from '@/modules/system/email/queues/queue.service';
import { EmailService } from '@/modules/system/email/services/email.service';
import { RegistrationSuccessTemplate } from '@/modules/system/email/templates/registration-success.template';
import { QueueEventsProvider } from '@/common/providers/queue.provider';
import { EmailModule } from '@/modules/system/email/email.module';
import { EmailIntentEntity } from '@/modules/system/email/entities/email-intent.entity';
import {
  EMAIL_DLQ,
  EMAIL_QUEUE,
} from '@/modules/system/email/queues/queue.tokens';
import { EmailIntentRepository } from '@/modules/system/email/repositories/email-intent.repository';
import { EmailOutboxService } from '@/modules/system/email/services/email-outbox.service';
import { EmailTransportService } from '@/modules/system/email/services/email-transport.service';
import { POSTMARK_CLIENT } from '@/modules/system/email/tokens/client.token';

jest.mock('postmark', () => ({ ServerClient: jest.fn() }));

describe('EmailModule with Postmark disabled', () => {
  it.each([undefined, 'inherited-token'])(
    'omits the client and preserves pending delivery with token %s',
    async (token) => {
      const payload = {
        to: 'recipient@example.test',
        subject: 'Verify',
        htmlBody: '<p>Verify</p>',
        messageStream: 'outbound',
      };
      const config = {
        get: jest.fn().mockReturnValue(token),
        getOrThrow: jest.fn(),
      };
      const repository = {
        manager: {
          transaction: jest.fn(),
          update: jest.fn(),
          delete: jest.fn(),
        },
        findForDelivery: jest.fn(),
        findDue: jest.fn(),
      };

      const moduleRef = await Test.createTestingModule({
        imports: [EmailModule],
      })
        .overrideProvider(ConfigService)
        .useValue(config)
        .overrideProvider(getRepositoryToken(EmailIntentEntity))
        .useValue({})
        .overrideProvider(EmailIntentRepository)
        .useValue(repository)
        .compile();

      try {
        for (const provider of [
          POSTMARK_CLIENT,
          getQueueToken(EMAIL_QUEUE),
          getQueueToken(EMAIL_DLQ),
          QueueEventsProvider,
          EmailQueueService,
          EmailQueueProcessor,
          EmailDeadLetterQueueProcessor,
        ])
          expect(() => moduleRef.get(provider)).toThrow();
        expect(ServerClient).not.toHaveBeenCalled();
        expect(config.get).not.toHaveBeenCalledWith('POSTMARK_SERVER_TOKEN');

        await expect(
          moduleRef.get(EmailTransportService).sendCompiledEmail(payload),
        ).rejects.toThrow('Postmark delivery is disabled.');
        const outbox = moduleRef.get(EmailOutboxService);

        await expect(
          moduleRef.get(EmailService).sendEmail({
            to: payload.to,
            template: RegistrationSuccessTemplate,
            model: { firstName: 'Test' },
          }),
        ).rejects.toBeInstanceOf(ServiceUnavailableException);
        expect(config.get).not.toHaveBeenCalledWith('POSTMARK_MESSAGE_STREAM');
        await expect(outbox.storeIntent(payload)).rejects.toBeInstanceOf(
          ServiceUnavailableException,
        );
        await expect(outbox.deliver('delivery-id')).rejects.toBeInstanceOf(
          ServiceUnavailableException,
        );
        await outbox.dispatch();

        expect(repository.manager.transaction).not.toHaveBeenCalled();
        expect(repository.findForDelivery).not.toHaveBeenCalled();
        expect(repository.findDue).not.toHaveBeenCalled();
        expect(repository.manager.update).toHaveBeenCalledTimes(1);
        expect(repository.manager.update).toHaveBeenCalledWith(
          EmailIntentEntity,
          expect.objectContaining({ state: 'pending' }),
          { state: 'expired', ciphertext: null },
        );
        expect(repository.manager.delete).toHaveBeenCalledTimes(1);
        expect(config.getOrThrow).not.toHaveBeenCalled();
      } finally {
        await moduleRef.close();
      }
    },
  );
});

describe('Email lifecycle with explicit test adapters', () => {
  it('renders, encrypts, dispatches, retries and erases without Postmark or Redis', async () => {
    let intent: EmailIntentEntity;
    const manager = {
      insert: jest.fn(
        (_entity: typeof EmailIntentEntity, row: EmailIntentEntity) => {
          intent = row;
        },
      ),
      update: jest.fn(
        (
          _entity: typeof EmailIntentEntity,
          where: Partial<EmailIntentEntity>,
          changes: Partial<EmailIntentEntity>,
        ) => {
          if (where.delivery_id === intent.delivery_id)
            Object.assign(intent, changes);
        },
      ),
      delete: jest.fn(),
      transaction: jest.fn(),
    };
    manager.transaction.mockImplementation(async (work) => work(manager));
    const queue = { enqueueDelivery: jest.fn() };
    const transport = {
      sendCompiledEmail: jest
        .fn()
        .mockRejectedValueOnce(new Error('temporary failure'))
        .mockResolvedValue(undefined),
    };

    const moduleRef = await Test.createTestingModule({
      providers: [
        EmailService,
        EmailOutboxService,
        EmailQueueProcessor,
        { provide: ConfigService, useValue: { get: () => 'outbound' } },
        {
          provide: EmailIntentRepository,
          useValue: {
            manager,
            findDue: () => [intent],
            findForDelivery: () => intent,
          },
        },
        { provide: EmailQueueService, useValue: queue },
        { provide: EmailTransportService, useValue: transport },
      ],
    }).compile();

    try {
      await moduleRef.get(EmailService).sendEmail({
        to: 'recipient@example.test',
        template: RegistrationSuccessTemplate,
        model: { firstName: 'MockRecipient' },
      });
      const stored = manager.insert.mock.calls[0][1];
      const ciphertext = stored.ciphertext;

      expect(ciphertext).toEqual(expect.any(String));
      expect(ciphertext).not.toContain('MockRecipient');
      await moduleRef.get(EmailOutboxService).dispatch();
      expect(queue.enqueueDelivery).toHaveBeenCalledWith(stored.delivery_id);

      const worker = moduleRef.get(EmailQueueProcessor);
      const job = {
        data: { deliveryId: stored.delivery_id },
      } as Job<EmailQueuePayload>;

      await expect(worker.process(job)).rejects.toThrow(
        'durable intent remains pending',
      );
      expect(stored).toMatchObject({ state: 'pending', ciphertext });
      await worker.process(job);
      expect(stored).toMatchObject({ state: 'delivered', ciphertext: null });
      await worker.process(job);
      expect(transport.sendCompiledEmail).toHaveBeenCalledTimes(2);
      expect(transport.sendCompiledEmail).toHaveBeenCalledWith(
        expect.objectContaining({
          htmlBody: expect.stringContaining('MockRecipient'),
          metadata: expect.objectContaining({ deliveryId: stored.delivery_id }),
        }),
      );
      expect(ServerClient).not.toHaveBeenCalled();
    } finally {
      await moduleRef.close();
    }
  });
});
