import { createHash } from 'crypto'
import { existsSync, statSync } from 'fs'
import { isAbsolute } from 'path'
import { query, queryOne, withTransaction, type DbClient } from '../db.js'
import { CURRENT_DATABASE_SCHEMA_VERSION } from '../schema-version.js'
import { parseArgvCommand } from '../utils/command-parser.js'
import { canonicalizeProjectPath, isValidProjectPath } from '../utils/paths.js'
import { isCanonicalPositiveBigIntId } from '../utils/positive-bigint-id.js'
import {
  canonicalJson,
  DEFAULT_RISK_POLICY,
  getRiskPolicyValidationError,
  sha256Json,
  type RiskPolicyDefinition
} from './risk-policy-service.js'
import {
  normalizeVerificationCommands,
  type VerificationCommand
} from './verification-profile-service.js'
import {
  resolveVerificationProfile,
  resolveVerificationProfileWithClient
} from './verification-baseline-service.js'

export const GOVERNANCE_PACK_SCHEMA = 'ai-factory/governance-pack/v1'
export const GOVERNANCE_PACK_EXPORT_SCHEMA =
  'ai-factory/governance-pack-export/v1'
export const GOVERNANCE_PACK_ACTIVATION_CONFIRMATION =
  'ACTIVATE_LOCAL_GOVERNANCE_PACK'
export const GOVERNANCE_PACK_RELAXATION_CONFIRMATION =
  'ALLOW_LOCAL_GOVERNANCE_RELAXATION'
export const GOVERNANCE_PACK_IMPACT_SCHEMA =
  'ai-factory/governance-pack-impact/v1'
/**
 * The v1 pack contract was introduced by migration 22. Keep built-in compatibility independent
 * from the application's latest schema: changing this value requires a new pack version rather
 * than silently changing the hash of an existing key/version pair during an application upgrade.
 */
export const GOVERNANCE_PACK_MINIMUM_DATABASE_SCHEMA = 22

const MAX_PACK_BYTES = 256 * 1024
const SAFE_SCRIPT_NAME =
  /^(?:test|build|lint|typecheck|check)(?::[a-z0-9._-]+)*$/i
