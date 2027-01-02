import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import { Job } from 'bullmq';

import { logger } from '@/config/logger.config';

import {
  emailDeadLetterPayload,
  EmailDeadLetterPayload,
} from '../queues/jobs.types';
import { EMAIL_DLQ } from '../queues/queue.tokens';

@Injectable()
@Processor(EMAIL_DLQ)
export class EmailDeadLetterQueueProcessor extends WorkerHost {
  public async process(job: Job<EmailDeadLetterPayload>): Promise<void> {
    const payload = emailDeadLetterPayload.safeParse(job?.data);

    if (!payload.success)
      throw new Error('Malformed email dead-letter job payload.');
    logger.info(payload.data, 'Email dead letter received.');
  }

  @OnWorkerEvent('error')
  public onWorkerError(): void {
    logger.error('Email dead-letter worker error.');
  }
}
