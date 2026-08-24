import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  getProcessContainmentCapability,
  configureGlobalProcessResourceLimits,
  GlobalProcessResourceGovernor,
  globalProcessResourceGovernor,
  ProcessSupervisor,
  SupervisedProcessError
} from './process-supervisor.js'

function commandOptions(overrides: Record<string, unknown> = {}) {
  return {
    // Native Windows Job Object startup can take more than two seconds under the full parallel
    // suite. Semantic timeout tests override this explicitly; this default is only a flake guard.
    totalTimeoutMs: 10000,
    noProgressTimeoutMs: 500,
    maxOutputBytes: 64 * 1024,
    terminationGraceMs: 1500,
    ...overrides
  }
}

describe('ProcessSupervisor capability reporting', () => {
  it('reports the suspended-start native Windows Job Object boundary', () => {
    assert.deepEqual(getProcessContainmentCapability('win32'), {
      platform: 'win32',
      strategy: 'windows-native-job-object',
      jobObject: true,
      atomicDescendantContainment: true,
      nativeProcessCountLimit: true,
      nativeMemoryLimit: true
    })
    assert.equal(
      getProcessContainmentCapability('linux').strategy,
      'unix-process-group'
    )
  })

  it('accounts aggregate descendant RSS across independent process trees', () => {
    const governor = new GlobalProcessResourceGovernor({
      maxActiveTrees: 2,
      maxProcessCount: 8,
      maxAggregateRssBytes: 512 * 1024 * 1024,
      maxProcessCountPerTree: 4,
      pollIntervalMs: 10
    })
    governor.reserve('a')
    governor.reserve('b')
    assert.doesNotThrow(() =>
      governor.configure({
        maxActiveTrees: 2,
        maxProcessCount: 8,
        maxAggregateRssBytes: 512 * 1024 * 1024,
        maxProcessCountPerTree: 4,
        pollIntervalMs: 10
      })
    )
    assert.throws(
      () =>
        governor.configure({
          maxActiveTrees: 1,
          maxProcessCount: 8,
          maxAggregateRssBytes: 512 * 1024 * 1024,
          maxProcessCountPerTree: 4,
          pollIntervalMs: 10
        }),
      /cannot change/
    )
    assert.equal(
      governor.observe('a', {
        rssBytes: 300 * 1024 * 1024,
        processCount: 2
      }),
      undefined
    )
    assert.equal(
      governor.observe('b', {
        rssBytes: 300 * 1024 * 1024,
        processCount: 2
      }),
      'global_rss_limit'
    )
    assert.equal(governor.snapshot().aggregateRssTerminations, 1)
    governor.release('a')
    governor.release('b')
  })
})

