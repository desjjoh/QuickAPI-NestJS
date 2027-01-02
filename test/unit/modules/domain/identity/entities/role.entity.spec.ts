import { getMetadataArgsStorage } from 'typeorm';
import { RoleEntity } from '@/modules/domain/identity/entities/role.entity';

describe('RoleEntity', () => {
  it('maps protected as a boolean that defaults to false', () => {
    const column = getMetadataArgsStorage().columns.find(
      ({ target, propertyName }) =>
        target === RoleEntity && propertyName === 'protected',
    );

    expect(column?.options).toMatchObject({ type: 'boolean', default: false });
  });
});
