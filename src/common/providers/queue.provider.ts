import {
  Injectable,
  OnApplicationShutdown,
  OnModuleInit,
} from '@nestjs/common';
import { ConnectionOptions, Queue, QueueEvents } from 'bullmq';

import { logger } from '@/config/logger.config';
import { LC } from '../handlers/lifecycle.handler';

interface QueueEventsProviderOptions {
  queueName: string;
  connection: ConnectionOptions;
  deadLetterQueueName: string;
  deadLetter: (
    data: unknown,
    attemptsMade: number,
  ) => { data: object; jobId?: string };
  retention: {
    removeOnComplete: { age: number };
    removeOnFail: { age: number };
  };
}

@Injectable()
export class QueueEventsProvider
  implements OnModuleInit, OnApplicationShutdown
{
  private readonly queue: Queue;
  private readonly queueEvents: QueueEvents;
  private readonly dlq: Queue;

  private shutdownTriggered = false;

  public constructor(private readonly options: QueueEventsProviderOptions) {
    const { connection, queueName, deadLetterQueueName } = this.options;

    this.queue = new Queue(queueName, { connection });
    this.queueEvents = new QueueEvents(queueName, { connection });

    this.dlq = new Queue(deadLetterQueueName, { connection });
  }

  async onModuleInit(): Promise<void> {
    const { deadLetterQueueName, deadLetter, retention } = this.options;

    this.queue.on('error', () => {
      this.handleRedisFailure('Queue');
    });

    this.queueEvents.on('error', () => {
      this.handleRedisFailure('QueueEvents');
    });

    this.dlq.on('error', () => {
      this.handleRedisFailure('DeadLetterQueue');
    });

    this.queueEvents.on('failed', async ({ jobId }) => {
      // Event IDs, provider errors and job contents can contain private data.
      try {
        const job = await this.queue.getJob(jobId);

        if (!job) return;
        if (job.attemptsMade < (job.opts.attempts ?? 1)) {
          logger.warn('Queue job failed. Awaiting retry.');

          return;
        }

        const failure = deadLetter(job.data, job.attemptsMade);

        await this.dlq.add(deadLetterQueueName, failure.data, {
          jobId: failure.jobId,
          ...retention,
        });
        logger.warn('Terminal queue failure forwarded to dead-letter queue.');
      } catch {
        logger.error('Failed to forward queue failure to dead-letter queue.');
      }
    });

    this.queueEvents.on('stalled', () => {
      logger.warn('Queue job stalled.');
    });

    await this.queueEvents.waitUntilReady();
  }

  private handleRedisFailure(source: string): void {
    if (this.shutdownTriggered) return;
    this.shutdownTriggered = true;
    logger.fatal(`Redis connection lost in ${source}.`);
    LC.shutdown();
  }

  public async onApplicationShutdown(): Promise<void> {
    await Promise.allSettled([
      this.queue.close(),
      this.queueEvents.close(),
      this.dlq.close(),
    ]);
  }
}
