import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';

import { redisConnection } from '@/config/redis.config';

import { postmarkProvider } from './providers/email.provider';
import { EmailQueueProcessor } from './processors/email.processor';
import { EmailService } from './services/email.service';
import { EmailTransportService } from './services/email-transport.service';
import { QueueEventsProvider } from '@/common/providers/queue.provider';
import { EmailDeadLetterQueueProcessor } from './processors/dlq.processor';
import { EmailQueueService } from './queues/queue.service';
import { emailDeadLetter } from './queues/jobs.types';
import { EMAIL_QUEUE, EMAIL_DLQ, EMAIL_RETENTION } from './queues/queue.tokens';
import { env } from '@/config/environment.config';

import { BullBoardModule } from '@bull-board/nestjs';
import { BullMQAdapter } from '@bull-board/api/bullMQAdapter';
import { ExpressAdapter } from '@bull-board/express';
import { TypeOrmModule } from '@nestjs/typeorm';
import { EmailIntentEntity } from './entities/email-intent.entity';
import { EmailIntentRepository } from './repositories/email-intent.repository';
import { EmailOutboxService } from './services/email-outbox.service';
import { EmailOutboxDispatcher } from './services/email-outbox-dispatcher.service';

// Storage cleanup also uses the shared BullMQ connection and dashboard.
const dashboard = env.BULL_BOARD_ENABLED
  ? [
      BullBoardModule.forRoot({
        route: env.BULL_BOARD_ROUTE,
        adapter: ExpressAdapter,
      }),
    ]
  : [];

const emailQueues = env.POSTMARK_ENABLED
  ? [
      BullModule.registerQueue(
        {
          name: EMAIL_QUEUE,
          defaultJobOptions: {
            attempts: 3,
            backoff: {
              type: 'exponential',
              delay: 1000,
            },
            ...EMAIL_RETENTION,
          },
        },
        {
          name: EMAIL_DLQ,
          defaultJobOptions: {
            attempts: 1,
            ...EMAIL_RETENTION,
          },
        },
      ),
      ...(env.BULL_BOARD_ENABLED
        ? [
            BullBoardModule.forFeature(
              {
                name: EMAIL_QUEUE,
                adapter: BullMQAdapter,
              },
              {
                name: EMAIL_DLQ,
                adapter: BullMQAdapter,
              },
            ),
          ]
        : []),
    ]
  : [];

const deliveryProviders = env.POSTMARK_ENABLED
  ? [
      postmarkProvider,
      EmailQueueService,
      EmailQueueProcessor,
      EmailDeadLetterQueueProcessor,

      {
        provide: QueueEventsProvider,
        useFactory: () =>
          new QueueEventsProvider({
            queueName: EMAIL_QUEUE,
            connection: redisConnection,
            deadLetterQueueName: EMAIL_DLQ,
            deadLetter: emailDeadLetter,
            retention: EMAIL_RETENTION,
          }),
      },
    ]
  : [];

@Module({
  imports: [
    ConfigModule,
    TypeOrmModule.forFeature([EmailIntentEntity]),
    BullModule.forRoot({ connection: redisConnection }),
    ...dashboard,
    ...emailQueues,
  ],
  providers: [
    EmailService,
    EmailTransportService,
    EmailIntentRepository,
    EmailOutboxService,
    EmailOutboxDispatcher,
    ...deliveryProviders,
  ],
  exports: [EmailService, EmailOutboxService],
})
export class EmailModule {}
