import { z } from 'zod';

export type EmailJobPayload = {
  to: string;
  subject: string;
  htmlBody: string;
  messageStream: string;
  tag?: string;
  metadata?: Record<string, string>;
};

// BullMQ delivery jobs carry only the durable outbox identifier.
export const emailQueuePayload = z.strictObject({ deliveryId: z.uuid() });
export type EmailQueuePayload = z.infer<typeof emailQueuePayload>;

const failure = {
  attemptsMade: z.int().nonnegative(),
  timestamp: z.int().nonnegative(),
};

export const emailDeadLetterPayload = z.discriminatedUnion('reasonCode', [
  emailQueuePayload.extend({
    ...failure,
    reasonCode: z.literal('EMAIL_DELIVERY_FAILED'),
  }),
  z.strictObject({
    ...failure,
    reasonCode: z.literal('MALFORMED_EMAIL_JOB'),
  }),
]);
export type EmailDeadLetterPayload = z.infer<typeof emailDeadLetterPayload>;

export function emailDeadLetter(data: unknown, attemptsMade: number) {
  const payload = emailQueuePayload.safeParse(data);
  const timestamp = Date.now();
  const record: EmailDeadLetterPayload = payload.success
    ? {
        deliveryId: payload.data.deliveryId,
        reasonCode: 'EMAIL_DELIVERY_FAILED',
        attemptsMade,
        timestamp,
      }
    : { reasonCode: 'MALFORMED_EMAIL_JOB', attemptsMade, timestamp };

  return {
    data: emailDeadLetterPayload.parse(record),
    jobId: payload.success
      ? `dead-letter-email-${payload.data.deliveryId}`
      : undefined,
  };
}
