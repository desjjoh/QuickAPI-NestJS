import { Injectable } from '@nestjs/common';
import { TransformationType } from 'class-transformer';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';
import { DataSource, type EntityMetadata } from 'typeorm';
import type { EmbeddedMetadata } from 'typeorm/metadata/EmbeddedMetadata.js';
import type { RelationMetadata } from 'typeorm/metadata/RelationMetadata.js';

import type { AuditValue } from './audit-redaction.service';

// class-transformer exposes its decorator registry separately from its public API.
// instanceToPlain would discard excluded keys instead of marking their presence.
const {
  defaultMetadataStorage,
}: typeof import('class-transformer/types/storage.js') = createRequire(
  resolve('package.json'),
)('class-transformer/cjs/storage');

export type Snapshot = Record<string, AuditValue>;
type Mapping = EntityMetadata | EmbeddedMetadata;
export const REDACTED = '[REDACTED]';

// Read loaded values without invoking accessors such as lazy relation getters.
function loadedValue(source: object, key: string): unknown {
  return Object.getOwnPropertyDescriptor(source, key)?.value;
}

/** Shared traversal. Only sanitized values may leave the public services. */
@Injectable()
export abstract class AuditSnapshotBuilder {
  // Keys are detached snapshot nodes. Neither registry retains a source entity.
  private readonly exclusionsByNode = new WeakMap<object, Set<string>>();
  protected readonly relationshipIds = new WeakSet<AuditValue[]>();

  public constructor(private readonly dataSource: DataSource) {}

  protected capture(entity: object): Snapshot {
    const metadata = this.dataSource.getMetadata(entity.constructor);

    return this.snapshot(entity, metadata, new WeakSet());
  }

  protected isExcluded(node: Snapshot, key: string): boolean {
    return this.exclusionsByNode.get(node)?.has(key) ?? false;
  }

  protected redact(value: AuditValue): AuditValue {
    if (value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map((item) => this.redact(item));

    return this.redactRecord(value);
  }

  protected redactRecord(node: Snapshot): Snapshot {
    return Object.fromEntries(
      Object.entries(node).map(([key, value]) => [
        key,
        this.isExcluded(node, key) ? REDACTED : this.redact(value),
      ]),
    );
  }

  private snapshot(
    source: object,
    mapping: Mapping,
    path: WeakSet<object>,
  ): Snapshot {
    const entity = 'ownColumns' in mapping;
    const target = entity ? mapping.target : mapping.type;
    const columns = entity ? mapping.ownColumns : mapping.columns;
    const relations = entity ? mapping.ownRelations : mapping.relations;
    const result: Snapshot = {};

    this.exclusionsByNode.set(result, this.exclusions(target));

    path.add(source);
    const copy = (key: string, serialize: (value: unknown) => AuditValue) => {
      const value = loadedValue(source, key);

      if (value === undefined) return;

      result[key] = value === null ? null : serialize(value);
    };

    for (const column of columns) {
      if (column.isVirtual || column.isVirtualProperty) continue;
      copy(column.propertyName, (value) =>
        this.columnValue(value, path, target, column.propertyName),
      );
    }

    for (const embedded of mapping.embeddeds) {
      copy(embedded.propertyName, (value) => {
        if (!value || typeof value !== 'object' || path.has(value)) return null;

        return this.snapshot(value, embedded, path);
      });
    }

    for (const relation of relations) {
      copy(relation.propertyName, (value) =>
        this.relationValue(value, relation, path),
      );
    }

    path.delete(source);

    return result;
  }

  private relationValue(
    value: unknown,
    relation: RelationMetadata,
    path: WeakSet<object>,
  ): AuditValue {
    const target = relation.inverseEntityMetadata;
    const key = target.primaryColumns[0].propertyName;
    const hideId = this.exclusions(target.target).has(key);
    const id = (item: unknown) => {
      const identifier =
        item && typeof item === 'object' ? loadedValue(item, key) : item;

      if (typeof identifier !== 'string' && typeof identifier !== 'number')
        return null;

      return hideId ? REDACTED : identifier;
    };

    if (relation.isOneToMany || relation.isManyToMany) {
      if (!Array.isArray(value)) return [];

      const ids = value
        .map(id)
        .filter((key) => key !== null && String(key).trim() !== '');

      const sorted = [...new Set(ids)].sort();

      this.relationshipIds.add(sorted);

      return sorted;
    }

    if (
      relation.isOneToOne &&
      value &&
      typeof value === 'object' &&
      !path.has(value)
    )
      return this.snapshot(value, target, path);

    return id(value);
  }

  private exclusions(target: EntityMetadata['target'] | undefined) {
    return new Set(
      typeof target === 'function'
        ? defaultMetadataStorage.getExcludedProperties(
            target,
            TransformationType.CLASS_TO_PLAIN,
          )
        : [],
    );
  }

  private columnValue(
    value: unknown,
    path: WeakSet<object>,
    owner?: EntityMetadata['target'],
    key?: string,
  ): AuditValue {
    if (
      value === null ||
      typeof value === 'string' ||
      typeof value === 'boolean'
    )
      return value;
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (value instanceof Date) return value.toISOString();
    if (typeof value !== 'object') return null;
    if (path.has(value)) return '[CIRCULAR]';

    // JSON columns can be plain objects even when @Type declares a nested class.
    const declared =
      typeof owner === 'function' && key
        ? defaultMetadataStorage.findTypeMetadata(owner, key)?.typeFunction?.()
        : undefined;
    const target = declared ?? Object.getPrototypeOf(value)?.constructor;

    path.add(value);
    const result = Array.isArray(value)
      ? value.map((item) => this.columnValue(item, path, owner, key))
      : Object.fromEntries(
          Object.keys(value)
            .map((field) => [field, loadedValue(value, field)] as const)
            .filter(([, item]) => item !== undefined)
            .map(([field, item]) => [
              field,
              this.columnValue(item, path, target, field),
            ]),
        );

    if (!Array.isArray(result))
      this.exclusionsByNode.set(result, this.exclusions(target));
    path.delete(value);

    return result;
  }
}

@Injectable()
export class AuditSerializerService extends AuditSnapshotBuilder {
  public serialize(entity: object): Snapshot {
    return this.redactRecord(this.capture(entity));
  }
}
