import {
  Brackets,
  Not,
  type DataSource,
  type EntityManager,
  type Repository,
} from 'typeorm';

import { Order } from '@/common/models/pagination.model';
import { UserPaginationOptions } from '@/modules/domain/identity/models/user.model';
import { UserRepository } from '@/modules/domain/identity/repositories/user.repository';

const setup = () => {
  const builder = {
    leftJoin: jest.fn(),
    select: jest.fn(),
    where: jest.fn(),
    andWhere: jest.fn(),
    addSelect: jest.fn(),
    orderBy: jest.fn(),
    take: jest.fn(),
    skip: jest.fn(),
    getManyAndCount: jest.fn().mockResolvedValue([[], 0]),
  };
  Object.values(builder)
    .slice(0, -1)
    .forEach((mock) => mock.mockReturnValue(builder));

  const persistence = {
    target: class User {},
    createQueryBuilder: jest.fn().mockReturnValue(builder),
    find: jest.fn().mockResolvedValue([]),
    findOne: jest.fn().mockResolvedValue(null),
  };
  const manager = {
    getRepository: jest.fn().mockReturnValue(persistence),
  } as unknown as EntityManager;
  Object.assign(persistence, { manager });
  const dataSource = {
    getRepository: jest.fn().mockReturnValue(persistence),
  } as unknown as DataSource;

  return {
    builder,
    manager,
    persistence: persistence as unknown as jest.Mocked<Repository<never>>,
    repository: new UserRepository(dataSource),
  };
};

describe('UserRepository', () => {
  it('uses the supplied manager for locks and explicitly requested tombstone reloads', async () => {
    const { repository, persistence, manager } = setup();
    await repository.findForUpdate(manager, 'user-1');
    expect(persistence.findOne).toHaveBeenLastCalledWith({
      where: { id: 'user-1' },
      lock: { mode: 'pessimistic_write' },
    });
    await repository.findIncludingDeleted(manager, 'user-1');
    expect(persistence.findOne).toHaveBeenLastCalledWith({
      where: { id: 'user-1' },
    });
  });

  it('selects only directory fields and relation IDs for paginated users', async () => {
    const { builder, manager, repository } = setup();

    await repository.paginate(manager, {
      sort: 'user.createdAt',
      search: 'Ada',
      order: 'DESC',
      take: 20,
      skip: 40,
    } as unknown as UserPaginationOptions);

    expect(builder.leftJoin.mock.calls).toEqual([
      ['user.profile', 'profile'],
      ['user.status', 'status'],
      ['user.roles', 'roles'],
      ['profile.media.avatar', 'avatar'],
    ]);
    expect(builder.select).toHaveBeenCalledWith([
      'user.id',
      'user.createdAt',
      'user.administration_version',
      'user.identity.email',
      'profile.id',
      'profile.name.first',
      'profile.name.last',
      'status.id',
      'status.key',
      'status.label',
      'roles.id',
      'roles.key',
      'roles.label',
      'roles.protected',
      'avatar.id',
      'avatar.storage_key',
    ]);
    expect(builder.where).toHaveBeenCalledWith('status.key != :deletedStatus', {
      deletedStatus: 'deleted',
    });
    const bracket = builder.andWhere.mock.calls[0][0] as Brackets;
    const nested = { where: jest.fn() };
    bracket.whereFactory(nested as never);
    expect(nested.where).toHaveBeenCalledWith(expect.any(String), {
      query: '%Ada%',
    });
    expect(builder.addSelect).not.toHaveBeenCalled();
    expect(builder.getManyAndCount).toHaveBeenCalledTimes(1);
    expect(builder.orderBy).toHaveBeenCalledWith({
      'user.createdAt': 'DESC',
      'user.identity.email': 'DESC',
    });
    expect(builder.take).toHaveBeenCalledWith(20);
    expect(builder.skip).toHaveBeenCalledWith(40);
  });

  it.each(['fullname', 'user.metadata.last_sign_in'])(
    'uses the selected column for the %s sort',
    async (sort) => {
      const { builder, manager, repository } = setup();

      await repository.paginate(manager, {
        sort,
        search: '',
        order: 'ASC',
        take: 25,
        skip: 0,
      } as unknown as UserPaginationOptions);

      expect(builder.addSelect.mock.calls).toEqual(
        sort === 'fullname'
          ? [["CONCAT(profile.name.first, ' ', profile.name.last)", 'fullname']]
          : [[sort]],
      );
      expect(builder.orderBy).toHaveBeenCalledWith({
        [sort]: 'ASC',
        'user.identity.email': 'ASC',
      });
    },
  );

  it.each([Order.ASC, Order.DESC])(
    'sorts by status key in %s order with email as a tie-breaker',
    async (order) => {
      const { builder, manager, repository } = setup();

      await repository.paginate(
        manager,
        Object.assign(new UserPaginationOptions(), {
          sort: 'status',
          order,
          search: 'Ada',
          page: 2,
          take: 20,
        }),
      );

      expect(builder.orderBy).toHaveBeenCalledWith({
        'status.key': order,
        'user.identity.email': order,
      });
      expect(builder.take).toHaveBeenCalledWith(20);
      expect(builder.skip).toHaveBeenCalledWith(20);
    },
  );

  it('uses the supplied manager for common user lookups', async () => {
    const { manager, persistence, repository } = setup();

    await repository.findAll(manager);
    await repository.findByEmail(manager, 'ada@example.com');
    await repository.findByPhone(manager, '+15555550100');
    await repository.findById(manager, 'user-1');

    expect(persistence.find).toHaveBeenCalledWith({
      where: { status: { key: Not('deleted') } },
      order: { createdAt: 'ASC' },
    });
    expect(persistence.findOne).toHaveBeenNthCalledWith(1, {
      where: { identity: { email: 'ada@example.com' } },
    });
    expect(persistence.findOne).toHaveBeenNthCalledWith(2, {
      where: {
        status: { key: Not('deleted') },
        profile: { contact: { phone: { phone_e164: '+15555550100' } } },
      },
    });
    expect(persistence.findOne).toHaveBeenNthCalledWith(3, {
      where: { id: 'user-1', status: { key: Not('deleted') } },
    });
  });
});