// Pack commands are supply-chain input. Reject shell syntax even inside a quoted argv token:
// package managers may forward that token into their own script shell despite our shell:false spawn.
const PORTABLE_PACK_SHELL_SYNTAX = /[\0&|;<>\r\n`$^%!]/
const PACK_KEYS = [
  'schemaVersion',
  'packKey',
  'kind',
  'version',
  'name',
  'description',
  'explanations',
  'compatibility',
  'payload'
] as const
const RISK_POLICY_KEYS = [
  'repositoryAllow',
  'repositoryDeny',
  'protectedPaths',
  'maxDirectChangedFiles',
  'maxDirectChangedBytes',
  'minVerificationCommands',
  'disallowVerificationWaiver',
  'requireScopedPaths',
  'maxEstimatedCostUsd',
  'maxWallClockMs',
  'maxArtifactBytes'
] as const

export type GovernancePackKind = 'risk_policy' | 'verification_profile'
export type GovernancePackSource = 'builtin' | 'imported_untrusted'

export interface GovernancePackCompatibility {
  minimumDatabaseSchema: number
  maximumDatabaseSchema?: number
}

export interface RiskPolicyPackPayload {
  policy: RiskPolicyDefinition
}

export interface VerificationProfilePackPayload {
  profileName: string
  commands: VerificationCommand[]
}

export interface GovernancePackManifest {
  schemaVersion: typeof GOVERNANCE_PACK_SCHEMA
  packKey: string
  kind: GovernancePackKind
  version: string
  name: string
  description: string
  explanations: string[]
  compatibility: GovernancePackCompatibility
  payload: RiskPolicyPackPayload | VerificationProfilePackPayload
}

export interface GovernancePackExport {
  schemaVersion: typeof GOVERNANCE_PACK_EXPORT_SCHEMA
  manifestSha256: string
  manifest: GovernancePackManifest
}

export interface GovernancePackRecord {
  id: string
  packKey: string
  kind: GovernancePackKind
  version: string
  schemaVersion: string
  manifest: GovernancePackManifest
  manifestSha256: string
  source: GovernancePackSource
  createdBy: string
  createdAt: Date
}

export interface GovernancePackActivation {
  id: string
  packId: string
  targetKind: 'global' | 'repository'
  targetKey: string
  targetKeySha256: string
  expectedManifestSha256: string
  expectedImpactSha256: string
  previousGateSha256: string
  appliedPayloadSha256: string
  appliedResourceRef: string
  relaxations: string[]
  relaxationConfirmed: boolean
  activationReason: string
  activatedBy: string
  active: boolean
  createdAt: Date
  supersededAt?: Date
}

export interface GovernancePackActivationRequest {
  confirmation: string
  expectedManifestSha256: string
  expectedImpactSha256: string
  reason: string
  projectPath?: string
  relaxationConfirmation?: string
}

export interface GovernancePackPreview {
  manifest: GovernancePackManifest
  manifestSha256: string
  targetKind: 'global' | 'repository'
  requiresProjectPath: boolean
  importedDisposition: 'candidate_only'
  inheritedAuthorities: {
    directExecution: false
    verificationWaiver: false
    taskAuthorization: false
  }
  effects: string[]
  relaxations: string[]
  requiresRelaxationConfirmation: boolean
  activationReady: boolean
  targetKeySha256?: string
  currentGateSha256?: string
  impactSha256?: string
}

interface PackRow {
  id: string | number
  pack_key: string
  kind: GovernancePackKind
  version: string
  schema_version: string
  manifest_json: string | GovernancePackManifest
  manifest_sha256: string
  source: GovernancePackSource
  created_by: string
  created_at: Date | string
}

interface ActivationRow {
  id: string | number
  pack_id: string | number
  target_kind: 'global' | 'repository'
  target_key: string
  target_key_sha256: string
  expected_manifest_sha256: string
  expected_impact_sha256: string
  previous_gate_sha256: string
  applied_payload_sha256: string
  applied_resource_ref: string
  relaxations: string | string[]
  relaxation_confirmed: boolean | number
  activation_reason: string
  activated_by: string
  active: boolean | number
  created_at: Date | string
  superseded_at: Date | string | null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function assertExactKeys(
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[] = []
): void {
  const allowed = new Set([...required, ...optional])
  const unknown = Object.keys(value).filter((key) => !allowed.has(key))
  const missing = required.filter((key) => !(key in value))
  if (unknown.length > 0)
    throw new Error(`Unknown manifest fields: ${unknown.join(', ')}`)
  if (missing.length > 0)
    throw new Error(`Missing manifest fields: ${missing.join(', ')}`)
}

function assertTrimmedString(
  value: unknown,
  field: string,
  minimum: number,
  maximum: number
): asserts value is string {
  if (
    typeof value !== 'string' ||
    value.length < minimum ||
    value.length > maximum ||
    value !== value.trim() ||
    value.includes('\0')
  ) {
    throw new Error(
      `${field} must be a trimmed string between ${minimum} and ${maximum} characters`
    )
  }
}

function parseJson<T>(value: string | T): T {
  return typeof value === 'string' ? (JSON.parse(value) as T) : value
}

function sha256Text(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

function assertSafeRelativeArgument(argument: string): void {
  const normalized = argument.replace(/\\/g, '/')
  const assignedValue = normalized.includes('=')
    ? normalized.slice(normalized.indexOf('=') + 1)
    : normalized
  if (
    normalized.includes('\0') ||
    assignedValue.startsWith('/') ||
    /^[a-z]:\//i.test(assignedValue) ||
    assignedValue.split('/').includes('..') ||
    normalized.startsWith('@')
  ) {
    throw new Error(
      `Verification pack contains an unsafe argument: ${argument}`
    )
  }
}

function assertSafePackageScript(args: string[], executable: string): void {
  const [first, second, ...rest] = args
  let script: string | undefined
  let trailing: string[]
  if (first === 'run') {
    script = second
    trailing = rest
  } else {
    script = first
    trailing = args.slice(1)
  }
  if (!script || !SAFE_SCRIPT_NAME.test(script)) {
    throw new Error(
      `${executable} pack commands may only run test/build/lint/typecheck/check scripts`
    )
  }
  if (trailing.length > 0 && trailing[0] !== '--') {
    throw new Error(
      `${executable} pack command arguments must follow an explicit -- separator`
    )
  }
}

/**
 * Imported verification commands are an untrusted supply-chain input. Existing local profiles
 * intentionally support arbitrary argv executables, but portable packs use a much smaller grammar
 * until the operator explicitly recreates a custom profile outside the pack mechanism.
 */
export function assertSafePortableVerificationCommand(command: string): void {
  if (PORTABLE_PACK_SHELL_SYNTAX.test(command)) {
    throw new Error(
      'Portable verification pack commands cannot contain shell syntax'
    )
  }
  const parsed = parseArgvCommand(command)
  const normalizedExecutable = parsed.executable.replace(/\\/g, '/')
  if (
    (normalizedExecutable.includes('/') &&
      !normalizedExecutable.startsWith('./')) ||
    normalizedExecutable.slice(2).includes('/') ||
    normalizedExecutable.includes('..')
  ) {
    throw new Error(
      'Verification pack executables must be a bare command or a repository wrapper'
    )
  }
  const executable = normalizedExecutable.replace(/^\.\//, '').toLowerCase()
  for (const argument of parsed.args) assertSafeRelativeArgument(argument)

  if (
    ['npm', 'npm.cmd', 'pnpm', 'pnpm.cmd', 'yarn', 'yarn.cmd', 'bun'].includes(
      executable
    )
  ) {
    assertSafePackageScript(parsed.args, executable)
    return
  }
  if (executable === 'cargo') {
    const [operation, ...rest] = parsed.args
    if (!['test', 'check', 'clippy'].includes(operation || '')) {
      if (operation !== 'fmt' || !rest.includes('--check')) {
        throw new Error(
          'cargo pack commands are limited to test/check/clippy or fmt --check'
        )
      }
    }
    return
  }
  if (executable === 'go') {
    if (!['test', 'vet'].includes(parsed.args[0] || '')) {
      throw new Error('go pack commands are limited to test or vet')
    }
    if (parsed.args.some((argument) => /exec/i.test(argument))) {
      throw new Error(
        'go verification pack commands cannot override tool execution'
      )
    }
    return
  }
  if (['python', 'python.exe', 'python3', 'python3.exe'].includes(executable)) {
    if (
      parsed.args[0] !== '-m' ||
      !['pytest', 'unittest', 'mypy'].includes(parsed.args[1] || '')
    ) {
      throw new Error(
        'python pack commands require -m pytest, -m unittest, or -m mypy'
      )
    }
    return
  }
  if (['pytest', 'pytest.exe', 'mypy', 'mypy.exe'].includes(executable)) return
  if (['mvn', 'mvn.cmd', 'mvnw', 'mvnw.cmd'].includes(executable)) {
    const goals = parsed.args.filter((argument) => !argument.startsWith('-'))
    if (
      goals.length === 0 ||
      goals.some((goal) => !['test', 'verify'].includes(goal))
    ) {
      throw new Error('Maven pack commands are limited to test or verify goals')
    }
    if (parsed.args.some((argument) => ['-f', '--file'].includes(argument))) {
      throw new Error(
        'Maven verification packs cannot select an external project file'
      )
    }
    return
  }
  if (['gradle', 'gradle.bat', 'gradlew', 'gradlew.bat'].includes(executable)) {
    const tasks = parsed.args.filter((argument) => !argument.startsWith('-'))
    if (
      tasks.length === 0 ||
      tasks.some((task) => !['test', 'check', 'build'].includes(task))
    ) {
      throw new Error(
        'Gradle pack commands are limited to test/check/build tasks'
      )
    }
    if (
      parsed.args.some((argument) =>
        ['-i', '--init-script'].includes(argument.toLowerCase())
      )
    ) {
      throw new Error('Gradle verification packs cannot load an init script')
    }
    return
  }
  if (executable === 'dotnet' || executable === 'dotnet.exe') {
    if (!['test', 'build'].includes(parsed.args[0] || '')) {
      throw new Error('dotnet pack commands are limited to test or build')
    }
    return
  }
  if (['ruff', 'ruff.exe'].includes(executable) && parsed.args[0] === 'check')
    return
  throw new Error(
    `Executable is not allowed in a portable verification pack: ${parsed.executable}`
  )
}

function validateRiskPolicyPayload(value: unknown): RiskPolicyPackPayload {
  if (!isRecord(value)) throw new Error('risk_policy payload must be an object')
  assertExactKeys(value, ['policy'])
  if (!isRecord(value.policy))
    throw new Error('risk_policy payload.policy must be an object')
  assertExactKeys(value.policy, RISK_POLICY_KEYS)
  const invalid = getRiskPolicyValidationError(value.policy)
  if (invalid) throw new Error(`Risk policy pack is invalid: ${invalid}`)
  // Detach the validated manifest from a caller-owned request object before the first database
  // await. A retained in-process reference must not be able to alter the payload after hashing.
  const policy = structuredClone(
    value.policy
  ) as unknown as RiskPolicyDefinition
  const protectedPaths = new Set(
    policy.protectedPaths.map((path) => path.replace(/\\/g, '/'))
  )
  for (const required of ['.git/**', '.github/**', '.env*']) {
    if (!protectedPaths.has(required)) {
      throw new Error(`Risk policy pack must retain protected path ${required}`)
    }
  }
  if (!policy.disallowVerificationWaiver || !policy.requireScopedPaths) {
    throw new Error(
      'Risk policy packs cannot disable waiver or scoped-path safeguards'
    )
  }
  if (policy.minVerificationCommands < 1) {
    throw new Error(
      'Risk policy packs must require at least one verification command'
    )
  }
  for (const field of [
    'maxDirectChangedFiles',
    'maxDirectChangedBytes',
    'maxEstimatedCostUsd',
    'maxWallClockMs',
    'maxArtifactBytes'
  ] as const) {
    if (policy[field] > DEFAULT_RISK_POLICY[field]) {
      throw new Error(
        `Risk policy pack cannot exceed the built-in safety ceiling: ${field}`
      )
    }
  }
  return { policy }
}

function validateVerificationPayload(
  value: unknown
): VerificationProfilePackPayload {
  if (!isRecord(value))
    throw new Error('verification_profile payload must be an object')
  assertExactKeys(value, ['profileName', 'commands'])
  assertTrimmedString(value.profileName, 'payload.profileName', 1, 255)
  if (!Array.isArray(value.commands) || value.commands.length === 0) {
    throw new Error(
      'Verification profile packs must contain at least one command'
    )
  }
  for (const [index, raw] of value.commands.entries()) {
    if (!isRecord(raw))
      throw new Error(`payload.commands[${index}] must be an object`)
    assertExactKeys(raw, ['name', 'command', 'required', 'timeout'])
    if (raw.required !== true) {
      throw new Error(
        'Portable verification pack commands must all be required'
      )
    }
  }
  const commands = normalizeVerificationCommands(value.commands)
  const commandValues = commands.map((command) => command.command)
  if (new Set(commandValues).size !== commandValues.length) {
    throw new Error(
      'Verification profile packs cannot contain duplicate commands'
    )
  }
  for (const command of commands)
    assertSafePortableVerificationCommand(command.command)
  return { profileName: value.profileName, commands }
}

export function validateGovernancePackManifest(
  value: unknown
): GovernancePackManifest {
  if (!isRecord(value))
    throw new Error('Governance pack manifest must be an object')
  assertExactKeys(value, PACK_KEYS)
  if (value.schemaVersion !== GOVERNANCE_PACK_SCHEMA) {
    throw new Error(
      `Unsupported governance pack schema: ${String(value.schemaVersion)}`
    )
  }
  assertTrimmedString(value.packKey, 'packKey', 3, 160)
  if (!/^[a-z0-9][a-z0-9._/-]*$/.test(value.packKey)) {
    throw new Error(
      'packKey may contain lowercase letters, numbers, dot, underscore, slash, and dash'
    )
  }
  if (!['risk_policy', 'verification_profile'].includes(String(value.kind))) {
    throw new Error('kind must be risk_policy or verification_profile')
  }
  assertTrimmedString(value.version, 'version', 1, 64)
  if (!/^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/i.test(value.version)) {
    throw new Error('version must use semantic version syntax')
  }
  assertTrimmedString(value.name, 'name', 1, 160)
  assertTrimmedString(value.description, 'description', 1, 1000)
  if (
    !Array.isArray(value.explanations) ||
    value.explanations.length === 0 ||
    value.explanations.length > 20
  ) {
    throw new Error('explanations must contain between 1 and 20 entries')
  }
  for (const explanation of value.explanations) {
    assertTrimmedString(explanation, 'explanations[]', 1, 500)
  }
  if (!isRecord(value.compatibility))
    throw new Error('compatibility must be an object')
  assertExactKeys(
    value.compatibility,
    ['minimumDatabaseSchema'],
    ['maximumDatabaseSchema']
  )
  const minimum = Number(value.compatibility.minimumDatabaseSchema)
  const maximum =
    value.compatibility.maximumDatabaseSchema === undefined
      ? undefined
      : Number(value.compatibility.maximumDatabaseSchema)
  if (!Number.isSafeInteger(minimum) || minimum < 1) {
    throw new Error('minimumDatabaseSchema must be a positive safe integer')
  }
  if (
    maximum !== undefined &&
    (!Number.isSafeInteger(maximum) || maximum < minimum)
  ) {
    throw new Error(
      'maximumDatabaseSchema must be a safe integer no lower than the minimum'
    )
  }
  if (
    minimum > CURRENT_DATABASE_SCHEMA_VERSION ||
    (maximum !== undefined && maximum < CURRENT_DATABASE_SCHEMA_VERSION)
  ) {
    throw new Error(
      `Governance pack is incompatible with database schema ${CURRENT_DATABASE_SCHEMA_VERSION}`
    )
  }

  const kind = value.kind as GovernancePackKind
  const payload =
    kind === 'risk_policy'
      ? validateRiskPolicyPayload(value.payload)
      : validateVerificationPayload(value.payload)
  const manifest: GovernancePackManifest = {
    schemaVersion: GOVERNANCE_PACK_SCHEMA,
    packKey: value.packKey,
    kind,
    version: value.version,
    name: value.name,
    description: value.description,
    explanations: [...value.explanations] as string[],
    compatibility: {
      minimumDatabaseSchema: minimum,
      ...(maximum === undefined ? {} : { maximumDatabaseSchema: maximum })
    },
    payload
  }
  if (canonicalJson(manifest) !== canonicalJson(value)) {
    throw new Error(
      'Governance pack manifest must use explicit canonical field values'
    )
  }
  if (Buffer.byteLength(canonicalJson(manifest), 'utf8') > MAX_PACK_BYTES) {
    throw new Error(`Governance pack exceeds ${MAX_PACK_BYTES} bytes`)
  }
  return manifest
}

function sameStrings(
  left: readonly string[],
  right: readonly string[]
): boolean {
  const leftSet = new Set(left)
  const rightSet = new Set(right)
  return (
    leftSet.size === rightSet.size &&
    [...leftSet].every((value) => rightSet.has(value))
  )
}

export function getRiskPolicyPackRelaxations(
  current: RiskPolicyDefinition,
  proposed: RiskPolicyDefinition
): string[] {
  const relaxations: string[] = []
  if (
    current.disallowVerificationWaiver &&
    !proposed.disallowVerificationWaiver
  ) {
    relaxations.push('允许 Verification waiver')
  }
  if (current.requireScopedPaths && !proposed.requireScopedPaths) {
    relaxations.push('不再强制任务路径作用域')
  }
  if (proposed.minVerificationCommands < current.minVerificationCommands) {
    relaxations.push(
      `required verification 命令下限由 ${current.minVerificationCommands} 降至 ${proposed.minVerificationCommands}`
    )
  }
  for (const field of [
    'maxDirectChangedFiles',
    'maxDirectChangedBytes',
    'maxEstimatedCostUsd',
    'maxWallClockMs',
    'maxArtifactBytes'
  ] as const) {
    if (proposed[field] > current[field]) {
      relaxations.push(
        `${field} 由 ${current[field]} 放宽至 ${proposed[field]}`
      )
    }
  }
  const removedProtected = current.protectedPaths.filter(
    (path) => !proposed.protectedPaths.includes(path)
  )
  if (removedProtected.length > 0) {
    relaxations.push(`移除受保护路径：${removedProtected.join(', ')}`)
  }
  const removedDeny = current.repositoryDeny.filter(
    (path) => !proposed.repositoryDeny.includes(path)
  )
  if (removedDeny.length > 0)
    relaxations.push(`移除仓库 deny：${removedDeny.join(', ')}`)
  // Glob containment is deliberately not guessed. Any changed non-empty allow list receives the
  // stronger confirmation because a syntactically different pattern may broaden its match set.
  if (
    current.repositoryAllow.length > 0 &&
    !sameStrings(current.repositoryAllow, proposed.repositoryAllow)
  ) {
    relaxations.push('变更非空仓库 allow 列表（模式包含关系无法安全自动证明）')
  }
  return relaxations
}

export function getVerificationPackRelaxations(
  current: readonly VerificationCommand[],
  proposed: readonly VerificationCommand[]
): string[] {
  const proposedRequired = new Map(
    proposed
      .filter((command) => command.required)
      .map((command) => [command.command, command] as const)
  )
  const relaxations: string[] = []
  for (const command of current.filter((candidate) => candidate.required)) {
    const replacement = proposedRequired.get(command.command)
    if (!replacement) {
      relaxations.push(
        `移除 required verification 命令：${command.name} (${command.command})`
      )
    } else if (replacement.timeout > command.timeout) {
      relaxations.push(
        `required verification 超时由 ${command.timeout}ms 放宽至 ${replacement.timeout}ms：${command.command}`
      )
    }
  }
  return relaxations
}

function buildPackPreview(
  manifest: GovernancePackManifest,
  relaxations: string[] = [],
  activationContext?: {
    targetKeySha256: string
    currentGateSha256: string
  }
): GovernancePackPreview {
  const effects =
    manifest.kind === 'risk_policy'
      ? [
          '显式激活后复用相同内容的已有全局风险策略版本，或创建一个新版本',
          '不会开启任务级 direct execution，写入 admission 仍会重评估策略'
        ]
      : [
          `显式激活后为一个本机仓库写入 ${
            (manifest.payload as VerificationProfilePackPayload).commands.length
          } 条 required Verification 命令`,
          'Profile 变化会使旧验证证据与 waiver 失效'
        ]
  const manifestSha256 = sha256Json(manifest)
  const impactSha256 = activationContext
    ? sha256Json({
        schemaVersion: GOVERNANCE_PACK_IMPACT_SCHEMA,
        manifestSha256,
        targetKind: manifest.kind === 'risk_policy' ? 'global' : 'repository',
        targetKeySha256: activationContext.targetKeySha256,
        currentGateSha256: activationContext.currentGateSha256,
        proposedPayloadSha256: sha256Json(manifest.payload),
        relaxations
      })
    : undefined
  return {
    manifest,
    manifestSha256,
    targetKind: manifest.kind === 'risk_policy' ? 'global' : 'repository',
    requiresProjectPath: manifest.kind === 'verification_profile',
    importedDisposition: 'candidate_only',
    inheritedAuthorities: {
      directExecution: false,
      verificationWaiver: false,
      taskAuthorization: false
    },
    effects,
    relaxations,
    requiresRelaxationConfirmation: relaxations.length > 0,
    activationReady: Boolean(activationContext && impactSha256),
    ...(activationContext && impactSha256
      ? {
          targetKeySha256: activationContext.targetKeySha256,
          currentGateSha256: activationContext.currentGateSha256,
          impactSha256
        }
      : {})
  }
}

/** Validate an export or bare manifest without writing a candidate row. */
export function previewGovernancePackInput(
  value: unknown
): GovernancePackPreview {
  const manifest =
    isRecord(value) && value.schemaVersion === GOVERNANCE_PACK_EXPORT_SCHEMA
      ? validateGovernancePackExport(value).manifest
      : validateGovernancePackManifest(value)
  return buildPackPreview(manifest)
}

function buildManifest(
  input: Omit<GovernancePackManifest, 'schemaVersion' | 'compatibility'>
): GovernancePackManifest {
  return validateGovernancePackManifest({
    schemaVersion: GOVERNANCE_PACK_SCHEMA,
    compatibility: {
      minimumDatabaseSchema: GOVERNANCE_PACK_MINIMUM_DATABASE_SCHEMA
    },
    ...input
  })
}

export const BUILTIN_GOVERNANCE_PACKS: readonly GovernancePackManifest[] = [
  buildManifest({
    packKey: 'builtin/risk-balanced',
    kind: 'risk_policy',
    version: '1.0.0',
    name: '本地无人值守平衡策略',
    description: '保留默认受保护路径、验证覆盖、作用域和资源预算上限。',
    explanations: [
      '该包只更新风险策略，不开启任何任务的无需批准执行开关。',
      '现有授权、验证豁免与历史批准不会随包传播。',
      '每个写运行仍会在 admission 阶段按当前策略重评估。'
    ],
    payload: { policy: DEFAULT_RISK_POLICY }
  }),
  buildManifest({
    packKey: 'builtin/verification-node-standard',
    kind: 'verification_profile',
    version: '1.0.0',
    name: 'Node.js 标准质量门禁',
    description:
      '对明确包含对应 scripts 的 Node.js 仓库运行 test、build 与 lint。',
    explanations: [
      '全部命令均为 required，任何失败都会阻止审查收敛。',
      '激活前应确认目标仓库 package.json 定义了 test、build 与 lint scripts。',
      '命令以 executable + argv 运行，不经过 shell。'
    ],
    payload: {
      profileName: 'Pack: Node.js standard',
      commands: [
        {
          name: 'npm test',
          command: 'npm test',
          required: true,
          timeout: 120000
        },
        {
          name: 'npm build',
          command: 'npm run build',
          required: true,
          timeout: 180000
        },
        {
          name: 'npm lint',
          command: 'npm run lint',
          required: true,
          timeout: 180000
        }
      ]
    }
  })
]

function toPack(row: PackRow): GovernancePackRecord {
  const manifest = validateGovernancePackManifest(parseJson(row.manifest_json))
  const actualHash = sha256Json(manifest)
  if (actualHash !== row.manifest_sha256) {
    throw new Error(
      `Persisted governance pack ${row.id} failed manifest hash verification`
    )
  }
  if (
    manifest.packKey !== row.pack_key ||
    manifest.kind !== row.kind ||
    manifest.version !== row.version ||
    manifest.schemaVersion !== row.schema_version
  ) {
    throw new Error(
      `Persisted governance pack ${row.id} metadata does not match its manifest`
    )
  }
  return {
    id: String(row.id),
    packKey: row.pack_key,
    kind: row.kind,
    version: row.version,
    schemaVersion: row.schema_version,
    manifest,
    manifestSha256: row.manifest_sha256,
    source: row.source,
    createdBy: row.created_by,
    createdAt: new Date(row.created_at)
  }
}

function toActivation(row: ActivationRow): GovernancePackActivation {
  const id = String(row.id)
  const packId = String(row.pack_id)
  const relaxations = parseJson<unknown>(row.relaxations)
  const active = Boolean(row.active)
  const hasSupersededAt = row.superseded_at !== null
  const hashes = [
    row.target_key_sha256,
    row.expected_manifest_sha256,
    row.expected_impact_sha256,
    row.previous_gate_sha256,
    row.applied_payload_sha256
  ]
  const derivedImpactSha256 = sha256Json({
    schemaVersion: GOVERNANCE_PACK_IMPACT_SCHEMA,
    manifestSha256: row.expected_manifest_sha256,
    targetKind: row.target_kind,
    targetKeySha256: row.target_key_sha256,
    currentGateSha256: row.previous_gate_sha256,
    proposedPayloadSha256: row.applied_payload_sha256,
    relaxations
  })
  if (
    !isCanonicalPositiveBigIntId(id) ||
    !isCanonicalPositiveBigIntId(packId) ||
    hashes.some((hash) => !/^[0-9a-f]{64}$/.test(hash)) ||
    derivedImpactSha256 !== row.expected_impact_sha256 ||
    sha256Text(row.target_key) !== row.target_key_sha256 ||
    !Array.isArray(relaxations) ||
    relaxations.some(
      (item) =>
        typeof item !== 'string' ||
        !item.trim() ||
        item.length > 1000 ||
        item !== item.trim()
    ) ||
    Boolean(row.relaxation_confirmed) !== relaxations.length > 0 ||
    (active ? hasSupersededAt : !hasSupersededAt) ||
    (row.target_kind === 'global'
      ? row.target_key !== 'risk-policy' ||
        !/^risk-policy:v[1-9]\d*$/.test(row.applied_resource_ref)
      : !isAbsolute(row.target_key) ||
        row.applied_resource_ref !== `verification-profile:${row.target_key}`)
  ) {
    throw new Error(
      `Persisted governance pack activation ${id} failed integrity validation`
    )
  }
  return {
    id,
    packId,
    targetKind: row.target_kind,
    targetKey: row.target_key,
    targetKeySha256: row.target_key_sha256,
    expectedManifestSha256: row.expected_manifest_sha256,
    expectedImpactSha256: row.expected_impact_sha256,
    previousGateSha256: row.previous_gate_sha256,
    appliedPayloadSha256: row.applied_payload_sha256,
    appliedResourceRef: row.applied_resource_ref,
    relaxations,
    relaxationConfirmed: Boolean(row.relaxation_confirmed),
    activationReason: row.activation_reason,
    activatedBy: row.activated_by,
    active,
    createdAt: new Date(row.created_at),
    ...(row.superseded_at ? { supersededAt: new Date(row.superseded_at) } : {})
  }
}

async function storePackWithClient(
  client: DbClient,
  manifest: GovernancePackManifest,
  source: GovernancePackSource,
  actor: string
): Promise<GovernancePackRecord> {
  const hash = sha256Json(manifest)
  const existing = await client.queryOne<PackRow>(
    'SELECT * FROM governance_packs WHERE pack_key = ? AND version = ? FOR UPDATE',
    [manifest.packKey, manifest.version]
  )
  if (existing) {
    const stored = toPack(existing)
    if (stored.manifestSha256 !== hash || stored.source !== source) {
      throw new Error(
        `Governance pack key/version collision: ${manifest.packKey}@${manifest.version}`
      )
    }
    return stored
  }
  const result = await client.execute(
    `INSERT INTO governance_packs
     (pack_key, kind, version, schema_version, manifest_json, manifest_sha256, source, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      manifest.packKey,
      manifest.kind,
      manifest.version,
      manifest.schemaVersion,
      canonicalJson(manifest),
      hash,
      source,
      actor
    ]
  )
  return {
    id: String(result.insertId),
    packKey: manifest.packKey,
    kind: manifest.kind,
    version: manifest.version,
    schemaVersion: manifest.schemaVersion,
    manifest,
    manifestSha256: hash,
    source,
    createdBy: actor,
    createdAt: new Date()
  }
}

