import IORedis from 'ioredis';
import { RedisThrottlerStorage } from '@/common/throttling/redis-throttler.storage';

describe('RedisThrottlerStorage', () => {
  const storage = new RedisThrottlerStorage({}, 'test');

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(() => storage.onApplicationShutdown());

  it('scopes counter and block keys together and rounds remaining milliseconds up to seconds', async () => {
    const evaluate = jest
      .spyOn(IORedis.prototype, 'eval')
      .mockResolvedValue([6, 1050, 1, 501]);

    await expect(
      storage.increment('route-ip', 60000, 5, 10000, 'default'),
    ).resolves.toEqual({
      totalHits: 6,
      timeToExpire: 2,
      isBlocked: true,
      timeToBlockExpire: 1,
    });
    expect(evaluate).toHaveBeenCalledWith(
      expect.any(String),
      2,
      'test:default:route-ip',
      'test:default:route-ip:blocked',
      60000,
      5,
      10000,
    );
  });

  it('propagates a Redis failure instead of granting a fresh local quota', async () => {
    const unavailable = new Error('Redis offline');
    jest.spyOn(IORedis.prototype, 'eval').mockRejectedValue(unavailable);

    await expect(
      storage.increment('route-ip', 60000, 5, 60000, 'default'),
    ).rejects.toBe(unavailable);
  });
});
