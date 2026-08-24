import { spawn, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, readlinkSync } from 'node:fs'
import { isAbsolute, relative, resolve } from 'node:path'
import { canonicalJson, sha256 } from './task-audit-service.js'
import {
  WorkspaceArtifactLimitError,
  WorkspaceArtifactWriter,
  storeWorkspaceArtifactBuffer,
  storeWorkspaceArtifactFile,
  type StoredWorkspaceArtifact
} from './workspace-artifact-store.js'
import {
  computeWorkspaceSnapshotId,
  type WorkspaceArtifactRef,
  type WorkspaceIgnoredPolicySource,
  type WorkspaceSnapshotManifest,
  type WorkspaceTrackedChange,
  type WorkspaceUntrackedEntry
} from './workspace-snapshot-service.js'
import { buildRepositoryToolEnvironment } from './child-environment-policy.js'

const STRUCTURED_GIT_OUTPUT_LIMIT = 16 * 1024 * 1024
const DISPLAY_PREFIX_LIMIT = 100_000
const GIT_TIMEOUT_MS = 60_000

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function refOf(artifact: StoredWorkspaceArtifact): WorkspaceArtifactRef {
  return {
    sha256: artifact.sha256,
    sizeBytes: artifact.sizeBytes,
    mediaType: artifact.mediaType
  }
}

function decodeUtf8Fatal(bytes: Buffer, label: string): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw new Error(`${label} contains a path that is not valid UTF-8`)
  }
}

function gitCommit(workingDirectory: string, revision: string): string {
  return execFileSync('git', ['rev-parse', '--verify', `${revision}^{commit}`], {
    cwd: workingDirectory,
    encoding: 'utf8',
    timeout: 5_000,
    maxBuffer: 1024 * 1024,
    windowsHide: true,
    env: buildRepositoryToolEnvironment()
  })
    .trim()
    .toLowerCase()
}

async function collectBounded(
  stream: NodeJS.ReadableStream,
  maxBytes: number,
  label: string
): Promise<Buffer> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const value of stream) {
    const chunk = Buffer.isBuffer(value)
      ? value
      : typeof value === 'string'
        ? Buffer.from(value)
        : Buffer.from(value as Uint8Array)
    total += chunk.length
    if (total > maxBytes) throw new Error(`${label} exceeded ${maxBytes} bytes`)
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

export async function runGitBytes(
  workingDirectory: string,
  args: string[],
  maxBytes = STRUCTURED_GIT_OUTPUT_LIMIT,
  gitExecutable = 'git'
): Promise<Buffer> {
  let child: ReturnType<typeof spawn> | undefined
  let timer: NodeJS.Timeout | undefined
  let processPromises: Promise<unknown>[] = []
  try {
    const spawned = spawn(gitExecutable, args, {
      cwd: workingDirectory,
      windowsHide: true,
      env: buildRepositoryToolEnvironment(),
      stdio: ['ignore', 'pipe', 'pipe'] as const
    })
    child = spawned
    const exitPromise = new Promise<number | null>((resolve, reject) => {
      spawned.once('error', reject)
      spawned.once('close', resolve)
    })
    const stdoutPromise = collectBounded(spawned.stdout, maxBytes, 'git structured output')
    const stderrPromise = collectBounded(spawned.stderr, 1024 * 1024, 'git stderr')
    const completionPromise = Promise.all([
      stdoutPromise,
      stderrPromise,
      exitPromise,
    ] as const)
    processPromises = [stdoutPromise, stderrPromise, exitPromise, completionPromise]
    timer = setTimeout(() => spawned.kill('SIGKILL'), GIT_TIMEOUT_MS)
    timer.unref()
    const [output, stderr, code] = await completionPromise
    if (code !== 0) {
      throw new Error(`git ${args[0]} failed (${code}): ${stderr.toString('utf8').trim()}`)
    }
    return output
  } catch (error) {
    child?.kill('SIGKILL')
    await Promise.allSettled(processPromises)
    throw error
  } finally {
    if (timer) clearTimeout(timer)
  }
}

export async function runGitArtifact(
  workingDirectory: string,
  args: string[],
  mediaType: WorkspaceArtifactRef['mediaType'],
  maxBytes: number,
  prefixLimit = 0,
  gitExecutable = 'git'
): Promise<StoredWorkspaceArtifact & { prefix: Buffer; zeroBytes: number }> {
  const writer = new WorkspaceArtifactWriter(mediaType, maxBytes, prefixLimit)
  // Prepare the consumer before starting Git. On fast POSIX runners Git can exit while the
  // asynchronous CAS file open is still pending; attaching the stdout iterator afterwards can
  // then observe an empty stream and make the first capture disagree with the stability recheck.
  await writer.initialize()
  let child: ReturnType<typeof spawn> | undefined
  let timer: NodeJS.Timeout | undefined
  let processPromises: Promise<unknown>[] = []
  try {
    const spawned = spawn(gitExecutable, args, {
      cwd: workingDirectory,
      windowsHide: true,
      env: buildRepositoryToolEnvironment(),
      stdio: ['ignore', 'pipe', 'pipe'] as const
    })
    child = spawned
    const exitPromise = new Promise<number | null>((resolve, reject) => {
      spawned.once('error', reject)
      spawned.once('close', resolve)
    })
    const stdoutPromise = (async () => {
      for await (const value of spawned.stdout) await writer.write(value as Buffer)
    })()
    const stderrPromise = collectBounded(spawned.stderr, 1024 * 1024, 'git stderr')
    // Promise.all is created before yielding, so every process channel has a rejection handler
    // from birth. The individual promises remain available for deterministic failure draining.
    const completionPromise = Promise.all([
      stdoutPromise,
      stderrPromise,
      exitPromise
    ] as const)
    processPromises = [stdoutPromise, stderrPromise, exitPromise, completionPromise]
    timer = setTimeout(() => spawned.kill('SIGKILL'), GIT_TIMEOUT_MS)
    timer.unref()
    const [, stderr, code] = await completionPromise
    if (code !== 0) {
      throw new Error(`git ${args[0]} failed (${code}): ${stderr.toString('utf8').trim()}`)
    }
    return await writer.finish()
  } catch (error) {
    child?.kill('SIGKILL')
    await Promise.allSettled(processPromises)
    try {
      await writer.abort()
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        'Git artifact capture failed and its temporary artifact could not be cleaned',
        { cause: cleanupError }
      )
    }
    throw error
  } finally {
    if (timer) clearTimeout(timer)
  }
}

