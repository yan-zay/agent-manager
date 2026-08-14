import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  AgentConcurrencyGovernor,
  AgentCapacityError,
  AgentQueueError,
  agentConcurrencyGovernor,
  getGlobalProcessResourceSnapshot,
  getRuntimeResourceLimits,
  hasAgentInvocationCapacity,
  parseRuntimeResourceLimits,
  setRuntimeResourceLimits,
  type AgentQueuePersistence
} from './resource-governor.js'

describe('runtime resource limits', () => {
  it('uses bounded defaults and accepts explicit limits', () => {
    const defaults = parseRuntimeResourceLimits({})
    assert.equal(defaults.requestBodyBytes, 8 * 1024 * 1024)
    assert.equal(defaults.localWriteRequestsPerMinute, 120)
    assert.equal(defaults.agentOutputBytes, 8 * 1024 * 1024)
    assert.equal(defaults.globalAgentConcurrency, 3)
    assert.deepEqual(defaults.roleAgentConcurrency, { A: 1, B: 1, C: 1 })
    assert.equal(defaults.agentQueueMaxLength, 64)
    assert.equal(defaults.taskMaxTokens, 2_000_000)
    assert.equal(defaults.taskMaxEstimatedCostUsd, 100)
    assert.equal(defaults.taskMaxProcessRssBytes, 4 * 1024 * 1024 * 1024)
    assert.equal(defaults.globalMaxProcessTrees, 4)
    assert.equal(defaults.globalMaxProcessCount, 128)
    assert.equal(defaults.globalMaxAggregateRssBytes, 16 * 1024 * 1024 * 1024)
    assert.equal(defaults.processTreeMaxProcessCount, 32)

    const configured = parseRuntimeResourceLimits({
      AI_FACTORY_MAX_REQUEST_BODY_BYTES: '1048576',
      AI_FACTORY_MAX_AGENT_OUTPUT_BYTES: '2097152',
      AI_FACTORY_MAX_AGENT_CONCURRENCY: '4',
      AI_FACTORY_MAX_AGENT_CONCURRENCY_A: '2'
    })
    assert.equal(configured.requestBodyBytes, 1_048_576)
    assert.equal(configured.agentOutputBytes, 2_097_152)
    assert.equal(configured.globalAgentConcurrency, 4)
    assert.equal(configured.roleAgentConcurrency.A, 2)
  })

  it('parses every configurable limit and clamps each role to the global ceiling', () => {
    const configured = parseRuntimeResourceLimits({
      AI_FACTORY_MAX_REQUEST_BODY_BYTES: '1048576',
      AI_FACTORY_MAX_WRITE_REQUESTS_PER_MINUTE: '20',
      AI_FACTORY_MAX_AGENT_OUTPUT_BYTES: '2097152',
      AI_FACTORY_AGENT_NO_PROGRESS_TIMEOUT_MS: '2000',
      AI_FACTORY_VERIFICATION_NO_PROGRESS_TIMEOUT_MS: '3000',
      AI_FACTORY_SHUTDOWN_TIMEOUT_MS: '4000',
      AI_FACTORY_PROMPT_FILE_MAX_AGE_MS: '60000',
      AI_FACTORY_MAX_AGENT_CONCURRENCY: '2',
      AI_FACTORY_MAX_AGENT_CONCURRENCY_A: '4',
      AI_FACTORY_MAX_AGENT_CONCURRENCY_B: '2',
      AI_FACTORY_MAX_AGENT_CONCURRENCY_C: '1',
      AI_FACTORY_AGENT_QUEUE_MAX_LENGTH: '5',
      AI_FACTORY_AGENT_QUEUE_MAX_WAIT_MS: '500',
      AI_FACTORY_TASK_MAX_TOKENS: '5000',
      AI_FACTORY_TASK_MAX_ESTIMATED_COST_USD: '2.5',
      AI_FACTORY_TASK_MAX_WALL_CLOCK_MS: '6000',
      AI_FACTORY_TASK_MAX_ARTIFACT_BYTES: '1048576',
      AI_FACTORY_TASK_MAX_OUTPUT_BYTES: '65536',
      AI_FACTORY_TASK_MAX_PROCESS_RSS_BYTES: '67108864',
      AI_FACTORY_PROCESS_RSS_POLL_INTERVAL_MS: '100',
      AI_FACTORY_MAX_PROCESS_TREES: '4',
      AI_FACTORY_MAX_PROCESS_COUNT: '20',
      AI_FACTORY_MAX_AGGREGATE_RSS_BYTES: '536870912',
      AI_FACTORY_PROCESS_TREE_MAX_PROCESS_COUNT: '8'
    })
    assert.deepEqual(configured.roleAgentConcurrency, { A: 2, B: 2, C: 1 })
    assert.equal(configured.localWriteRequestsPerMinute, 20)
    assert.equal(configured.agentNoProgressTimeoutMs, 2_000)
    assert.equal(configured.verificationNoProgressTimeoutMs, 3_000)
    assert.equal(configured.shutdownTimeoutMs, 4_000)
    assert.equal(configured.promptFileMaxAgeMs, 60_000)
    assert.equal(configured.agentQueueMaxLength, 5)
    assert.equal(configured.agentQueueMaxWaitMs, 500)
    assert.equal(configured.taskMaxTokens, 5_000)
    assert.equal(configured.taskMaxEstimatedCostUsd, 2.5)
    assert.equal(configured.taskMaxWallClockMs, 6_000)
    assert.equal(configured.taskMaxArtifactBytes, 1_048_576)
    assert.equal(configured.taskMaxOutputBytes, 65_536)
    assert.equal(configured.taskMaxProcessRssBytes, 67_108_864)
    assert.equal(configured.processRssPollIntervalMs, 100)
    assert.equal(configured.globalMaxProcessTrees, 4)
    assert.equal(configured.globalMaxProcessCount, 20)
    assert.equal(configured.globalMaxAggregateRssBytes, 536_870_912)
    assert.equal(configured.processTreeMaxProcessCount, 8)

    assert.equal(
      parseRuntimeResourceLimits({ AI_FACTORY_MAX_AGENT_CONCURRENCY: '   ' })
        .globalAgentConcurrency,
      3
    )
  })

  it('fails startup on unsafe or malformed resource settings', () => {
    assert.throws(
      () =>
        parseRuntimeResourceLimits({
          AI_FACTORY_MAX_REQUEST_BODY_BYTES: 'unlimited'
        }),
      /AI_FACTORY_MAX_REQUEST_BODY_BYTES/
    )
    assert.throws(
      () =>
        parseRuntimeResourceLimits({ AI_FACTORY_MAX_AGENT_CONCURRENCY: '0' }),
      /AI_FACTORY_MAX_AGENT_CONCURRENCY/
    )
    assert.throws(
      () =>
        parseRuntimeResourceLimits({ AI_FACTORY_MAX_AGENT_CONCURRENCY: '33' }),
      /AI_FACTORY_MAX_AGENT_CONCURRENCY/
    )
    assert.throws(
      () =>
        parseRuntimeResourceLimits({ AI_FACTORY_MAX_AGENT_CONCURRENCY: '1.5' }),
      /AI_FACTORY_MAX_AGENT_CONCURRENCY/
    )
    assert.throws(
      () =>
        parseRuntimeResourceLimits({
          AI_FACTORY_TASK_MAX_ESTIMATED_COST_USD: 'NaN'
        }),
      /AI_FACTORY_TASK_MAX_ESTIMATED_COST_USD/
    )
    assert.throws(
      () =>
        parseRuntimeResourceLimits({
          AI_FACTORY_TASK_MAX_ESTIMATED_COST_USD: '0'
        }),
      /AI_FACTORY_TASK_MAX_ESTIMATED_COST_USD/
    )
    assert.throws(
      () =>
        parseRuntimeResourceLimits({
          AI_FACTORY_TASK_MAX_ESTIMATED_COST_USD: '1000001'
        }),
      /AI_FACTORY_TASK_MAX_ESTIMATED_COST_USD/
    )
    assert.throws(
      () => parseRuntimeResourceLimits({ AI_FACTORY_MAX_PROCESS_TREES: '0' }),
      /AI_FACTORY_MAX_PROCESS_TREES/
    )
    assert.throws(
      () =>
        parseRuntimeResourceLimits({ AI_FACTORY_MAX_PROCESS_COUNT: '4097' }),
      /AI_FACTORY_MAX_PROCESS_COUNT/
    )
    assert.throws(
      () =>
        parseRuntimeResourceLimits({ AI_FACTORY_MAX_AGGREGATE_RSS_BYTES: '1' }),
      /AI_FACTORY_MAX_AGGREGATE_RSS_BYTES/
    )
  })

  it('returns defensive runtime snapshots and applies an idle singleton reconfiguration', () => {
    const original = getRuntimeResourceLimits()
    const copy = getRuntimeResourceLimits()
    copy.roleAgentConcurrency.A = 16
    assert.equal(
      getRuntimeResourceLimits().roleAgentConcurrency.A,
      original.roleAgentConcurrency.A
    )

    const replacement = {
      ...original,
      globalAgentConcurrency: 2,
      roleAgentConcurrency: { A: 2, B: 1, C: 1 }
    }
    setRuntimeResourceLimits(replacement)
    assert.equal(getRuntimeResourceLimits().globalAgentConcurrency, 2)
    assert.equal(hasAgentInvocationCapacity('A'), true)
    const permit = agentConcurrencyGovernor.tryAcquire('A')
    assert.ok(permit)
    assert.throws(() => setRuntimeResourceLimits(original), /cannot change/)
    permit.release()
    setRuntimeResourceLimits(original)

    const processSnapshot = getGlobalProcessResourceSnapshot()
    assert.equal(processSnapshot.activeTrees.current, 0)
    assert.ok(processSnapshot.activeTrees.limit >= 1)
  })
})

