import { AuditRedactionService } from '@/modules/domain/audit/services/audit-redaction.service';

describe(AuditRedactionService.name, () => {
  const secrets = {
    password: 'password-value',
    refresh: 'refresh-value',
    token: 'token-value',
    token_hash: 'token-hash-value',
    mfa_code_hash: 'mfa-hash-value',
    verification_code: 'verification-value',
    resetCode: 'reset-value',
    authorization: 'Bearer bearer-value',
    cookie: 'session=cookie-value',
    encryption_secret: 'crypto-value',
    postmark_server_token: 'postmark-value',
    r2_secret_access_key: 'r2-value',
  };

  it('allowlists metadata and excludes request bodies, headers, errors, and credentials', () => {
    const service = new AuditRedactionService();
    const metadata = service.redactMetadata({
      request_id: 'request-1',
      reason_code: 'policy_enforcement',
      ip: '203.0.113.42',
      user_agent: 'private browser fingerprint',
      body: { email: 'body@example.test', password: 'body-password' },
      headers: {
        authorization: 'Bearer metadata-token',
        cookie: 'private-cookie',
      },
      exception: new Error('metadata exception'),
      registration_token_metadata: { password: 'registration-password-hash' },
      ...secrets,
    });
    const serialized = JSON.stringify(metadata);

    expect(metadata).toMatchObject({
      request_id: 'request-1',
      reason_code: 'policy_enforcement',
      ip: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
      user_agent: '[CHANGED]',
    });
    expect(serialized).not.toMatch(
      /203\.0\.113\.42|browser fingerprint|body@example|body-password|metadata-token|private-cookie|metadata exception|registration-password/,
    );
    for (const value of Object.values(secrets))
      expect(serialized).not.toContain(value);
  });

  it('serializes only a safe error type', () => {
    const service = new AuditRedactionService();
    const error = Object.assign(new Error('Bearer serialized-error-token'), {
      password: 'error-password',
      response: { body: 'raw-error-body' },
    });
    const serialized = JSON.stringify(service.serializeError(error));

    expect(JSON.parse(serialized)).toEqual({
      type: 'Error',
      message: '[REDACTED]',
    });
    expect(serialized).not.toMatch(
      /serialized-error-token|error-password|raw-error-body|stack/,
    );
  });

  it('bounds metadata and normalizes session IDs without serializing related objects', () => {
    const service = new AuditRedactionService({ maxArrayLength: 2 });
    expect(
      service.redactMetadata({
        session_ids: [{ id: 'b', password: 'private' }, 'a', 'b', 'c'],
        reason: { password: 'private' },
      }),
    ).toEqual({ session_ids: ['a', 'b', '[TRUNCATED]'], reason: '[OBJECT]' });
    expect(
      new AuditRedactionService({ maxBytes: 10 }).redactMetadata({
        reason: 'oversized',
      }),
    ).toEqual({ truncated: '[TRUNCATED]' });
  });
});