async function hashGit(
  workingDirectory: string,
  args: string[],
  maxBytes: number
): Promise<{ sha256: string; sizeBytes: number }> {
  const artifact = await runGitArtifact(
    workingDirectory,
    args,
    'application/octet-stream',
    maxBytes
  )
  return { sha256: artifact.sha256, sizeBytes: artifact.sizeBytes }
}

function parseNulPaths(bytes: Buffer, label: string): string[] {
  const text = decodeUtf8Fatal(bytes, label)
  const fields = text.split('\0')
  if (fields.at(-1) === '') fields.pop()
  if (fields.some(path => !path)) throw new Error(`${label} contains an empty path`)
  return fields.sort(compareCodeUnits)
}

function parseNameStatus(bytes: Buffer): {
  display: string
  paths: string[]
  changes: WorkspaceTrackedChange[]
} {
  const fields = decodeUtf8Fatal(bytes, 'tracked name-status').split('\0')
  if (fields.at(-1) === '') fields.pop()
  const display: string[] = []
  const paths: string[] = []
  const changes: WorkspaceTrackedChange[] = []
  for (let index = 0; index < fields.length; ) {
    const status = fields[index++]
    if (!status) throw new Error('Malformed git name-status output: missing status')
    const pathCount = /^[RC]/.test(status) ? 2 : 1
    const statusPaths = fields.slice(index, index + pathCount)
    if (statusPaths.length !== pathCount || statusPaths.some(path => !path)) {
      throw new Error(`Malformed git name-status output for status ${status}`)
    }
    index += pathCount
    paths.push(...statusPaths)
    display.push([status, ...statusPaths].join('\t'))
    changes.push({ status, paths: statusPaths })
  }
  return { display: display.join('\n'), paths, changes }
}

function hasDirtySubmodule(status: Buffer): boolean {
  const decoded = decodeUtf8Fatal(status, 'git porcelain status')
  return decoded.split('\0').some(line => {
    if (!line.startsWith('1 ') && !line.startsWith('2 ')) return false
    const submodule = line.split(' ', 4)[2] || ''
    return submodule.length === 4 && submodule[0] === 'S' && (submodule[2] !== '.' || submodule[3] !== '.')
  })
}

