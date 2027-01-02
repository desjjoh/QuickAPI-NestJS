import { Injectable, Optional } from '@nestjs/common';
import { createHash } from 'node:crypto';
export type AuditValue =
  | null
  | boolean
  | number
  | string
  | AuditValue[]
  | { [key: string]: AuditValue };

const METADATA_FIELDS = [
  'request_id',
  'correlation_id',
  'operation_id',
  'actor_role',
  'actor_label',
  'subject_label',
  'reason',
  'reason_code',
  'client_application',
  'job_name',
  'route',
  'method',
  'status',
  'status_code',
  'session_ids',
  'ip',
  'ip_address',
  'user_agent',
] as const;

const SECRET_KEY =
  /(?:password|passwd|refresh|token|secret|credential|api[_-]?key|private[_-]?key|signing[_-]?key|encryption[_-]?key|mfa|verification|reset|recovery|authorization|cookie|postmark|r2|csrf|code(?:[_-]?hash)?)/i;
const OMITTED = '[REDACTED]';
const CHANGED = '[CHANGED]';
const TRUNCATED = '[TRUNCATED]';

const SAFE_ERROR_TYPE = /^(?:Error|[A-Za-z][A-Za-z0-9]*(?:Error|Exception))$/;

export interface AuditRedactionOptions {
  readonly maxArrayLength?: number;
  readonly maxStringLength?: number;
  readonly maxBytes?: number;
}

export interface AuditDiff {
  readonly before: AuditValue;
  readonly after: AuditValue;
  readonly changes: AuditValue;
}

@Injectable()
export class AuditRedactionService {
  private readonly limits: Required<AuditRedactionOptions>;

  public constructor(@Optional() options: AuditRedactionOptions = {}) {
    this.limits = {
      maxArrayLength: options.maxArrayLength ?? 50,
      maxStringLength: options.maxStringLength ?? 1024,
      maxBytes: options.maxBytes ?? 16_384,
    };
  }

  /** Metadata is untyped input and always uses an explicit allowlist. */
  public redactMetadata(metadata: unknown): AuditValue {
    if (!metadata || typeof metadata !== 'object') return {};
    const result: Record<string, AuditValue> = {};

    for (const key of METADATA_FIELDS) {
      if (!Object.hasOwn(metadata, key)) continue;
      const value = (metadata as Record<string, unknown>)[key];

      switch (key) {
        case 'ip':
        case 'ip_address':
          result[key] = this.hash(value);
          break;
        case 'user_agent':
          result[key] = CHANGED;
          break;
        case 'session_ids':
          result[key] = this.relationIds(value);
          break;
        default:
          result[key] = this.scalar(value);
      }
    }

    return this.fit(result);
  }

  /** Never serializes an exception object, its stack, cause, or arbitrary fields. */
  public serializeError(error: unknown): AuditValue {
    if (!(error instanceof Error)) return { type: 'UnknownError' };
    const type = error.name || 'Error';

    return {
      type:
        SAFE_ERROR_TYPE.test(type) && !SECRET_KEY.test(type)
          ? this.safeString(type)
          : 'UnknownError',
      message: OMITTED,
    };
  }

  private relationIds(value: unknown): AuditValue[] {
    if (!Array.isArray(value)) return [];

    const ids: string[] = [];
    const unique = new Set<string>();

    for (const item of value) {
      const candidate =
        typeof item === 'string'
          ? item
          : item !== null && typeof item === 'object' && 'id' in item
            ? (item as { id?: unknown }).id
            : undefined;

      if (typeof candidate !== 'string' || candidate.trim().length === 0)
        continue;
      const id = this.safeString(candidate);

      if (!unique.has(id)) {
        unique.add(id);
        ids.push(id);
      }
    }

    ids.sort();
    if (ids.length <= this.limits.maxArrayLength) return ids;

    return [...ids.slice(0, this.limits.maxArrayLength), TRUNCATED];
  }

  private scalar(value: unknown): AuditValue {
    if (value === null || typeof value === 'boolean') return value;
    if (typeof value === 'number')
      return Number.isFinite(value) ? value : String(value);
    if (typeof value === 'string') return this.safeString(value);
    if (value instanceof Date)
      return Number.isNaN(value.getTime())
        ? 'Invalid Date'
        : value.toISOString();
    // Raw bytes and relations/embedded objects require an explicit nested tree.
    if (Buffer.isBuffer(value) || ArrayBuffer.isView(value)) return '[BINARY]';

    return '[OBJECT]';
  }

  private safeString(value: string): string {
    return value.length <= this.limits.maxStringLength
      ? value
      : `${value.slice(0, this.limits.maxStringLength)}${TRUNCATED}`;
  }

  private hash(value: unknown): string {
    if (typeof value !== 'string' || value.length === 0) return CHANGED;

    return `sha256:${createHash('sha256').update(value).digest('hex')}`;
  }

  private fit(value: AuditValue): AuditValue {
    return Buffer.byteLength(JSON.stringify(value)) <= this.limits.maxBytes
      ? value
      : { truncated: TRUNCATED };
  }
}