describe('AgentConcurrencyGovernor', () => {
  const limits = {
    ...parseRuntimeResourceLimits({}),
    globalAgentConcurrency: 2,
    roleAgentConcurrency: { A: 1, B: 1, C: 1 }
  }

  function recordingPersistence(
    options: {
      rejectTransition?: 'admitted' | 'completed' | 'cancelled' | 'timed_out'
    } = {}
  ) {
    const events: string[] = []
    const persistence: AgentQueuePersistence = {
      async create(input) {
        events.push(
          `create:${input.status}:${input.reason || ''}:${input.projectKey || ''}`
        )
        return `queue-${events.length}`
      },
      async transition(_id, status, _waitMs, reason) {
        events.push(`transition:${status}:${reason || ''}`)
        if (options.rejectTransition === status)
          throw new Error(`injected ${status} failure`)
      }
    }
    return { events, persistence }
  }

  it('enforces both global and per-role limits without a wait queue', () => {
    const governor = new AgentConcurrencyGovernor(limits)
    const a = governor.tryAcquire('A')
    assert.ok(a)
    assert.equal(governor.tryAcquire('A'), undefined)
    const b = governor.tryAcquire('B')
    assert.ok(b)
    assert.equal(governor.tryAcquire('C'), undefined)
    assert.deepEqual(governor.snapshot().global, { active: 2, limit: 2 })

    a.release()
    a.release()
    const c = governor.tryAcquire('C')
    assert.ok(c)
    b.release()
    c.release()
    assert.equal(governor.snapshot().global.active, 0)
  })

  it('reconfigures only while idle and rejects both active and waiting states', async () => {
    const governor = new AgentConcurrencyGovernor(limits)
    governor.configure({
      ...limits,
      globalAgentConcurrency: 3,
      roleAgentConcurrency: { A: 2, B: 1, C: 1 }
    })
    assert.equal(governor.snapshot().global.limit, 3)
    const active = governor.tryAcquire('A')
    assert.ok(active)
    assert.throws(() => governor.configure(limits), /cannot change/)
    active.release()

    const noCapacity = new AgentConcurrencyGovernor({
      ...limits,
      globalAgentConcurrency: 0,
      roleAgentConcurrency: { A: 0, B: 0, C: 0 },
      agentQueueMaxWaitMs: 2_000
    })
    const controller = new AbortController()
    const waiting = noCapacity.acquire('A', { signal: controller.signal })
    assert.throws(() => noCapacity.configure(limits), /cannot change/)
    controller.abort()
    await assert.rejects(waiting, AgentQueueError)
  })

  it('persists immediate admission and completion and treats transition failure as fail-closed', async () => {
    const success = recordingPersistence()
    const governor = new AgentConcurrencyGovernor(limits)
    const permit = await governor.acquire('A', {
      taskId: '42',
      persistence: success.persistence
    })
    permit.release()
    await new Promise((resolve) => setImmediate(resolve))
    assert.deepEqual(success.events, [
      'create:waiting::task:42',
      'transition:admitted:',
      'transition:completed:'
    ])

    const failure = recordingPersistence({ rejectTransition: 'admitted' })
    const failedGovernor = new AgentConcurrencyGovernor(limits)
    await assert.rejects(
      failedGovernor.acquire('A', {
        taskId: '43',
        persistence: failure.persistence
      }),
      /injected admitted failure/
    )
    assert.equal(failedGovernor.snapshot().global.active, 0)
  })

  it('records cancellation before enqueue and queue overflow without mutating capacity', async () => {
    const cancelled = recordingPersistence()
    const alreadyAborted = new AbortController()
    alreadyAborted.abort()
    const governor = new AgentConcurrencyGovernor({
      ...limits,
      globalAgentConcurrency: 1,
      roleAgentConcurrency: { A: 1, B: 1, C: 1 },
      agentQueueMaxLength: 1
    })
    await assert.rejects(
      governor.acquire('A', {
        taskId: 'cancelled',
        signal: alreadyAborted.signal,
        persistence: cancelled.persistence
      }),
      (error: unknown) =>
        error instanceof AgentQueueError && error.code === 'cancelled'
    )
    assert.match(
      cancelled.events[0],
      /^create:cancelled:cancelled_before_enqueue:/
    )

    const first = await governor.acquire('A')
    const waiting = governor.acquire('B')
    const rejected = recordingPersistence()
    assert.equal(governor.canAccept('C'), false)
    await assert.rejects(
      governor.acquire('C', {
        taskId: 'overflow',
        persistence: rejected.persistence
      }),
      (error: unknown) =>
        error instanceof AgentQueueError && error.code === 'queue_full'
    )
    assert.match(rejected.events[0], /^create:rejected:queue_full:/)
    first.release()
    const admitted = await waiting
    admitted.release()
  })

  it('persists queued admission, timeout, and cancellation outcomes', async () => {
    const governor = new AgentConcurrencyGovernor({
      ...limits,
      globalAgentConcurrency: 1,
      roleAgentConcurrency: { A: 1, B: 1, C: 1 },
      agentQueueMaxLength: 3,
      agentQueueMaxWaitMs: 25
    })
    const first = await governor.acquire('A')
    const admittedStore = recordingPersistence()
    const queued = governor.acquire('B', {
      taskId: 'queued',
      persistence: admittedStore.persistence
    })
    first.release()
    const admitted = await queued
    admitted.release()
    await new Promise((resolve) => setImmediate(resolve))
    assert.deepEqual(admittedStore.events, [
      'create:waiting::task:queued',
      'transition:admitted:',
      'transition:completed:'
    ])

    const blocker = await governor.acquire('A')
    const timeoutStore = recordingPersistence()
    await assert.rejects(
      governor.acquire('B', {
        taskId: 'timeout',
        persistence: timeoutStore.persistence
      }),
      (error: unknown) =>
        error instanceof AgentQueueError && error.code === 'wait_timeout'
    )
    assert.match(
      timeoutStore.events.at(-1) || '',
      /^transition:timed_out:wait_timeout$/
    )

    const cancelledStore = recordingPersistence()
    const controller = new AbortController()
    const cancelled = governor.acquire('C', {
      taskId: 'cancel',
      signal: controller.signal,
      persistence: cancelledStore.persistence
    })
    controller.abort()
    await assert.rejects(
      cancelled,
      (error: unknown) =>
        error instanceof AgentQueueError && error.code === 'cancelled'
    )
    assert.match(
      cancelledStore.events.at(-1) || '',
      /^transition:cancelled:cancelled$/
    )
    blocker.release()
  })

  it('releases capacity when queued persistence fails and reports completion audit failures', async () => {
    const governor = new AgentConcurrencyGovernor({
      ...limits,
      globalAgentConcurrency: 1,
      roleAgentConcurrency: { A: 1, B: 1, C: 1 },
      agentQueueMaxLength: 2,
      agentQueueMaxWaitMs: 2_000
    })
    const first = await governor.acquire('A')
    const admissionFailure = recordingPersistence({
      rejectTransition: 'admitted'
    })
    const queued = governor.acquire('B', {
      taskId: 'queued-failure',
      persistence: admissionFailure.persistence
    })
    first.release()
    await assert.rejects(queued, /injected admitted failure/)
    assert.equal(governor.snapshot().global.active, 0)

    const completionFailure = recordingPersistence({
      rejectTransition: 'completed'
    })
    const warnings: string[] = []
    const originalWarn = console.warn
    console.warn = (message) => warnings.push(String(message))
    try {
      const permit = await governor.acquire('C', {
        taskId: 'completion-failure',
        persistence: completionFailure.persistence
      })
      permit.release()
      await new Promise((resolve) => setImmediate(resolve))
    } finally {
      console.warn = originalWarn
    }
    const serializedWarnings = warnings.join('\n')
    assert.equal(serializedWarnings.includes('injected completed failure'), false)
    const warning = JSON.parse(warnings[0]) as Record<string, unknown>
    assert.equal(warning.eventType, 'agent.queue_persistence_failed')
    assert.match(String(warning.errorSha256), /^[a-f0-9]{64}$/)
    assert.equal(governor.snapshot().global.active, 0)
  })

  it('propagates persistence failures while settling an aborted waiter without leaking it', async () => {
    const governor = new AgentConcurrencyGovernor({
      ...limits,
      globalAgentConcurrency: 1,
      roleAgentConcurrency: { A: 1, B: 1, C: 1 },
      agentQueueMaxLength: 2,
      agentQueueMaxWaitMs: 2_000
    })
    const first = await governor.acquire('A')
    const persistence = recordingPersistence({ rejectTransition: 'cancelled' })
    const controller = new AbortController()
    const waiting = governor.acquire('B', {
      taskId: 'cancel-failure',
      signal: controller.signal,
      persistence: persistence.persistence
    })
    controller.abort()
    await assert.rejects(waiting, /injected cancelled failure/)
    first.release()
    assert.equal(governor.snapshot().queue.length, 0)

    const preAborted = new AbortController()
    preAborted.abort()
    await assert.rejects(
      governor.acquire('C', { signal: preAborted.signal }),
      AgentQueueError
    )
  })

  it('closes the abort race while an asynchronous queue record is being created', async () => {
    const governor = new AgentConcurrencyGovernor(limits)
    const controller = new AbortController()
    let releaseCreate!: () => void
    const createGate = new Promise<void>((resolve) => {
      releaseCreate = resolve
    })
    const events: string[] = []
    const persistence: AgentQueuePersistence = {
      async create(input) {
        events.push(`create:${input.status}`)
        await createGate
        return 'delayed-row'
      },
      async transition(_id, status, _waitMs, reason) {
        events.push(`transition:${status}:${reason || ''}`)
      }
    }

    const pending = governor.acquire('A', {
      taskId: 'abort-during-persistence',
      signal: controller.signal,
      persistence
    })
    controller.abort()
    releaseCreate()

    await assert.rejects(
      pending,
      (error: unknown) =>
        error instanceof AgentQueueError && error.code === 'cancelled'
    )
    assert.deepEqual(events, [
      'create:waiting',
      'transition:cancelled:cancelled'
    ])
    assert.equal(governor.snapshot().global.active, 0)
    assert.equal(governor.snapshot().queue.length, 0)
    assert.equal(governor.snapshot().queue.cancelled, 1)
  })

  it('exposes a typed capacity error for direct admission callers', () => {
    const error = new AgentCapacityError('C')
    assert.equal(error.statusCode, 429)
    assert.match(error.message, /Agent C capacity/)
  })

  it('bounds 20 concurrent starts without leaking capacity', async () => {
    const governor = new AgentConcurrencyGovernor({
      ...limits,
      globalAgentConcurrency: 3,
      roleAgentConcurrency: { A: 3, B: 1, C: 1 },
      agentQueueMaxLength: 20,
      agentQueueMaxWaitMs: 2_000
    })
    let active = 0
    let maximumActive = 0
    const starts = Array.from({ length: 20 }, async (_, index) => {
      const permit = await governor.acquire('A', { taskId: String(index + 1) })
      active++
      maximumActive = Math.max(maximumActive, active)
      await new Promise((resolve) => setTimeout(resolve, 2))
      active--
      permit.release()
    })
    await Promise.all(starts)
    assert.equal(maximumActive, 3)
    assert.equal(governor.snapshot().global.active, 0)
    assert.equal(governor.snapshot().queue.length, 0)
    assert.equal(governor.snapshot().queue.admitted, 20)
  })

  it('serializes invocations for the same project while allowing a different project', async () => {
    const governor = new AgentConcurrencyGovernor({
      ...limits,
      globalAgentConcurrency: 3,
      roleAgentConcurrency: { A: 2, B: 2, C: 1 },
      agentQueueMaxLength: 8,
      agentQueueMaxWaitMs: 2_000
    })
    const first = await governor.acquire('A', {
      projectPath: 'D:/same-project'
    })
    let sameAdmitted = false
    const same = governor
      .acquire('B', { projectPath: 'D:/same-project' })
      .then((permit) => {
        sameAdmitted = true
        return permit
      })
    const other = await governor.acquire('B', {
      projectPath: 'D:/other-project'
    })
    await new Promise((resolve) => setTimeout(resolve, 10))
    assert.equal(sameAdmitted, false)
    other.release()
    first.release()
    const samePermit = await same
    samePermit.release()
    assert.equal(governor.snapshot().projects.active, 0)
  })

  it('removes cancelled waiters and does not leak their capacity', async () => {
    const governor = new AgentConcurrencyGovernor({
      ...limits,
      globalAgentConcurrency: 1,
      roleAgentConcurrency: { A: 1, B: 1, C: 1 },
      agentQueueMaxLength: 2,
      agentQueueMaxWaitMs: 2_000
    })
    const first = await governor.acquire('A')
    const controller = new AbortController()
    const waiting = governor.acquire('B', { signal: controller.signal })
    controller.abort()
    await assert.rejects(waiting, (error: unknown) => {
      return error instanceof AgentQueueError && error.code === 'cancelled'
    })
    first.release()
    const next = await governor.acquire('C')
    next.release()
    assert.equal(governor.snapshot().global.active, 0)
    assert.equal(governor.snapshot().queue.cancelled, 1)
  })

  it('times out bounded waiters and rejects overflow immediately', async () => {
    const governor = new AgentConcurrencyGovernor({
      ...limits,
      globalAgentConcurrency: 1,
      roleAgentConcurrency: { A: 1, B: 1, C: 1 },
      agentQueueMaxLength: 1,
      agentQueueMaxWaitMs: 20
    })
    const first = await governor.acquire('A')
    const waiting = governor.acquire('B')
    await assert.rejects(governor.acquire('C'), (error: unknown) => {
      return error instanceof AgentQueueError && error.code === 'queue_full'
    })
    await assert.rejects(waiting, (error: unknown) => {
      return error instanceof AgentQueueError && error.code === 'wait_timeout'
    })
    first.release()
    assert.equal(governor.snapshot().queue.rejected, 1)
    assert.equal(governor.snapshot().queue.timedOut, 1)
    assert.equal(governor.snapshot().global.active, 0)
  })
})