const DIFF_ARGS = (baseCommit: string) => [
  'diff',
  '--binary',
  '--full-index',
  '--no-color',
  '--no-ext-diff',
  '--no-textconv',
  '--no-renames',
  '--ignore-submodules=none',
  '--src-prefix=a/',
  '--dst-prefix=b/',
  baseCommit,
  '--'
]

const NAME_STATUS_ARGS = (baseCommit: string) => [
  'diff',
  '--name-status',
  '-z',
  '--no-renames',
  '--ignore-submodules=none',
  baseCommit,
  '--'
]

const STATUS_ARGS = [
  'status',
  '--porcelain=v2',
  '-z',
  '--untracked-files=all',
  '--ignore-submodules=none'
]
const UNTRACKED_ARGS = ['ls-files', '--others', '--exclude-standard', '-z']
const IGNORED_ARGS = ['ls-files', '--others', '--ignored', '--exclude-standard', '-z']
const GITIGNORE_SOURCES_ARGS = [
  'ls-files',
  '--cached',
  '--others',
  '--exclude-standard',
  '-z',
  '--',
  '.gitignore',
  ':(glob)**/.gitignore'
]

interface CapturedIgnoredPolicySources {
  sources: WorkspaceIgnoredPolicySource[]
  refs: WorkspaceArtifactRef[]
}

function optionalGlobalExcludesPath(workingDirectory: string): string | undefined {
  try {
    const output = execFileSync('git', ['config', '--path', '--get', 'core.excludesFile'], {
      cwd: workingDirectory,
      encoding: 'buffer',
      timeout: 5_000,
      maxBuffer: 1024 * 1024,
      windowsHide: true,
      env: buildRepositoryToolEnvironment()
    })
    const value = decodeUtf8Fatal(output, 'core.excludesFile').trim()
    if (!value) return undefined
    if (!isAbsolute(value)) {
      throw new Error('relative core.excludesFile cannot be safely bound to evidence')
    }
    return resolve(value)
  } catch (error: unknown) {
    const status = (error as { status?: number }).status
    if (status === 1) return undefined
    throw error
  }
}

function ignoredPolicySha256(sources: WorkspaceIgnoredPolicySource[]): string {
  return sha256(
    canonicalJson({
      mode: 'git-exclude-standard-v1',
      policyId: 'control-plane-git-standard-ignored-exclusion-v1',
      contentTreatment: 'excluded-by-bound-policy',
      sources: [...sources].sort((left, right) => compareCodeUnits(left.identifier, right.identifier))
    })
  )
}

async function captureIgnoredPolicySources(
  workingDirectory: string,
  maxBytes: number
): Promise<CapturedIgnoredPolicySources> {
  const repositoryIgnorePaths = parseNulPaths(
    await runGitBytes(workingDirectory, GITIGNORE_SOURCES_ARGS),
    'repository .gitignore source list'
  )
  const gitInfoPathBytes = await runGitBytes(workingDirectory, [
    'rev-parse',
    '--path-format=absolute',
    '--git-path',
    'info/exclude'
  ])
  const gitInfoPath = resolve(decodeUtf8Fatal(gitInfoPathBytes, 'git info exclude path').trim())
  const globalExcludesPath = optionalGlobalExcludesPath(workingDirectory)
  const sourceFiles: Array<{
    kind: WorkspaceIgnoredPolicySource['kind']
    identifier: string
    path: string
  }> = [
    ...repositoryIgnorePaths.map(path => ({
      kind: 'repository-gitignore' as const,
      identifier: `repository:${path}`,
      path: resolve(workingDirectory, path)
    })),
    {
      kind: 'git-info-exclude' as const,
      identifier: 'git-info:exclude',
      path: gitInfoPath
    },
    ...(globalExcludesPath
      ? [
          {
            kind: 'global-excludes-file' as const,
            identifier: `global:${sha256(globalExcludesPath)}`,
            path: globalExcludesPath
          }
        ]
      : [])
  ].sort((left, right) => compareCodeUnits(left.identifier, right.identifier))
  const sources: WorkspaceIgnoredPolicySource[] = []
  const refs: WorkspaceArtifactRef[] = []
  let remaining = maxBytes
  for (const source of sourceFiles) {
    const fileStat = lstatSync(source.path)
    if (!fileStat.isFile()) {
      throw new Error(`ignored exclusion source is not a regular file: ${source.identifier}`)
    }
    const stored = await storeWorkspaceArtifactFile(
      source.path,
      'application/octet-stream',
      remaining
    )
    const artifact = refOf(stored)
    remaining -= artifact.sizeBytes
    refs.push(artifact)
    sources.push({ kind: source.kind, identifier: source.identifier, artifact })
  }
  return { sources, refs }
}