export async function ensureBuiltinGovernancePacks(): Promise<void> {
  await withTransaction(async (client) => {
    for (const manifest of BUILTIN_GOVERNANCE_PACKS) {
      await storePackWithClient(client, manifest, 'builtin', 'system')
    }
  })
}

export async function listGovernancePacks(
  filters: {
    kind?: GovernancePackKind
    source?: GovernancePackSource
  } = {}
): Promise<GovernancePackRecord[]> {
  const clauses: string[] = []
  const params: unknown[] = []
  if (filters.kind) {
    clauses.push('kind = ?')
    params.push(filters.kind)
  }
  if (filters.source) {
    clauses.push('source = ?')
    params.push(filters.source)
  }
  const rows = await query<PackRow>(
    `SELECT * FROM governance_packs${clauses.length ? ` WHERE ${clauses.join(' AND ')}` : ''}
     ORDER BY pack_key, version`,
    params
  )
  return rows.map(toPack)
}

export function validateGovernancePackExport(
  value: unknown
): GovernancePackExport {
  if (!isRecord(value))
    throw new Error('Governance pack export must be an object')
  assertExactKeys(value, ['schemaVersion', 'manifestSha256', 'manifest'])
  if (value.schemaVersion !== GOVERNANCE_PACK_EXPORT_SCHEMA) {
    throw new Error(
      `Unsupported governance pack export schema: ${String(value.schemaVersion)}`
    )
  }
  if (
    typeof value.manifestSha256 !== 'string' ||
    !/^[0-9a-f]{64}$/.test(value.manifestSha256)
  ) {
    throw new Error('manifestSha256 must be a lowercase SHA-256 digest')
  }
  const manifest = validateGovernancePackManifest(value.manifest)
  if (sha256Json(manifest) !== value.manifestSha256) {
    throw new Error('Governance pack export manifest hash mismatch')
  }
  return {
    schemaVersion: GOVERNANCE_PACK_EXPORT_SCHEMA,
    manifestSha256: value.manifestSha256,
    manifest
  }
}

