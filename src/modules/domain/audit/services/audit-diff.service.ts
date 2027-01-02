import { Injectable } from '@nestjs/common';
import { isDeepStrictEqual } from 'node:util';

import type { AuditDiff, AuditValue } from './audit-redaction.service';
import {
  AuditSnapshotBuilder,
  REDACTED,
  type Snapshot,
} from './audit-serializer.service';

function isRecord(value: AuditValue | undefined): value is Snapshot {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

@Injectable()
export class AuditDiffService extends AuditSnapshotBuilder {
  public diff(before: object | null, after: object | null): AuditDiff {
    return this.captureBefore(before)(after);
  }

  /** Capture before an in-place mutation without exposing the raw snapshot. */
  public captureBefore(
    before: object | null,
  ): (after: object | null) => AuditDiff {
    const left = before === null ? {} : this.capture(before);

    return (after) => {
      const right = after === null ? {} : this.capture(after);
      const changes = this.compare(left, right);

      return {
        before: this.redactRecord(left),
        after: this.redactRecord(right),
        changes,
      };
    };
  }

  private compare(before: Snapshot, after: Snapshot): Snapshot {
    const changes: Snapshot = Object.create(null);
    const keys = new Set([...Object.keys(before), ...Object.keys(after)]);

    for (const key of keys) {
      const left = Object.hasOwn(before, key) ? before[key] : undefined;
      const right = Object.hasOwn(after, key) ? after[key] : undefined;

      if (isDeepStrictEqual(left, right)) continue;

      if (this.isExcluded(before, key) || this.isExcluded(after, key)) {
        changes[key] = {
          before: left === undefined ? null : REDACTED,
          after: right === undefined ? null : REDACTED,
        };
      } else if (isRecord(left) && isRecord(right)) {
        changes[key] = this.compare(left, right);
      } else if (
        (Array.isArray(left) && this.relationshipIds.has(left)) ||
        (Array.isArray(right) && this.relationshipIds.has(right))
      ) {
        const previous = Array.isArray(left) ? left : [];
        const current = Array.isArray(right) ? right : [];
        const previousIds = new Set(previous);
        const currentIds = new Set(current);

        changes[key] = {
          before: [...previous],
          after: [...current],
          added_ids: current.filter((id) => !previousIds.has(id)),
          removed_ids: previous.filter((id) => !currentIds.has(id)),
        };
      } else {
        // Objects added or removed as a whole can themselves contain secrets.
        changes[key] = {
          before: this.redact(left ?? null),
          after: this.redact(right ?? null),
        };
      }
    }

    return changes;
  }
}
