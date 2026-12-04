import { NotFoundException } from '@nestjs/common';
import type { AuditEvent } from '@/modules/domain/audit/models/audit-query-result.model';
import type { AuditQueryService } from '@/modules/domain/audit/services/audit-query.service';
import { userFixture } from '@/../test/helpers/identity.fixtures';
import { ActivityApiService } from '@/modules/api/v1/account/services/activity.service';

const location = {
  ip: '192.0.2.1',
  countryCode: null,
  countryName: null,
  regionCode: null,
  regionName: null,
  city: null,
  source: 'unknown' as const,
  resolvedAt: new Date('2026-01-02T03:05:00.000Z'),
};

function event(overrides: Partial<AuditEvent> = {}): AuditEvent {
  return {
    id: 'abcdefghijklmnop',
    domain: 'identity',
    event: 'identity.profile.updated',
    actorType: 'admin',
    actorId: 'administrator-id',
    subjectType: 'user',
    subjectId: 'subject-id',
    resourceType: 'identity.user',
    resourceId: 'resource-id',
    occurredAt: new Date('2026-01-02T03:04:05.000Z'),
    ipAddress: '192.0.2.1',
    userAgent: 'private client',
    metadata: { administratorNote: 'private' },
    ...overrides,
  } as AuditEvent;
}

describe('ActivityApiService', () => {
  const user = userFixture();

  function setup(
    result = {
      data: [event()],
      meta: {
        page: 1,
        take: 25,
        itemCount: 1,
        pageCount: 1,
        hasPreviousPage: false,
        hasNextPage: false,
      },
    },
  ) {
    const auditQueries = {
      query: jest.fn().mockResolvedValue(result),
      findByIdForUserActor: jest.fn(),
    };
    const ipLocations = { resolveIp: jest.fn().mockResolvedValue(location) };

    return {
      service: new ActivityApiService(
        auditQueries as unknown as AuditQueryService,
        ipLocations as never,
      ),
      auditQueries,
      ipLocations,
    };
  }

  it('derives the account actor from the authenticated entity and forwards filters', async () => {
    const { service, auditQueries } = setup();
    const occurredFrom = new Date('2026-01-01T00:00:00.000Z');
    const occurredTo = new Date('2026-01-31T23:59:59.999Z');

    await service.findForUser(user, {
      domain: 'identity',
      event: 'identity.profile.updated',
      occurredFrom,
      occurredTo,
      page: 2,
      take: 10,
    });

    expect(auditQueries.query).toHaveBeenCalledWith({
      actorType: 'user',
      actorId: user.id,
      domain: 'identity',
      event: 'identity.profile.updated',
      occurredFrom,
      occurredTo,
      page: 2,
      take: 10,
      sort: undefined,
      order: undefined,
    });
  });

  it('maps list events to activity summaries', async () => {
    const { service } = setup();
    const result = await service.findForUser(user, { page: 1, take: 25 });

    expect(result.data[0]).toEqual({
      id: 'abcdefghijklmnop',
      domain: 'identity',
      event: 'identity.profile.updated',
      occurredAt: new Date('2026-01-02T03:04:05.000Z'),
      ipAddress: '192.0.2.1',
      browser: 'Unknown',
      os: 'Unknown',
      ipLocation: { city: null, regionName: null, regionCode: null },
    });
  });

  it('returns standard page metadata', async () => {
    const { service } = setup();
    const result = await service.findForUser(user, { page: 1, take: 25 });
    expect(result.meta).toEqual({
      page: 1,
      take: 25,
      itemCount: 1,
      pageCount: 1,
      hasPreviousPage: false,
      hasNextPage: false,
    });
  });

  it('projects a scoped detail to the Profile activity fields', async () => {
    const { service, auditQueries, ipLocations } = setup();
    const ownEvent = event({ actorType: 'user', actorId: user.id });
    auditQueries.findByIdForUserActor.mockResolvedValue(ownEvent);
    const resolvedLocation = {
      city: 'Ottawa',
      regionName: 'Ontario',
      regionCode: 'ON',
      countryName: 'Canada',
    };
    ipLocations.resolveIp.mockResolvedValue({
      ...location,
      ...resolvedLocation,
    });

    const result = await service.detail(user, ownEvent.id);

    expect(auditQueries.findByIdForUserActor).toHaveBeenCalledWith(
      ownEvent.id,
      user.id,
    );
    expect(ipLocations.resolveIp).toHaveBeenCalledWith(ownEvent.ipAddress);
    expect(result).toEqual({
      event: ownEvent.event,
      occurredAt: ownEvent.occurredAt,
      ipAddress: ownEvent.ipAddress,
      browser: 'Unknown',
      browserVersion: null,
      device: 'Desktop',
      os: 'Unknown',
      osVersion: null,
      ipLocation: resolvedLocation,
    });
  });

  it('retains null client and location fields when the activity has no IP or user agent', async () => {
    const { service, auditQueries, ipLocations } = setup();
    const ownEvent = event({ ipAddress: null, userAgent: null });
    auditQueries.findByIdForUserActor.mockResolvedValue(ownEvent);
    ipLocations.resolveIp.mockResolvedValue({ ...location, ip: null });

    await expect(service.detail(user, ownEvent.id)).resolves.toEqual({
      event: ownEvent.event,
      occurredAt: ownEvent.occurredAt,
      ipAddress: null,
      browser: null,
      browserVersion: null,
      device: null,
      os: null,
      osVersion: null,
      ipLocation: {
        city: null,
        regionName: null,
        regionCode: null,
        countryName: null,
      },
    });
  });

  it('returns not found before resolving the IP for an unavailable record', async () => {
    const { service, auditQueries, ipLocations } = setup();
    auditQueries.findByIdForUserActor.mockResolvedValue(null);

    await expect(service.detail(user, event().id)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(ipLocations.resolveIp).not.toHaveBeenCalled();
  });

  it('delegates date-range validation to the audit query service', async () => {
    const { service, auditQueries } = setup();
    const occurredFrom = new Date('2026-02-01T00:00:00.000Z');
    const occurredTo = new Date('2026-01-01T00:00:00.000Z');

    await service.findForUser(user, {
      occurredFrom,
      occurredTo,
      page: 1,
      take: 25,
    });

    expect(auditQueries.query).toHaveBeenCalledWith(
      expect.objectContaining({ occurredFrom, occurredTo }),
    );
  });
});