export async function exportGovernancePack(
  id: string
): Promise<GovernancePackExport> {
  const row = await queryOne<PackRow>(
    'SELECT * FROM governance_packs WHERE id = ?',
    [id]
  )
  if (!row) throw new Error('Governance pack not found')
  const pack = toPack(row)
  return {
    schemaVersion: GOVERNANCE_PACK_EXPORT_SCHEMA,
    manifestSha256: pack.manifestSha256,
    manifest: pack.manifest
  }
}

export async function importGovernancePack(
  input: unknown,
  actor: string
): Promise<GovernancePackRecord> {
  const exported = validateGovernancePackExport(input)
  if (exported.manifest.packKey.startsWith('builtin/')) {
    throw new Error('Imported packs cannot use the reserved builtin/ namespace')
  }
  assertTrimmedString(actor, 'actor', 1, 128)
  return withTransaction((client) =>
    storePackWithClient(client, exported.manifest, 'imported_untrusted', actor)
  )
}

function normalizeActivationProjectPath(projectPath: unknown): string {
  if (
    typeof projectPath !== 'string' ||
    !projectPath.trim() ||
    !isAbsolute(projectPath) ||
    !existsSync(projectPath) ||
    !statSync(projectPath).isDirectory()
  ) {
    throw new Error(
      'projectPath must be an existing directory inside an allowed project root'
    )
  }
  const canonical = canonicalizeProjectPath(projectPath)
  if (!isValidProjectPath(canonical) || !statSync(canonical).isDirectory()) {
    throw new Error(
      'projectPath must be an existing directory inside an allowed project root'
    )
  }
  return canonical
}