interface CapturedUntracked {
  entries: WorkspaceUntrackedEntry[]
  evidence: string[]
  refs: WorkspaceArtifactRef[]
  errors: string[]
}

async function captureUntracked(
  workingDirectory: string,
  paths: string[],
  remainingBytes: () => number
): Promise<CapturedUntracked> {
  const root = resolve(workingDirectory)
  const entries: WorkspaceUntrackedEntry[] = []
  const evidence: string[] = []
  const refs: WorkspaceArtifactRef[] = []
  const errors: string[] = []
  let displayRemaining = DISPLAY_PREFIX_LIMIT
  for (const path of paths) {
    const absolute = resolve(root, path)
    const within = relative(root, absolute)
    if (within.startsWith('..') || isAbsolute(within)) {
      errors.push(`untracked path escapes repository root: ${path}`)
      entries.push({ path, kind: 'unreadable', mode: null, sizeBytes: null, contentSha256: null, artifact: null })
      continue
    }
    try {
      const before = lstatSync(absolute)
      if (before.isSymbolicLink()) {
        const target = readlinkSync(absolute, { encoding: 'buffer' }) as Buffer
        const stored = await storeWorkspaceArtifactBuffer(target, 'application/octet-stream', remainingBytes())
        const artifact = refOf(stored)
        refs.push(artifact)
        const after = lstatSync(absolute)
        const afterTarget = readlinkSync(absolute, { encoding: 'buffer' }) as Buffer
        if (before.mode !== after.mode || !target.equals(afterTarget)) {
          throw new Error('symlink mutated while being captured')
        }
        entries.push({
          path,
          kind: 'symlink',
          mode: before.mode,
          sizeBytes: target.length,
          contentSha256: artifact.sha256,
          artifact
        })
        evidence.push(`## Untracked symlink: ${path} (target sha256:${artifact.sha256})`)
        continue
      }
      if (!before.isFile()) {
        entries.push({ path, kind: 'non_regular', mode: before.mode, sizeBytes: before.size, contentSha256: null, artifact: null })
        errors.push(`untracked entry is not a regular file: ${path}`)
        continue
      }
      if (before.size > remainingBytes()) {
        throw new WorkspaceArtifactLimitError(before.size, remainingBytes())
      }
      const stored = await storeWorkspaceArtifactFile(
        absolute,
        'application/octet-stream',
        remainingBytes(),
        Math.min(displayRemaining, DISPLAY_PREFIX_LIMIT)
      )
      const after = lstatSync(absolute)
      if (!after.isFile() || before.mode !== after.mode || before.size !== after.size) {
        throw new Error('file metadata mutated while being captured')
      }
      const artifact = refOf(stored)
      refs.push(artifact)
      entries.push({
        path,
        kind: 'file',
        mode: before.mode,
        sizeBytes: before.size,
        contentSha256: artifact.sha256,
        artifact
      })
      if (displayRemaining > 0) {
        if (stored.zeroBytes > 0) {
          evidence.push(`## Untracked binary file: ${path} (${before.size} bytes)`)
        } else {
          let excerpt: string | undefined
          try {
            excerpt = new TextDecoder('utf-8', { fatal: true }).decode(stored.prefix)
          } catch {
            // An invalid UTF-8 prefix is binary for display purposes; raw bytes remain preserved.
          }
          if (excerpt === undefined) evidence.push(`## Untracked binary file: ${path} (${before.size} bytes)`)
          else {
            displayRemaining -= stored.prefix.length
            evidence.push(`## Untracked file: ${path}\n\`\`\`\n${excerpt}\n\`\`\``)
          }
        }
      }
    } catch (error) {
      if (error instanceof WorkspaceArtifactLimitError) throw error
      errors.push(`untracked entry could not be captured: ${path}: ${error instanceof Error ? error.message : String(error)}`)
      entries.push({ path, kind: 'unreadable', mode: null, sizeBytes: null, contentSha256: null, artifact: null })
    }
  }
  return { entries, evidence, refs, errors }
}

