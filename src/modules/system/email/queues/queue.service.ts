import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import { Queue } from 'bullmq';

import { emailQueuePayload, EmailQueuePayload } from './jobs.types';
import { EMAIL_QUEUE, EMAIL_JOB_SEND, EMAIL_RETENTION } from './queue.tokens';

@Injectable()
export class EmailQueueService {
  public constructor(
    @InjectQueue(EMAIL_QUEUE)
    private readonly emailQueue: Queue<EmailQueuePayload>,
  ) {}

  public async enqueueDelivery(deliveryId: string): Promise<void> {
    if (!emailQueuePayload.safeParse({ deliveryId }).success)
      throw new Error('Malformed email delivery job.');
    const id = `email-${deliveryId}`;
    const existing = await this.emailQueue.getJob(id);

    if (existing) {
      const payload = emailQueuePayload.safeParse(existing.data);

      if (!payload.success || payload.data.deliveryId !== deliveryId)
        throw new Error('Invalid stored email delivery job.');
      const state = await existing.getState();

      if (state === 'failed' || state === 'completed')
        await existing.retry(state, { resetAttemptsMade: true });

      return;
    }

    await this.emailQueue.add(
      EMAIL_JOB_SEND,
      { deliveryId },
      {
        jobId: id,
        attempts: 3,
        backoff: { type: 'exponential', delay: 1000 },
        ...EMAIL_RETENTION,
      },
    );
  }
}
