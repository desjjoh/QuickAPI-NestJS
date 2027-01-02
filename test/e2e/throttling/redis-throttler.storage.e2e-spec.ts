import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { RedisThrottlerStorage } from '@/common/throttling/redis-throttler.storage';
import { redisConnection } from '@/config/redis.config';

describe('Distributed request throttling (disposable Redis)', () => {
  // Both connections share a private key prefix. All keys expire automatically.
  const namespace = `test:throttle:${randomUUID()}`;
  const first = new RedisThrottlerStorage(redisConnection, namespace);
  const second = new RedisThrottlerStorage(redisConnection, namespace);

  afterAll(() => {
    first.onApplicationShutdown();
    second.onApplicationShutdown();
  });

  it('shares a single atomic quota across replicas and isolates other handlers', async () => {
    const results = await Promise.all(
      [first, second, first, second].map((storage) =>
        storage.increment('search', 60000, 2, 60000, 'default'),
      ),
    );

    expect(results.filter((result) => !result.isBlocked)).toHaveLength(2);
    expect(results.map((result) => result.totalHits).sort()).toEqual([
      1, 2, 3, 3,
    ]);
    await expect(
      second.increment('detail', 60000, 2, 60000, 'default'),
    ).resolves.toMatchObject({ totalHits: 1, isBlocked: false });
  });

  it('expires both the counter and the block before accepting fresh work', async () => {
    await first.increment('expiry', 1000, 1, 1000, 'default');
    const blocked = await second.increment('expiry', 1000, 1, 1000, 'default');

    expect(blocked.isBlocked).toBe(true);
    expect(blocked.timeToBlockExpire).toBe(1);
    await delay(1100);
    await expect(
      first.increment('expiry', 1000, 1, 1000, 'default'),
    ).resolves.toMatchObject({ totalHits: 1, isBlocked: false });
  });
});