async function verifyUntrackedAgain(
  workingDirectory: string,
  entries: WorkspaceUntrackedEntry[]
): Promise<boolean> {
  for (const entry of entries) {
    if (!entry.artifact) return false
    const absolute = resolve(workingDirectory, entry.path)
    try {
      const current = lstatSync(absolute)
      if (current.mode !== entry.mode) return false
      if (entry.kind === 'symlink') {
        const target = readlinkSync(absolute, { encoding: 'buffer' }) as Buffer
        if (
          target.length !== entry.sizeBytes ||
          createHash('sha256').update(target).digest('hex') !== entry.contentSha256
        ) return false
      } else if (entry.kind === 'file') {
        if (current.size !== entry.sizeBytes) return false
        const rehashed = await storeWorkspaceArtifactFile(
          absolute,
          'application/octet-stream',
          Number(entry.sizeBytes) + 1
        )
        if (rehashed.sha256 !== entry.contentSha256 || rehashed.sizeBytes !== entry.sizeBytes) return false
      } else return false
    } catch {
      return false
    }
  }
  return true
}

export interface WorkspaceCaptureResult {
  diffExcerpt: string
  changedFiles: string
  changedPaths: string[]
  untrackedFiles: string[]
  untrackedEvidence: string[]
  manifest: WorkspaceSnapshotManifest
  snapshotId?: string
}

