import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import { Job } from 'bullmq';

import { logger } from '@/config/logger.config';

import { EMAIL_QUEUE } from '../queues/queue.tokens';
import { emailQueuePayload, EmailQueuePayload } from '../queues/jobs.types';
import { EmailOutboxService } from '../services/email-outbox.service';

@Injectable()
@Processor(EMAIL_QUEUE)
export class EmailQueueProcessor extends WorkerHost {
  public constructor(private readonly outbox: EmailOutboxService) {
    super();
  }

  public async process(job: Job<EmailQueuePayload>): Promise<void> {
    const payload = emailQueuePayload.safeParse(job?.data);

    if (!payload.success) throw new Error('Malformed email delivery job.');

    try {
      await this.outbox.deliver(payload.data.deliveryId);
    } catch {
      // BullMQ persists thrown errors in Redis.
      throw new Error('Email delivery failed; durable intent remains pending.');
    }
  }

  @OnWorkerEvent('error')
  public onWorkerError(): void {
    logger.error('Email worker error.');
  }
}
