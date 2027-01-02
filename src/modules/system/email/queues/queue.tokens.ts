export const EMAIL_QUEUE = 'email-queue';
export const EMAIL_DLQ = 'email-dlq';

export const EMAIL_JOB_SEND = 'send-email';
export const EMAIL_DLQ_JOB = 'email-dead-letter';

export const EMAIL_RETENTION = {
  removeOnComplete: { age: 86400 },
  removeOnFail: { age: 86400 },
};