describe('ProcessSupervisor lifecycle', () => {
  it('scrubs the child environment and admits only explicit provider overlays', async () => {
    const supervisor = new ProcessSupervisor('environment-policy')
    const previousCanary = process.env.AI_FACTORY_ENV_CANARY
    process.env.AI_FACTORY_ENV_CANARY = 'must-not-cross-process-boundary'
    try {
      const result = await supervisor.run(
        process.execPath,
        [
          '-e',
          `console.log(JSON.stringify({
          hasPath: Boolean(process.env.PATH || process.env.Path),
          hasTemp: Boolean(process.env.TEMP || process.env.TMP || process.env.TMPDIR),
          hasControlToken: 'AI_FACTORY_CONTROL_TOKEN' in process.env,
          hasDatabasePassword: 'AI_FACTORY_MYSQL_PASSWORD' in process.env,
          hasOpenAiKey: 'OPENAI_API_KEY' in process.env,
          hasCanary: 'AI_FACTORY_ENV_CANARY' in process.env,
          safeFlag: process.env.SAFE_CHILD_FLAG === 'enabled'
        }))`
        ],
        commandOptions({
          // Environment-policy coverage launches a real contained Node child. Keep this fixture
          // tolerant of full-suite Windows Job Object contention; semantic timeout tests below
          // retain their explicit sub-second deadlines.
          totalTimeoutMs: 60_000,
          noProgressTimeoutMs: 60_000,
          allowedSensitiveEnvNames: ['OPENAI_API_KEY'],
          envOverlay: {
            AI_FACTORY_CONTROL_TOKEN: 'redacted-control-value',
            AI_FACTORY_MYSQL_PASSWORD: 'redacted-database-value',
            OPENAI_API_KEY: 'provider-openai-key-value',
            SAFE_CHILD_FLAG: 'enabled'
          }
        })
      )
      assert.deepEqual(JSON.parse(result.stdout.trim()), {
        hasPath: true,
        hasTemp: true,
        hasControlToken: false,
        hasDatabasePassword: false,
        hasOpenAiKey: true,
        hasCanary: false,
        safeFlag: true
      })
    } finally {
      if (previousCanary === undefined) delete process.env.AI_FACTORY_ENV_CANARY
      else process.env.AI_FACTORY_ENV_CANARY = previousCanary
    }
  })

  it('refreshes the no-progress deadline from streaming output', async () => {
    const supervisor = new ProcessSupervisor('test')
    const result = await supervisor.run(
      process.execPath,
      [
        '-e',
        'let n=0; const t=setInterval(()=>{console.log(++n); if(n===5){clearInterval(t); process.exit(0)}}, 40)'
      ],
      // The full suite can pause the Node event loop while Windows starts many native Job
      // wrappers. One second still proves repeated output refreshes the deadline without racing
      // unrelated parallel test load. The no-output test below keeps its explicit 100ms limit.
      commandOptions({ noProgressTimeoutMs: 1000 })
    )
    assert.match(result.stdout, /5/)
    assert.equal(supervisor.activeCount(), 0)
  })

  it('distinguishes no-progress timeout from total timeout', async () => {
    const silent = new ProcessSupervisor('silent')
    await assert.rejects(
      silent.run(
        process.execPath,
        ['-e', 'setTimeout(() => {}, 2000)'],
        commandOptions({ noProgressTimeoutMs: 100 })
      ),
      (error: unknown) =>
        error instanceof SupervisedProcessError &&
        error.kind === 'no_progress_timeout'
    )

    const busy = new ProcessSupervisor('busy')
    await assert.rejects(
      busy.run(
        process.execPath,
        [
          '-e',
          "process.stdout.write('started\\n'); setInterval(() => console.log('progress'), 100)"
        ],
        commandOptions({ totalTimeoutMs: 900, noProgressTimeoutMs: 500 })
      ),
      (error: unknown) =>
        error instanceof SupervisedProcessError &&
        error.kind === 'total_timeout'
    )
  })

  it('terminates a process before accepting output beyond the byte ceiling', async () => {
    const supervisor = new ProcessSupervisor('output-limit')
    await assert.rejects(
      supervisor.run(
        process.execPath,
        [
          '-e',
          "process.stdout.write('x'.repeat(65536)); setTimeout(() => {}, 2000)"
        ],
        commandOptions({ maxOutputBytes: 1024 })
      ),
      (error: unknown) => {
        assert.ok(error instanceof SupervisedProcessError)
        assert.equal(error.kind, 'output_limit')
        assert.ok(Buffer.byteLength(error.stdout, 'utf8') <= 1024)
        return true
      }
    )
  })

  it('propagates AbortSignal and waits until the tracked process is gone', async () => {
    const supervisor = new ProcessSupervisor('abort')
    const controller = new AbortController()
    const execution = supervisor.run(
      process.execPath,
      ['-e', 'setTimeout(() => {}, 10000)'],
      commandOptions({ taskId: 'task-1', signal: controller.signal })
    )
    await new Promise((resolve) => setTimeout(resolve, 100))
    assert.equal(supervisor.activeCount('task-1'), 1)
    controller.abort()
    await assert.rejects(
      execution,
      (error: unknown) =>
        error instanceof SupervisedProcessError && error.kind === 'aborted'
    )
    assert.equal(supervisor.activeCount('task-1'), 0)
  })

  it('cancels an in-flight OS resource sampler when the run settles', async () => {
    let signalSampleStarted!: () => void
    const sampleStarted = new Promise<void>((resolve) => {
      signalSampleStarted = resolve
    })
    let samplerAborted = false
    const supervisor = new ProcessSupervisor(
      'sampler-cancellation',
      undefined,
      async (_pid, signal) =>
        await new Promise<never>((_resolve, reject) => {
          signalSampleStarted()
          const abort = () => {
            samplerAborted = true
            const error = new Error('resource sampler cancelled')
            error.name = 'AbortError'
            reject(error)
          }
          if (signal?.aborted) abort()
          else signal?.addEventListener('abort', abort, { once: true })
        })
    )
    const execution = supervisor.run(
      process.execPath,
      ['-e', 'setTimeout(() => {}, 10000)'],
      commandOptions({ taskId: 'sampler-task', rssPollIntervalMs: 10 })
    )
    await sampleStarted
    await supervisor.stopByTaskId('sampler-task')
    await assert.rejects(
      execution,
      (error: unknown) =>
        error instanceof SupervisedProcessError && error.kind === 'aborted'
    )
    assert.equal(samplerAborted, true)
    assert.equal(supervisor.activeCount(), 0)
  })

  it('terminates a process tree when sampled RSS exceeds the hard budget', async () => {
    const supervisor = new ProcessSupervisor(
      'rss-limit',
      async () => 2 * 1024 * 1024
    )
    await assert.rejects(
      supervisor.run(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], {
        ...commandOptions(),
        maxRssBytes: 1024 * 1024,
        rssPollIntervalMs: 10
      }),
      (error: unknown) => {
        assert.ok(error instanceof SupervisedProcessError)
        assert.equal(error.kind, 'rss_limit')
        assert.equal(error.peakRssBytes, 2 * 1024 * 1024)
        return true
      }
    )
    assert.equal(supervisor.activeCount(), 0)
  })

  it('fails closed when the RSS monitor cannot enforce a configured limit', async () => {
    const supervisor = new ProcessSupervisor('rss-monitor', async () => {
      throw new Error('sampler unavailable')
    })
    await assert.rejects(
      supervisor.run(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], {
        ...commandOptions(),
        maxRssBytes: 1024 * 1024,
        rssPollIntervalMs: 10
      }),
      (error: unknown) =>
        error instanceof SupervisedProcessError &&
        error.kind === 'rss_monitor_error'
    )
    assert.equal(supervisor.activeCount(), 0)
  })

  it('bounds 20 simultaneous process-tree starts before spawning overflow children', async () => {
    const original = globalProcessResourceGovernor.getLimits()
    configureGlobalProcessResourceLimits({
      ...original,
      maxActiveTrees: 3,
      maxProcessCount: 3,
      maxAggregateRssBytes: 2 * 1024 * 1024 * 1024,
      pollIntervalMs: 25
    })
    const supervisor = new ProcessSupervisor('twenty-starts')
    try {
      const starts = Array.from({ length: 20 }, () =>
        supervisor.run(
          process.execPath,
          ['-e', 'setTimeout(() => process.exit(0), 250)'],
          commandOptions({ totalTimeoutMs: 10_000, noProgressTimeoutMs: 5_000 })
        )
      )
      const outcomes = await Promise.allSettled(starts)
      const rejected = outcomes.filter(
        (outcome) =>
          outcome.status === 'rejected' &&
          outcome.reason instanceof SupervisedProcessError &&
          outcome.reason.kind === 'global_process_limit'
      )
      assert.equal(rejected.length, 17)
      const snapshot = globalProcessResourceGovernor.snapshot()
      assert.equal(snapshot.activeTrees.current, 0)
      assert.equal(snapshot.activeTrees.peak, 3)
      assert.equal(snapshot.rejectedStarts, 17)
    } finally {
      await supervisor.stopAll()
      configureGlobalProcessResourceLimits(original)
    }
  })

  it('terminates on descendant-count ceilings', async () => {
    const original = globalProcessResourceGovernor.getLimits()
    configureGlobalProcessResourceLimits({
      ...original,
      maxActiveTrees: 1,
      maxProcessCount: 4,
      maxAggregateRssBytes: 512 * 1024 * 1024,
      maxProcessCountPerTree: 2,
      pollIntervalMs: 10
    })
    const countSupervisor = new ProcessSupervisor(
      'count-limit',
      undefined,
      async () => ({ rssBytes: 1, processCount: 3 })
    )
    try {
      await assert.rejects(
        countSupervisor.run(
          process.execPath,
          ['-e', 'setTimeout(() => {}, 10000)'],
          commandOptions({ totalTimeoutMs: 5_000, noProgressTimeoutMs: 5_000 })
        ),
        (error: unknown) =>
          error instanceof SupervisedProcessError &&
          error.kind === 'process_count_limit'
      )
      assert.ok(
        globalProcessResourceGovernor.snapshot().processCountTerminations >= 1
      )
    } finally {
      await countSupervisor.stopAll()
      configureGlobalProcessResourceLimits(original)
    }
  })

  it(
    'enforces native Windows ActiveProcessLimit without relying on sampled counts',
    { skip: process.platform !== 'win32' },
    async () => {
      const directory = mkdtempSync(join(tmpdir(), 'job-process-count-test-'))
      const violationMarker = join(directory, 'too-many-processes.txt')
      const childCode = 'setTimeout(() => {}, 5000)'
      const targetCode = [
        "const {spawn}=require('child_process')",
        `const marker=${JSON.stringify(violationMarker)}`,
        `const children=Array.from({length:3},()=>{const child=spawn(process.execPath,['-e',${JSON.stringify(childCode)}],{stdio:'ignore'});child.on('error',()=>{});return child})`,
        "setTimeout(()=>{if(children.every(child=>child.pid && child.exitCode===null))require('fs').writeFileSync(marker,'escaped');for(const child of children)child.kill();},500)",
        'setTimeout(()=>process.exit(0),750)'
      ].join(';')
      const supervisor = new ProcessSupervisor(
        'native-process-limit',
        undefined,
        async () => ({ rssBytes: 1, processCount: 1 })
      )
      try {
        await supervisor
          .run(process.execPath, ['-e', targetCode], {
            ...commandOptions({
              totalTimeoutMs: 10_000,
              noProgressTimeoutMs: 5_000
            }),
            maxProcessCount: 2
          })
          .catch(() => undefined)
        assert.equal(existsSync(violationMarker), false)
      } finally {
        await supervisor.stopAll()
        rmSync(directory, { recursive: true, force: true })
      }
    }
  )

  it(
    'enforces native Windows JobMemoryLimit without relying on sampled RSS',
    { skip: process.platform !== 'win32' },
    async () => {
      const directory = mkdtempSync(join(tmpdir(), 'job-memory-test-'))
      const violationMarker = join(directory, 'memory-limit-escaped.txt')
      const targetCode = [
        'const chunks=[]',
        "try{for(let index=0;index<64;index++)chunks.push(Buffer.alloc(8*1024*1024,1));require('fs').writeFileSync(" +
          `${JSON.stringify(violationMarker)},'escaped')}catch{}`,
        'setTimeout(()=>process.exit(0),750)'
      ].join(';')
      const supervisor = new ProcessSupervisor(
        'native-memory-limit',
        undefined,
        async () => ({ rssBytes: 1, processCount: 1 })
      )
      try {
        await supervisor
          .run(process.execPath, ['-e', targetCode], {
            ...commandOptions({
              totalTimeoutMs: 10_000,
              noProgressTimeoutMs: 5_000
            }),
            maxRssBytes: 128 * 1024 * 1024
          })
          .catch(() => undefined)
        assert.equal(existsSync(violationMarker), false)
      } finally {
        await supervisor.stopAll()
        rmSync(directory, { recursive: true, force: true })
      }
    }
  )

  it(
    'prevents a detached Windows descendant from surviving or writing after cancellation',
    { skip: process.platform !== 'win32' },
    async () => {
      const directory = mkdtempSync(join(tmpdir(), 'job-object-test-'))
      const pidFile = join(directory, 'descendant.pid')
      const writeMarker = join(directory, 'late-write.txt')
      const childCode = [
        `require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid))`,
        `setTimeout(() => require('fs').writeFileSync(${JSON.stringify(writeMarker)}, 'escaped'), 750)`,
        'setInterval(() => {}, 1000)'
      ].join(';')
      const parentCode = [
        `const child=require('child_process').spawn(process.execPath,['-e',${JSON.stringify(childCode)}],{detached:true,stdio:'ignore'})`,
        'child.unref()',
        "console.log('descendant-started')",
        'setInterval(() => {}, 1000)'
      ].join(';')
      const supervisor = new ProcessSupervisor('windows-descendant')
      const controller = new AbortController()
      let signalProgress!: () => void
      const progressed = new Promise<void>((resolve) => {
        signalProgress = resolve
      })
      try {
        const execution = supervisor.run(process.execPath, ['-e', parentCode], {
          ...commandOptions({
            noProgressTimeoutMs: 5000,
            totalTimeoutMs: 10000
          }),
          signal: controller.signal,
          onProgress: () => signalProgress()
        })
        await progressed
        for (let attempt = 0; attempt < 20 && !existsSync(pidFile); attempt++) {
          await new Promise((resolve) => setTimeout(resolve, 10))
        }
        assert.equal(existsSync(pidFile), true)
        controller.abort()
        await assert.rejects(
          execution,
          (error: unknown) =>
            error instanceof SupervisedProcessError && error.kind === 'aborted'
        )
        const descendantPid = Number(readFileSync(pidFile, 'utf8'))
        assert.throws(() => process.kill(descendantPid, 0))
        await new Promise((resolve) => setTimeout(resolve, 850))
        assert.equal(existsSync(writeMarker), false)
      } finally {
        await supervisor.stopAll()
        rmSync(directory, { recursive: true, force: true })
      }
    }
  )
})
