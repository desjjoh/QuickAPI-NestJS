import { Reflector } from '@nestjs/core';
import {
  THROTTLER_LIMIT,
  THROTTLER_SKIP,
  THROTTLER_TTL,
} from '@nestjs/throttler/dist/throttler.constants';
import { throttlePolicies } from '@/config/throttle-policy.config';
import { v1Handlers } from '../../../../helpers/v1-handlers';

describe('Mounted v1 throttle policies', () => {
  const reflector = new Reflector();

  it.each(v1Handlers)(
    '$name has an explicit route or controller quota',
    ({ controller, handler }) => {
      const targets = [handler, controller];
      const policy = {
        limit: reflector.getAllAndOverride(
          THROTTLER_LIMIT + 'default',
          targets,
        ),
        ttl: reflector.getAllAndOverride(THROTTLER_TTL + 'default', targets),
      };

      expect(
        reflector.getAllAndOverride(THROTTLER_SKIP + 'default', targets),
      ).not.toBe(true);
      expect(Object.values(throttlePolicies)).toContainEqual(policy);
    },
  );
});