function requireActivationProjectPath(projectPath: string | undefined): string {
  if (!projectPath)
    throw new Error('Verification profile pack activation requires projectPath')
  return projectPath
}

export async function previewGovernancePackActivation(
  id: string,
  projectPath?: string
): Promise<GovernancePackPreview> {
  const row = await queryOne<PackRow>(
    'SELECT * FROM governance_packs WHERE id = ?',
    [id]
  )
  if (!row) throw new Error('Governance pack not found')
  const pack = toPack(row)
  if (pack.kind === 'risk_policy') {
    if (projectPath !== undefined) {
      throw new Error('Risk policy pack preview cannot receive projectPath')
    }
    const currentRow = await queryOne<{
      policy_json: string | RiskPolicyDefinition
      policy_sha256: string
    }>(
      'SELECT policy_json, policy_sha256 FROM risk_policy_versions WHERE active = 1 ORDER BY version DESC LIMIT 1'
    )
    const currentPolicy = currentRow
      ? parseJson<RiskPolicyDefinition>(currentRow.policy_json)
      : DEFAULT_RISK_POLICY
    if (
      getRiskPolicyValidationError(currentPolicy) ||
      (currentRow && sha256Json(currentPolicy) !== currentRow.policy_sha256)
    ) {
      throw new Error(
        'Active risk policy is invalid or failed hash verification'
      )
    }
    const relaxations = getRiskPolicyPackRelaxations(
      currentPolicy,
      (pack.manifest.payload as RiskPolicyPackPayload).policy
    )
    return buildPackPreview(pack.manifest, relaxations, {
      targetKeySha256: sha256Text('risk-policy'),
      currentGateSha256:
        currentRow?.policy_sha256 || sha256Json(DEFAULT_RISK_POLICY)
    })
  }
  const target = normalizeActivationProjectPath(projectPath)
  const currentProfile = await resolveVerificationProfile(target)
  const relaxations = getVerificationPackRelaxations(
    currentProfile.commands,
    (pack.manifest.payload as VerificationProfilePackPayload).commands
  )
  return buildPackPreview(pack.manifest, relaxations, {
    targetKeySha256: sha256Text(target),
    currentGateSha256: currentProfile.profileSha256
  })
}

