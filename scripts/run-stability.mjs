#!/usr/bin/env node

import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

function readOption(name, fallback) {
  const index = process.argv.indexOf(name)
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback
}

const iterations = Number(readOption('--iterations', '30'))
const command = readOption('--command', 'npm run check')
const reportPath = readOption('--report', '')
if (!Number.isInteger(iterations) || iterations < 1 || iterations > 100) {
  throw new Error('--iterations must be an integer between 1 and 100')
}

const startedAt = new Date()
const runs = []
for (let iteration = 1; iteration <= iterations; iteration++) {
  const runStartedAt = Date.now()
  process.stdout.write(`[stability ${iteration}/${iterations}] ${command}\n`)
  const result = spawnSync(command, {
    cwd: process.cwd(),
    env: process.env,
    shell: true,
    stdio: 'inherit'
  })
  runs.push({
    iteration,
    exitCode: result.status ?? 1,
    signal: result.signal || null,
    durationMs: Date.now() - runStartedAt
  })
  if (result.status !== 0) break
}

const report = {
  format: 'ai-factory-stability-v1',
  command,
  requestedIterations: iterations,
  completedIterations: runs.length,
  passedIterations: runs.filter(run => run.exitCode === 0).length,
  startedAt: startedAt.toISOString(),
  completedAt: new Date().toISOString(),
  runs
}
if (reportPath) {
  const absolute = resolve(reportPath)
  mkdirSync(dirname(absolute), { recursive: true })
  writeFileSync(absolute, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
}
process.stdout.write(`${JSON.stringify(report)}\n`)
if (report.passedIterations !== iterations) process.exitCode = 1
