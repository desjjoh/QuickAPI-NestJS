import { channel } from 'node:diagnostics_channel';
import { LC } from '@/common/handlers/lifecycle.handler';

jest.mock('@/config/logger.config', () => ({
  logger: { debug: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

describe('shutdown observation', () => {
  it('reports each stop, preserves reverse order and continues after a rejection', async () => {
    const bus = channel('quickapi.shutdown');
    const events: unknown[] = [];
    const record = (event: unknown) => events.push(event);
    bus.subscribe(record);
    jest.spyOn(process, 'once').mockReturnValue(process);
    jest.spyOn(process, 'on').mockReturnValue(process);
    const exit = jest
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as never);
    try {
      LC.register([
        { name: 'first', stop: jest.fn() },
        { name: 'startup only' },
        {
          name: 'last',
          stop: async () => {
            throw new Error('private');
          },
        },
      ]);
      await LC.shutdown();
      await LC.shutdown();
      expect(events).toEqual([
        { event: 'start' },
        { event: 'service.start', service: 'last' },
        { event: 'service.failed', service: 'last' },
        { event: 'service.start', service: 'first' },
        { event: 'service.complete', service: 'first' },
        { event: 'finish', failures: 1 },
      ]);
      expect(exit).toHaveBeenCalledTimes(1);
      expect(exit).toHaveBeenCalledWith(0);
    } finally {
      bus.unsubscribe(record);
      jest.restoreAllMocks();
    }
  });
});