function validateActivationRequest(
  request: GovernancePackActivationRequest
): void {
  const allowed = new Set([
    'confirmation',
    'expectedManifestSha256',
    'expectedImpactSha256',
    'reason',
    'projectPath',
    'relaxationConfirmation'
  ])
  const unknown = Object.keys(request).filter((key) => !allowed.has(key))
  if (unknown.length > 0) {
    throw new Error(
      `Unknown governance pack activation fields: ${unknown.join(', ')}`
    )
  }
  if (request.confirmation !== GOVERNANCE_PACK_ACTIVATION_CONFIRMATION) {
    throw new Error(
      'Explicit local governance pack activation confirmation is required'
    )
  }
  if (!/^[0-9a-f]{64}$/.test(request.expectedManifestSha256)) {
    throw new Error('expectedManifestSha256 must be a lowercase SHA-256 digest')
  }
  if (!/^[0-9a-f]{64}$/.test(request.expectedImpactSha256)) {
    throw new Error('expectedImpactSha256 must be a lowercase SHA-256 digest')
  }
  assertTrimmedString(request.reason, 'reason', 10, 500)
}

async function applyRiskPolicyWithClient(
  client: DbClient,
  policy: RiskPolicyDefinition,
  actor: string
): Promise<{ payloadSha256: string; resourceRef: string }> {
  const policySha256 = sha256Json(policy)
  const payloadSha256 = sha256Json({ policy })
  await client.execute(
    'UPDATE risk_policy_versions SET active = 0 WHERE active = 1'
  )
  const existing = await client.queryOne<{
    id: string | number
    version: string | number
    policy_json: string | RiskPolicyDefinition
    policy_sha256: string
  }>(
    `SELECT id, version, policy_json, policy_sha256
       FROM risk_policy_versions WHERE policy_sha256 = ? FOR UPDATE`,
    [policySha256]
  )
  if (existing) {
    const persistedPolicy = parseJson<RiskPolicyDefinition>(
      existing.policy_json
    )
    if (
      getRiskPolicyValidationError(persistedPolicy) ||
      existing.policy_sha256 !== policySha256 ||
      sha256Json(persistedPolicy) !== policySha256 ||
      canonicalJson(persistedPolicy) !== canonicalJson(policy)
    ) {
      throw new Error(
        'Existing risk policy version failed payload and hash verification'
      )
    }
    await client.execute(
      'UPDATE risk_policy_versions SET active = 1 WHERE id = ?',
      [String(existing.id)]
    )
    return {
      payloadSha256,
      resourceRef: `risk-policy:v${existing.version}`
    }
  }
  const next = await client.queryOne<{ next_version: string | number }>(
    'SELECT COALESCE(MAX(version), 0) + 1 AS next_version FROM risk_policy_versions FOR UPDATE'
  )
  const version = Number(next?.next_version || 1)
  await client.execute(
    `INSERT INTO risk_policy_versions
     (version, policy_json, policy_sha256, active, created_by) VALUES (?, ?, ?, 1, ?)`,
    [version, canonicalJson(policy), policySha256, actor]
  )
  return { payloadSha256, resourceRef: `risk-policy:v${version}` }
}

