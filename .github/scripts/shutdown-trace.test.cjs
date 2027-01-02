'use strict';

const { test: nodeTest } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { createTrace } = require('./shutdown-trace.cjs');

nodeTest(
  'parallel closures retain identity, timing and only pending resources',
  async () => {
    let time = 100;
    const lines = [];
    const trace = createTrace(
      (line) => lines.push(line),
      () => time,
    );
    const first = Promise.withResolvers();
    const second = Promise.withResolvers();
    const queue = {
      name: 'storage-cleanup',
      close(work) {
        assert.equal(this, queue);
        return work.promise;
      },
    };
    trace.observe(queue, 'close', 'Queue.close');
    assert.equal(queue.close(first), first.promise);
    time += 10;
    assert.equal(queue.close(second), second.promise);
    second.resolve('private result');
    await second.promise;
    time += 5000;
    trace.snapshot();
    const waiting = lines.at(-1);
    assert.deepEqual(waiting.pending, [
      { id: 1, operation: 'Queue.close:storage-cleanup' },
    ]);
    assert.ok(Object.values(waiting.resources).every(Number.isInteger));
    const error = new Error('private error');
    first.reject(error);
    await assert.rejects(first.promise, (e) => e === error);
    assert.equal(lines.at(-1).durationMs, 5010);
    assert.equal(lines.at(-1).event, 'failed');
    assert.doesNotMatch(JSON.stringify(lines), /private/);
  },
);

nodeTest(
  'synchronous hooks preserve returns and throws even if logging fails',
  () => {
    const trace = createTrace(() => {
      throw new Error('broken output');
    });
    const failure = new Error('original');
    const target = {
      stop(ok) {
        if (!ok) throw failure;
        return 7;
      },
    };
    trace.observe(target, 'stop', 'stop');
    assert.equal(target.stop(true), 7);
    assert.throws(
      () => target.stop(false),
      (e) => e === failure,
    );
  },
);

nodeTest(
  'smoke preload traces a real Nest context and flushes before process exit',
  () => {
    const child = spawnSync(
      process.execPath,
      [
        '--require',
        require.resolve('./shutdown-trace.cjs'),
        '-e',
        `
    const { NestFactory }=require('@nestjs/core');
    const bus=require('node:diagnostics_channel').channel('quickapi.shutdown');
    class AppModule {}
    (async()=>{
      const app=await NestFactory.createApplicationContext(AppModule,{logger:false});
      bus.publish({event:'start'});
      bus.publish({event:'service.start',service:'nest'});
      await app.close();
      bus.publish({event:'service.complete',service:'nest'});
      bus.publish({event:'finish',failures:0});
      process.exit(0);
    })();
  `,
      ],
      {
        encoding: 'utf8',
        timeout: 15000,
        cwd: path.resolve(__dirname, '../..'),
      },
    );
    assert.equal(child.status, 0, child.stderr);
    const events = child.stdout
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line));
    assert.equal(events[0].event, 'start');
    assert.ok(
      events.some(
        (e) =>
          e.operation === 'NestApplicationContext.close' &&
          e.event === 'complete',
      ),
    );
    assert.equal(events.at(-2).operation, 'nest');
    assert.equal(events.at(-1).event, 'finish');
    assert.equal(events.at(-1).failures, 0);
  },
);

nodeTest(
  'smoke retains diagnostics on success and failure before reverting the schema',
  () => {
    const read = (file) =>
      fs.readFileSync(path.resolve(__dirname, file), 'utf8');
    const script = read('ci-smoke.sh');
    const workflow = read('../workflows/ci.yml');
    const compose = read('../compose.ci-smoke.yml');
    assert.match(compose, /shutdown-trace\.cjs:\/app\/shutdown-trace\.cjs:ro/);
    assert.match(compose, /--require, \/app\/shutdown-trace\.cjs/);
    const sequence = [
      'docker kill --signal TERM',
      'timeout 25 ',
      'wait_status=$?',
      'shutdown_evidence "$wait_status"',
      'exit "$wait_status"',
      '.State.ExitCode}}\' "$api_id")" == 0',
      'migration:revert',
    ];
    let previous = -1;
    for (const token of sequence) {
      const next = script.indexOf(token, previous + 1);
      assert.ok(next > previous, token);
      previous = next;
    }
    assert.match(
      workflow,
      /Retain topology and shutdown evidence\s+if: always\(\)[\s\S]*path: smoke-logs\//,
    );
  },
);
