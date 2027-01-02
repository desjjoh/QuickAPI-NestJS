import type * as postmark from 'postmark';

import { Inject, Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { ConfigurationError } from '@/common/errors/config.error';
import { env } from '@/config/environment.config';
import { POSTMARK_CLIENT } from '../tokens/client.token';
import { EmailJobPayload } from '../queues/jobs.types';

@Injectable()
export class EmailTransportService {
  public constructor(
    @Optional()
    @Inject(POSTMARK_CLIENT)
    private readonly postmarkClient: postmark.ServerClient | undefined,
    private readonly configSvc: ConfigService,
  ) {}

  public async sendCompiledEmail(payload: EmailJobPayload): Promise<void> {
    // Resolving without sending would mark the outbox intent as delivered.
    if (!env.POSTMARK_ENABLED)
      throw new ConfigurationError('Postmark delivery is disabled.');

    if (!this.postmarkClient)
      throw new ConfigurationError('Postmark client is unavailable.');

    const from: string = this.configSvc.getOrThrow<string>(
      'POSTMARK_FROM_EMAIL',
    );

    await this.postmarkClient.sendEmail({
      From: from,
      To: payload.to,
      Subject: payload.subject,
      HtmlBody: payload.htmlBody,
      MessageStream: payload.messageStream,
      Tag: payload.tag,
      Metadata: payload.metadata,
    });
  }
}