async function applyVerificationProfileWithClient(
  client: DbClient,
  projectPath: string,
  payload: VerificationProfilePackPayload
): Promise<{ payloadSha256: string; resourceRef: string }> {
  await client.execute(
    `INSERT INTO verification_profiles (project_path, name, commands)
     VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE name = VALUES(name), commands = VALUES(commands),
       updated_at = UTC_TIMESTAMP(3)`,
    [projectPath, payload.profileName, JSON.stringify(payload.commands)]
  )
  return {
    payloadSha256: sha256Json(payload),
    resourceRef: `verification-profile:${projectPath}`
  }
}

async function getActivationStateWithClient(
  client: DbClient,
  pack: GovernancePackRecord,
  projectPath?: string
): Promise<{ relaxations: string[]; currentGateSha256: string }> {
  if (pack.kind === 'risk_policy') {
    const row = await client.queryOne<{
      policy_json: string | RiskPolicyDefinition
      policy_sha256: string
    }>(
      'SELECT policy_json, policy_sha256 FROM risk_policy_versions WHERE active = 1 ORDER BY version DESC LIMIT 1 FOR UPDATE'
    )
    const current = row
      ? parseJson<RiskPolicyDefinition>(row.policy_json)
      : DEFAULT_RISK_POLICY
    const invalid = getRiskPolicyValidationError(current)
    if (invalid || (row && sha256Json(current) !== row.policy_sha256)) {
      throw new Error(
        'Active risk policy is invalid or failed hash verification'
      )
    }
    return {
      relaxations: getRiskPolicyPackRelaxations(
        current,
        (pack.manifest.payload as RiskPolicyPackPayload).policy
      ),
      currentGateSha256: row?.policy_sha256 || sha256Json(DEFAULT_RISK_POLICY)
    }
  }
  const currentProfile = await resolveVerificationProfileWithClient(
    client,
    requireActivationProjectPath(projectPath)
  )
  return {
    relaxations: getVerificationPackRelaxations(
      currentProfile.commands,
      (pack.manifest.payload as VerificationProfilePackPayload).commands
    ),
    currentGateSha256: currentProfile.profileSha256
  }
}

