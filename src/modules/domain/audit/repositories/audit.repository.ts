import { DeepPartial } from 'typeorm';
import { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity.js';
import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager, SelectQueryBuilder } from 'typeorm';

import { DomainRepository } from '@/common/repositories/domain.repository';
import { generatePrimaryId } from '@/common/helpers/nanoid.helper';
import { runInTransaction } from '@/common/helpers/transaction.helper';
import { AuditSort } from '@/common/models/audit.model';
import { Order, PaginationOptions } from '@/common/models/pagination.model';
import { AuditActorType } from '@/config/audit-events.config';

import { auditIntervalStart } from '../helpers/audit-interval';
import { AuditIntervalTotalEntity } from '../entities/audit-interval-total.entity';
import { AuditEventEntity } from '../entities/audit-event.entity';
import { AuditQuery } from '../models/audit-query.model';
import { UserEntity } from '@/modules/domain/identity/entities/user.entity';
import type { AuditUserRead } from '../models/audit-user.model';

const SORT_COLUMNS: Readonly<Record<AuditSort, string>> = {
  [AuditSort.OCCURRED_AT]: 'audit.occurred_at',
  [AuditSort.CREATED_AT]: 'audit.createdAt',
  // ENUM columns otherwise sort by declaration ordinal, not their text value.
  [AuditSort.DOMAIN]: 'CAST(audit.domain AS CHAR)',
  [AuditSort.EVENT]: 'audit.event',
  [AuditSort.ACTOR_TYPE]: 'CAST(audit.actor_type AS CHAR)',
};

@Injectable()
export class AuditRepository extends DomainRepository<AuditEventEntity> {
  public constructor(dataSource: DataSource) {
    super(dataSource.getRepository(AuditEventEntity));
  }

  public query(
    manager: EntityManager,
    query: AuditQuery,
    pageOptions: PaginationOptions,
    sort: AuditSort,
    order: Order,
  ): Promise<[AuditEventEntity[], number]> {
    const builder = this.getRepository(manager).createQueryBuilder('audit');

    this.applyFilters(builder, query);

    return builder
      .orderBy(SORT_COLUMNS[sort], order)
      .addOrderBy('audit.id', order)
      .take(pageOptions.take)
      .skip(pageOptions.skip)
      .getManyAndCount();
  }

  public findByIdForUserActor(
    manager: EntityManager,
    id: string,
    userId: string,
  ): Promise<AuditEventEntity | null> {
    return this.getRepository(manager).findOneBy({
      id,
      actor_type: AuditActorType.USER,
      actor_id: userId,
    });
  }

  public async rollingTotals(
    manager: EntityManager,
    lastYearStart: Date,
    last30Start: Date,
    last7Start: Date,
    currentInterval: Date,
  ): Promise<{ lastYear: number; last30Days: number; last7Days: number }> {
    const row = await manager
      .getRepository(AuditIntervalTotalEntity)
      .createQueryBuilder('bucket')
      .select('SUM(bucket.event_count)', 'lastYear')
      .addSelect(
        'SUM(CASE WHEN bucket.interval_start >= :last30Start THEN bucket.event_count ELSE 0 END)',
        'last30Days',
      )
      .addSelect(
        'SUM(CASE WHEN bucket.interval_start >= :last7Start THEN bucket.event_count ELSE 0 END)',
        'last7Days',
      )
      .where('bucket.interval_start >= :lastYearStart', { lastYearStart })
      .andWhere('bucket.interval_start <= :currentInterval', {
        currentInterval,
      })
      .setParameters({ last30Start, last7Start })
      .getRawOne<{
        lastYear: string | null;
        last30Days: string | null;
        last7Days: string | null;
      }>();

    return {
      lastYear: Number(row?.lastYear ?? 0),
      last30Days: Number(row?.last30Days ?? 0),
      last7Days: Number(row?.last7Days ?? 0),
    };
  }