export async function captureWorkspaceSnapshot(input: {
  workingDirectory: string
  baseCommit?: string
  runId?: string
  maxArtifactBytes: number
}): Promise<WorkspaceCaptureResult> {
  if (!input.baseCommit) throw new Error('workspace snapshot requires a persisted baseCommit')
  if (!input.runId || !/^[1-9]\d{0,18}$/.test(input.runId)) {
    throw new Error('workspace snapshot requires a persisted execute runId')
  }
  if (!Number.isSafeInteger(input.maxArtifactBytes) || input.maxArtifactBytes <= 0) {
    throw new Error('workspace snapshot maxArtifactBytes must be a positive safe integer')
  }
  const baseCommit = gitCommit(input.workingDirectory, input.baseCommit)
  const headBefore = gitCommit(input.workingDirectory, 'HEAD')
  const statusBefore = await runGitBytes(input.workingDirectory, STATUS_ARGS)
  if (hasDirtySubmodule(statusBefore)) throw new Error('dirty submodule blocks complete workspace evidence')

  const refs: WorkspaceArtifactRef[] = []
  const remaining = () => input.maxArtifactBytes - refs.reduce((sum, ref) => sum + ref.sizeBytes, 0)

  const ignoredPolicySources = await captureIgnoredPolicySources(
    input.workingDirectory,
    remaining()
  )
  refs.push(...ignoredPolicySources.refs)
  const ignoredPolicyHash = ignoredPolicySha256(ignoredPolicySources.sources)

  const diff = await runGitArtifact(
    input.workingDirectory,
    DIFF_ARGS(baseCommit),
    'application/vnd.git.diff',
    remaining(),
    DISPLAY_PREFIX_LIMIT
  )
  refs.push(refOf(diff))
  const nameStatus = await runGitArtifact(
    input.workingDirectory,
    NAME_STATUS_ARGS(baseCommit),
    'application/octet-stream',
    Math.min(remaining(), STRUCTURED_GIT_OUTPUT_LIMIT),
    STRUCTURED_GIT_OUTPUT_LIMIT
  )
  refs.push(refOf(nameStatus))
  const parsed = parseNameStatus(nameStatus.prefix)

  const untrackedBytes = await runGitBytes(input.workingDirectory, UNTRACKED_ARGS)
  const untrackedFiles = parseNulPaths(untrackedBytes, 'untracked file list')
  const capturedUntracked = await captureUntracked(input.workingDirectory, untrackedFiles, remaining)
  refs.push(...capturedUntracked.refs)

  const ignored = await runGitArtifact(
    input.workingDirectory,
    IGNORED_ARGS,
    'application/octet-stream',
    Math.min(remaining(), STRUCTURED_GIT_OUTPUT_LIMIT),
    STRUCTURED_GIT_OUTPUT_LIMIT
  )
  refs.push(refOf(ignored))
  const ignoredPaths = parseNulPaths(ignored.prefix, 'ignored exclusion set')

  const [
    diffAfter,
    nameStatusAfter,
    untrackedAfter,
    ignoredAfter,
    ignoredPolicySourcesAfter,
    statusAfter
  ] = await Promise.all([
    hashGit(input.workingDirectory, DIFF_ARGS(baseCommit), input.maxArtifactBytes),
    hashGit(input.workingDirectory, NAME_STATUS_ARGS(baseCommit), STRUCTURED_GIT_OUTPUT_LIMIT),
    runGitBytes(input.workingDirectory, UNTRACKED_ARGS),
    hashGit(input.workingDirectory, IGNORED_ARGS, STRUCTURED_GIT_OUTPUT_LIMIT),
    captureIgnoredPolicySources(input.workingDirectory, input.maxArtifactBytes),
    runGitBytes(input.workingDirectory, STATUS_ARGS)
  ])
  const headAfter = gitCommit(input.workingDirectory, 'HEAD')
  const untrackedPathsAfter = parseNulPaths(untrackedAfter, 'post-capture untracked file list')
  const untrackedStable = await verifyUntrackedAgain(input.workingDirectory, capturedUntracked.entries)
  const statusBeforeSha256 = sha256(
    canonicalJson({
      porcelain: createHash('sha256').update(statusBefore).digest('hex'),
      diff: diff.sha256,
      nameStatus: nameStatus.sha256,
      untrackedList: createHash('sha256').update(untrackedBytes).digest('hex'),
      ignored: ignored.sha256,
      ignoredPolicy: ignoredPolicyHash,
      untracked: capturedUntracked.entries
    })
  )
  const statusAfterSha256 = sha256(
    canonicalJson({
      porcelain: createHash('sha256').update(statusAfter).digest('hex'),
      diff: diffAfter.sha256,
      nameStatus: nameStatusAfter.sha256,
      untrackedList: createHash('sha256').update(untrackedAfter).digest('hex'),
      ignored: ignoredAfter.sha256,
      ignoredPolicy: ignoredPolicySha256(ignoredPolicySourcesAfter.sources),
      untracked: capturedUntracked.entries
    })
  )
  const errors = [...capturedUntracked.errors]
  if (headBefore !== headAfter) errors.push('HEAD changed during workspace capture')
  if (diff.sha256 !== diffAfter.sha256) errors.push('tracked diff changed during workspace capture')
  if (nameStatus.sha256 !== nameStatusAfter.sha256) errors.push('tracked name-status changed during workspace capture')
  if (canonicalJson(untrackedFiles) !== canonicalJson(untrackedPathsAfter)) {
    errors.push('untracked path set changed during workspace capture')
  }
  if (ignored.sha256 !== ignoredAfter.sha256) errors.push('ignored exclusion set changed during workspace capture')
  if (
    canonicalJson(ignoredPolicySources.sources) !==
    canonicalJson(ignoredPolicySourcesAfter.sources)
  ) {
    errors.push('ignored exclusion policy sources changed during workspace capture')
  }
  if (!untrackedStable) errors.push('untracked content changed during workspace capture')
  if (hasDirtySubmodule(statusAfter)) errors.push('dirty submodule detected after workspace capture')
  if (statusBeforeSha256 !== statusAfterSha256) errors.push('workspace status changed during capture')

  const manifest: WorkspaceSnapshotManifest = {
    format: 'ai-factory-workspace-snapshot-v3',
    algorithm: 'sha256',
    baseCommit,
    headCommit: headBefore,
    runId: input.runId,
    tracked: {
      binaryDiffSha256: diff.sha256,
      nameStatusSha256: nameStatus.sha256,
      binaryDiffArtifact: refOf(diff),
      nameStatusArtifact: refOf(nameStatus),
      changes: parsed.changes
    },
    ignoredPolicy: {
      mode: 'git-exclude-standard-v1',
      policyId: 'control-plane-git-standard-ignored-exclusion-v1',
      policySha256: ignoredPolicyHash,
      contentTreatment: 'excluded-by-bound-policy',
      sources: ignoredPolicySources.sources,
      ignoredPathsArtifact: refOf(ignored),
      ignoredPathCount: ignoredPaths.length
    },
    untracked: capturedUntracked.entries,
    workspaceArtifactBytes: refs.reduce((sum, ref) => sum + ref.sizeBytes, 0),
    stability: { headBefore, headAfter, statusBeforeSha256, statusAfterSha256 },
    complete: errors.length === 0,
    errors
  }
  const diffExcerpt = new TextDecoder('utf-8').decode(diff.prefix).trim()
  return {
    diffExcerpt,
    changedFiles: parsed.display,
    changedPaths: [...new Set([...parsed.paths, ...untrackedFiles])].sort(compareCodeUnits),
    untrackedFiles,
    untrackedEvidence: capturedUntracked.evidence,
    manifest,
    snapshotId: computeWorkspaceSnapshotId(manifest)
  }
}