export async function activateGovernancePack(
  id: string,
  request: GovernancePackActivationRequest,
  actor: string
): Promise<GovernancePackActivation> {
  validateActivationRequest(request)
  assertTrimmedString(actor, 'actor', 1, 128)
  const projectPath =
    request.projectPath === undefined
      ? undefined
      : normalizeActivationProjectPath(request.projectPath)

  return withTransaction(async (client) => {
    const row = await client.queryOne<PackRow>(
      'SELECT * FROM governance_packs WHERE id = ? FOR UPDATE',
      [id]
    )
    if (!row) throw new Error('Governance pack not found')
    const pack = toPack(row)
    if (pack.manifestSha256 !== request.expectedManifestSha256) {
      throw new Error(
        'Governance pack changed after review; reload and confirm the current hash'
      )
    }

    const targetKind = pack.kind === 'risk_policy' ? 'global' : 'repository'
    if (pack.kind === 'risk_policy' && projectPath) {
      throw new Error(
        'Risk policy packs use the global target and cannot receive projectPath'
      )
    }
    if (pack.kind === 'verification_profile' && !projectPath) {
      throw new Error(
        'Verification profile pack activation requires projectPath'
      )
    }
    const targetKey =
      targetKind === 'global'
        ? 'risk-policy'
        : requireActivationProjectPath(projectPath)
    const targetKeySha256 = sha256Text(targetKey)
    await client.query(
      `SELECT id FROM governance_pack_activations
       WHERE target_kind = ? AND target_key_sha256 = ? AND target_key = ? AND active = 1 FOR UPDATE`,
      [targetKind, targetKeySha256, targetKey]
    )

    const activationState = await getActivationStateWithClient(
      client,
      pack,
      projectPath
    )
    const relaxations = activationState.relaxations
    const impactSha256 = sha256Json({
      schemaVersion: GOVERNANCE_PACK_IMPACT_SCHEMA,
      manifestSha256: pack.manifestSha256,
      targetKind,
      targetKeySha256,
      currentGateSha256: activationState.currentGateSha256,
      proposedPayloadSha256: sha256Json(pack.manifest.payload),
      relaxations
    })
    if (impactSha256 !== request.expectedImpactSha256) {
      throw new Error(
        'Governance impact changed after preview; reload and confirm the current gate'
      )
    }
    const relaxationConfirmed =
      relaxations.length > 0 &&
      request.relaxationConfirmation === GOVERNANCE_PACK_RELAXATION_CONFIRMATION
    if (relaxations.length > 0 && !relaxationConfirmed) {
      throw new Error(
        `Pack activation would relax current governance and requires the stronger local confirmation: ${relaxations.join('；')}`
      )
    }

    const applied =
      pack.kind === 'risk_policy'
        ? await applyRiskPolicyWithClient(
            client,
            (pack.manifest.payload as RiskPolicyPackPayload).policy,
            actor
          )
        : await applyVerificationProfileWithClient(
            client,
            requireActivationProjectPath(projectPath),
            pack.manifest.payload as VerificationProfilePackPayload
          )
    await client.execute(
      `UPDATE governance_pack_activations
       SET active = 0, superseded_at = UTC_TIMESTAMP(3)
       WHERE target_kind = ? AND target_key_sha256 = ? AND target_key = ? AND active = 1`,
      [targetKind, targetKeySha256, targetKey]
    )
    const result = await client.execute(
      `INSERT INTO governance_pack_activations
       (pack_id, target_kind, target_key, target_key_sha256, expected_manifest_sha256,
        expected_impact_sha256, previous_gate_sha256, applied_payload_sha256,
        applied_resource_ref, relaxations, relaxation_confirmed, activation_reason,
        activated_by, active)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
      [
        pack.id,
        targetKind,
        targetKey,
        targetKeySha256,
        request.expectedManifestSha256,
        request.expectedImpactSha256,
        activationState.currentGateSha256,
        applied.payloadSha256,
        applied.resourceRef,
        canonicalJson(relaxations),
        relaxationConfirmed ? 1 : 0,
        request.reason,
        actor
      ]
    )
    return {
      id: String(result.insertId),
      packId: pack.id,
      targetKind,
      targetKey,
      targetKeySha256,
      expectedManifestSha256: request.expectedManifestSha256,
      expectedImpactSha256: request.expectedImpactSha256,
      previousGateSha256: activationState.currentGateSha256,
      appliedPayloadSha256: applied.payloadSha256,
      appliedResourceRef: applied.resourceRef,
      relaxations,
      relaxationConfirmed,
      activationReason: request.reason,
      activatedBy: actor,
      active: true,
      createdAt: new Date()
    }
  })
}

export async function listGovernancePackActivations(
  filters: {
    activeOnly?: boolean
    targetKind?: 'global' | 'repository'
    targetKey?: string
  } = {}
): Promise<GovernancePackActivation[]> {
  const clauses: string[] = []
  const params: unknown[] = []
  if (filters.activeOnly) clauses.push('active = 1')
  if (filters.targetKind) {
    clauses.push('target_kind = ?')
    params.push(filters.targetKind)
  }
  if (filters.targetKey) {
    clauses.push('target_key_sha256 = ? AND target_key = ?')
    params.push(sha256Text(filters.targetKey), filters.targetKey)
  }
  const rows = await query<ActivationRow>(
    `SELECT * FROM governance_pack_activations${
      clauses.length ? ` WHERE ${clauses.join(' AND ')}` : ''
    } ORDER BY created_at DESC, id DESC`,
    params
  )
  return rows.map(toActivation)
}