  public async calendarTotals(
    manager: EntityManager,
    timeZone: string,
    asOf: Date,
  ) {
    const zone = timeZone === 'UTC' ? '+00:00' : timeZone;
    const [{ startDate, endDate }] = await manager.query<
      { startDate: string | null; endDate: string | null }[]
    >(
      `SELECT CAST(DATE_SUB(local_day, INTERVAL 1 YEAR) AS CHAR) AS startDate,
              CAST(local_day AS CHAR) AS endDate
       FROM (SELECT DATE(CONVERT_TZ(?, '+00:00', ?)) AS local_day) AS calendar`,
      [asOf, zone],
    );

    if (!startDate || !endDate)
      throw new Error(
        `MySQL cannot resolve audit calendar time zone: ${timeZone}`,
      );

    // Bound the indexed UTC scan before grouping. Filter on local dates to
    // handle changes of offset, including transitions at local midnight.
    const rows = await manager
      .getRepository(AuditIntervalTotalEntity)
      .createQueryBuilder('bucket')
      .select(
        "CAST(DATE(CONVERT_TZ(bucket.interval_start, '+00:00', :zone)) AS CHAR)",
        'occurred_on',
      )
      .addSelect('SUM(bucket.event_count)', 'event_count')
      .where('bucket.interval_start >= DATE_SUB(:startDate, INTERVAL 1 DAY)')
      .andWhere('bucket.interval_start < DATE_ADD(:endDate, INTERVAL 2 DAY)')
      .groupBy('occurred_on')
      .having(
        'occurred_on BETWEEN :startDate AND :endDate AND SUM(bucket.event_count) > 0',
      )
      .setParameters({ zone, startDate, endDate })
      .getRawMany<{ occurred_on: string; event_count: string }>();
    const dailyTotals = rows.map(({ occurred_on, event_count }) => ({
      occurred_on,
      event_count: Number(event_count),
    }));

    return { startDate, endDate, dailyTotals };
  }

  /** Batch display projection, deliberately including tombstones and no eager relations. */
  public findActorUsers(
    manager: EntityManager,
    ids: readonly string[],
  ): Promise<AuditUserRead[]> {
    if (!ids.length) return Promise.resolve([]);

    return manager
      .getRepository(UserEntity)
      .createQueryBuilder('actor')
      .innerJoin('actor.profile', 'profile')
      .innerJoin('actor.status', 'status')
      .leftJoin('profile.media.avatar', 'avatar')
      .select([
        'actor.id AS id',
        'actor.identity.email AS email',
        'profile.name.first AS first',
        'profile.name.last AS last',
        'profile.name.preferred AS preferred',
        'status.key AS status_key',
        'status.label AS status_label',
        'avatar.id AS avatar_id',
        'avatar.storage_key AS avatar_key',
      ])
      .where('actor.id IN (:...ids)', { ids })
      .getRawMany<AuditUserRead>();
  }

  private applyFilters(
    builder: SelectQueryBuilder<AuditEventEntity>,
    query: AuditQuery,
  ): void {
    const filters: ReadonlyArray<[keyof AuditQuery, string]> = [
      ['domain', 'domain'],
      ['event', 'event'],
      ['actorType', 'actor_type'],
      ['actorId', 'actor_id'],
      ['subjectType', 'subject_type'],
      ['subjectId', 'subject_id'],
      ['resourceType', 'resource_type'],
      ['resourceId', 'resource_id'],
      ['requestId', 'request_id'],
      ['sessionId', 'session_id'],
    ];

    for (const [property, column] of filters) {
      const value = query[property];

      if (value === undefined) continue;
      if (value === null) builder.andWhere(`audit.${column} IS NULL`);
      else
        builder.andWhere(`audit.${column} = :${property}`, {
          [property]: value,
        });
    }

    if (query.occurredFrom)
      builder.andWhere('audit.occurred_at >= :occurredFrom', {
        occurredFrom: query.occurredFrom,
      });
    if (query.occurredTo)
      builder.andWhere('audit.occurred_at <= :occurredTo', {
        occurredTo: query.occurredTo,
      });
  }

  public actorExists(manager: EntityManager, id: string) {
    return manager.exists(UserEntity, { where: { id } });
  }

  public instantiate(
    manager: EntityManager,
    payload: DeepPartial<AuditEventEntity>,
  ) {
    return manager.create(AuditEventEntity, payload);
  }

  public insert(
    manager: EntityManager,
    entity: AuditEventEntity,
  ): Promise<void> {
    const intervalStart = auditIntervalStart(entity.occurred_at);
    const append = async (transaction: EntityManager): Promise<void> => {
      await transaction.insert(
        AuditEventEntity,
        entity as QueryDeepPartialEntity<AuditEventEntity>,
      );
      await transaction.query(
        `INSERT INTO audit_interval_totals (id, interval_start, event_count)
         VALUES (?, ?, 1)
         ON DUPLICATE KEY UPDATE event_count = event_count + 1`,
        [generatePrimaryId(), intervalStart],
      );
    };

    return manager.queryRunner?.isTransactionActive
      ? append(manager)
      : runInTransaction(manager, append);
  }
}
