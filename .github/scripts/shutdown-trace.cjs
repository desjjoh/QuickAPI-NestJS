'use strict';

const { channel } = require('node:diagnostics_channel');
const { writeSync } = require('node:fs');
const { createRequire } = require('node:module');
const { resolve } = require('node:path');

const runtime = createRequire(resolve('package.json'));

// Mounted in the smoke API only. Observe calls without serializing arguments,
// results or errors, changing promise identity, or adding a signal handler.
function createTrace(write, now = () => performance.now()) {
  const pending = new Map();
  let sequence = 0;
  const start = now();
  function emit(fields) {
    try {
      write({
        trace: 'shutdown',
        elapsedMs: Math.round(now() - start),
        ...fields,
      });
    } catch {
      // A broken diagnostic stream must never prevent shutdown.
    }
  }
  function begin(operation) {
    const id = ++sequence;
    const started = now();
    pending.set(id, operation);
    emit({ event: 'begin', id, operation });
    return (event) => {
      pending.delete(id);
      emit({ event, id, operation, durationMs: Math.round(now() - started) });
    };
  }

  function observe(target, method, label) {
    const original = target[method];
    if (typeof original !== 'function') throw new Error('Hook unavailable');
    target[method] = function (...args) {
      const queue = [
        'storage-cleanup',
        'storage-cleanup-dlq',
        'email-queue',
        'email-dlq',
      ].includes(this?.name)
        ? this.name
        : undefined;
      const finish = begin(queue ? label + ':' + queue : label);
      try {
        const result = original.apply(this, args);
        if (result instanceof Promise) {
          result.then(
            () => finish('complete'),
            () => finish('failed'),
          );
        } else finish('complete');
        return result;
      } catch (error) {
        finish('failed');
        throw error;
      }
    };
  }

  function snapshot() {
    const resources = {};
    for (const name of process.getActiveResourcesInfo())
      resources[name] = (resources[name] ?? 0) + 1;
    emit({
      event: 'waiting',
      pending: [...pending].map(([id, operation]) => ({ id, operation })),
      resources,
    });
  }
  return { emit, begin, observe, snapshot };
}

const hooks = [
  ['@nestjs/core', 'NestApplicationContext', 'close'],
  ['@nestjs/platform-express', 'ExpressAdapter', 'close'],
  ['bullmq', 'Worker', 'close'],
  ['bullmq', 'Queue', 'close'],
  ['bullmq', 'QueueEvents', 'close'],
  ['typeorm', 'DataSource', 'destroy'],
  [
    './dist/common/providers/queue.provider',
    'QueueEventsProvider',
    'onApplicationShutdown',
  ],
  [
    './dist/common/throttling/redis-throttler.storage',
    'RedisThrottlerStorage',
    'onApplicationShutdown',
  ],
  [
    './dist/modules/system/email/services/email-outbox-dispatcher.service',
    'EmailOutboxDispatcher',
    'onModuleDestroy',
  ],
  [
    './dist/modules/system/storage-cleanup/services/storage-cleanup-dispatcher.service',
    'StorageCleanupDispatcher',
    'onModuleDestroy',
  ],
  [
    './dist/modules/system/storage/repositories/storage-object.repository',
    'StorageObjectRepository',
    'onModuleDestroy',
  ],
  [
    './dist/modules/system/storage/services/temporary-upload-cleanup.service',
    'TemporaryUploadCleanupService',
    'onModuleDestroy',
  ],
  [
    './dist/modules/system/idempotency/services/idempotency.service',
    'IdempotencyService',
    'onModuleDestroy',
  ],
];

// Do not initialize any new services as a side effect of tracing.
function subscribe(bus, write) {
  let trace, timer, finishService;
  bus.subscribe(({ event, service, failures }) => {
    if (event === 'start') {
      trace = createTrace(write);
      trace.emit({ event });
      timer = setInterval(trace.snapshot, 5000);
      timer.unref();
      for (const [file, name, method] of hooks) {
        const operation = name + '.' + method;
        try {
          const type = runtime.cache[runtime.resolve(file)]?.exports[name];
          if (!type) {
            trace.emit({ event: 'unavailable', operation });
            continue;
          }
          trace.observe(type.prototype, method, operation);
        } catch {
          trace.emit({ event: 'unavailable', operation });
        }
      }
    } else if (event === 'service.start') {
      finishService = trace.begin(service);
    } else if (event === 'finish') {
      clearInterval(timer);
      trace.emit({ event, failures });
    } else if (event === 'service.complete' || event === 'service.failed') {
      finishService?.(event === 'service.complete' ? 'complete' : 'failed');
    }
  });
}

// Node loads --require modules before main. Flush even on immediate exit.
if (require.main === undefined)
  subscribe(channel('quickapi.shutdown'), (record) =>
    writeSync(1, JSON.stringify(record) + '\n'),
  );

module.exports = { createTrace };
