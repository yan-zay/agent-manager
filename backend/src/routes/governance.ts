import { existsSync, realpathSync, statSync } from 'fs'
import { Router, type Request, type Response } from 'express'
import { getDefaultTaskResourceBudget } from '../services/task-resource-budget-service.js'
import { resolveVerificationProfile } from '../services/verification-baseline-service.js'
import {
  createTaskTemplate,
  evaluateRiskPolicy,
  getActiveRiskPolicy,
  getTaskTemplateMetrics,
  listTaskTemplates,
  normalizeTaskRiskContext,
  saveRiskPolicy,
  type RiskPolicyDefinition
} from '../services/risk-policy-service.js'
import { isValidProjectPath } from '../utils/paths.js'
import { getSafeErrorMessage } from '../utils/http.js'
import { error, success } from '../utils/result.js'
import type { TaskPathPolicy } from '../types/session.js'
import { isCanonicalPositiveBigIntId } from '../utils/positive-bigint-id.js'
import {
  activateGovernancePack,
  exportGovernancePack,
  importGovernancePack,
  listGovernancePackActivations,
  listGovernancePacks,
  previewGovernancePackActivation,
  previewGovernancePackInput,
  type GovernancePackKind,
  type GovernancePackSource
} from '../services/governance-pack-service.js'

export const governanceRouter = Router()

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function rejectUnknownRequestFields(
  value: Record<string, unknown>,
  allowed: readonly string[],
  label: string
): void {
  const allowlist = new Set(allowed)
  const unknown = Object.keys(value).filter((key) => !allowlist.has(key))
  if (unknown.length > 0) {
    throw new Error(`Unknown ${label} fields: ${unknown.join(', ')}`)
  }
}

function normalizePathPolicy(value: unknown): TaskPathPolicy {
  if (value === undefined) return { allow: [], deny: [] }
  if (!isRecord(value)) throw new Error('pathPolicy must be an object')
  const result: TaskPathPolicy = { allow: [], deny: [] }
  for (const key of ['allow', 'deny'] as const) {
    if (!Array.isArray(value[key]) || value[key].length > 50) {
      throw new Error(
        `pathPolicy.${key} must be an array with at most 50 entries`
      )
    }
    result[key] = value[key].map((item) => {
      if (typeof item !== 'string' || !item.trim() || item.length > 500) {
        throw new Error(`pathPolicy.${key} contains an invalid pattern`)
      }
      const normalized = item.trim().replace(/\\/g, '/').replace(/^\.\//, '')
      if (
        normalized.startsWith('/') ||
        /^[a-zA-Z]:\//.test(normalized) ||
        normalized.split('/').includes('..')
      ) {
        throw new Error(
          `pathPolicy.${key} patterns must be repository-relative`
        )
      }
      return normalized
    })
  }
  return result
}

async function assess(body: Record<string, unknown>) {
  const rawProjectPath =
    typeof body.projectPath === 'string' ? body.projectPath.trim() : ''
  if (!rawProjectPath || !isValidProjectPath(rawProjectPath)) {
    throw new Error('projectPath must be inside an allowed project root')
  }
  if (!existsSync(rawProjectPath) || !statSync(rawProjectPath).isDirectory()) {
    throw new Error('projectPath must be an existing directory')
  }
  const projectPath = realpathSync.native(rawProjectPath)
  const [policy, profile] = await Promise.all([
    getActiveRiskPolicy(),
    resolveVerificationProfile(projectPath)
  ])
  const defaults = getDefaultTaskResourceBudget()
  const requestedBudget = isRecord(body.budget) ? body.budget : {}
  const budget = {
    estimatedCostUsd: Number(
      requestedBudget.estimatedCostUsd ?? defaults.estimatedCostUsd
    ),
    wallClockMs: Number(requestedBudget.wallClockMs ?? defaults.wallClockMs),
    artifactBytes: Number(
      requestedBudget.artifactBytes ?? defaults.artifactBytes
    )
  }
  if (
    Object.values(budget).some((value) => !Number.isFinite(value) || value < 0)
  ) {
    throw new Error('budget values must be non-negative finite numbers')
  }
  return evaluateRiskPolicy(policy, {
    repositoryPath: projectPath,
    pathPolicy: normalizePathPolicy(body.pathPolicy),
    riskContext: normalizeTaskRiskContext(body.riskContext),
    verificationCommandCount: profile.commands.filter(
      (command) => command.required !== false
    ).length,
    hasVerificationWaiver: body.hasVerificationWaiver === true,
    budget,
    requestedDirectExecution: body.requestedDirectExecution === true
  })
}

governanceRouter.get('/risk-policy', async (_req: Request, res: Response) => {
  try {
    res.json(success(await getActiveRiskPolicy()))
  } catch (err: unknown) {
    res
      .status(500)
      .json(error(getSafeErrorMessage(err, 'Failed to load risk policy')))
  }
})

governanceRouter.put('/risk-policy', async (req: Request, res: Response) => {
  try {
    if (!isRecord(req.body) || !isRecord(req.body.policy)) {
      res.status(400).json(error('policy must be an object'))
      return
    }
    const policy = await saveRiskPolicy(
      req.body.policy as unknown as RiskPolicyDefinition,
      'local-user'
    )
    res.json(success(policy))
  } catch (err: unknown) {
    res.status(400).json(error(getSafeErrorMessage(err, 'Invalid risk policy')))
  }
})

governanceRouter.post(
  '/risk-assessment',
  async (req: Request, res: Response) => {
    try {
      if (!isRecord(req.body)) {
        res.status(400).json(error('Request body must be an object'))
        return
      }
      res.json(success(await assess(req.body)))
    } catch (err: unknown) {
      res
        .status(400)
        .json(error(getSafeErrorMessage(err, 'Risk assessment failed')))
    }
  }
)

governanceRouter.get('/task-templates', async (req: Request, res: Response) => {
  try {
    res.json(
      success(await listTaskTemplates(req.query.includeDisabled === 'true'))
    )
  } catch (err: unknown) {
    res
      .status(500)
      .json(error(getSafeErrorMessage(err, 'Failed to load task templates')))
  }
})

governanceRouter.post(
  '/task-templates',
  async (req: Request, res: Response) => {
    try {
      if (!isRecord(req.body) || typeof req.body.name !== 'string') {
        res.status(400).json(error('name and template are required'))
        return
      }
      const template = await createTaskTemplate({
        name: req.body.name,
        description:
          typeof req.body.description === 'string'
            ? req.body.description
            : undefined,
        template: req.body.template,
        actor: 'local-user'
      })
      res.status(201).json(success(template))
    } catch (err: unknown) {
      res
        .status(400)
        .json(error(getSafeErrorMessage(err, 'Invalid task template')))
    }
  }
)

governanceRouter.get(
  '/task-template-metrics',
  async (_req: Request, res: Response) => {
    try {
      res.json(success(await getTaskTemplateMetrics()))
    } catch (err: unknown) {
      res
        .status(500)
        .json(
          error(getSafeErrorMessage(err, 'Failed to load template metrics'))
        )
    }
  }
)

function requirePackId(value: string | string[]): string {
  if (!isCanonicalPositiveBigIntId(value)) {
    throw new Error('Governance pack id must be a canonical signed BIGINT')
  }
  return value
}

/** Read-only catalog. Built-in rows are registered during startup; imported rows stay candidates. */
governanceRouter.get('/packs', async (req: Request, res: Response) => {
  try {
    const kind = typeof req.query.kind === 'string' ? req.query.kind : undefined
    const source =
      typeof req.query.source === 'string' ? req.query.source : undefined
    if (kind && !['risk_policy', 'verification_profile'].includes(kind)) {
      throw new Error('kind must be risk_policy or verification_profile')
    }
    if (source && !['builtin', 'imported_untrusted'].includes(source)) {
      throw new Error('source must be builtin or imported_untrusted')
    }
    res.json(
      success(
        await listGovernancePacks({
          ...(kind ? { kind: kind as GovernancePackKind } : {}),
          ...(source ? { source: source as GovernancePackSource } : {})
        })
      )
    )
  } catch (err: unknown) {
    res
      .status(400)
      .json(
        error(
          getSafeErrorMessage(err, 'Failed to load governance pack catalog')
        )
      )
  }
})

/** Validate and explain a manifest/export without persisting or activating it. */
governanceRouter.post('/packs/validate', (req: Request, res: Response) => {
  try {
    res.json(success(previewGovernancePackInput(req.body)))
  } catch (err: unknown) {
    res
      .status(400)
      .json(error(getSafeErrorMessage(err, 'Invalid governance pack')))
  }
})

/** Import always creates an imported_untrusted candidate; this endpoint cannot activate it. */
governanceRouter.post('/packs/import', async (req: Request, res: Response) => {
  try {
    res
      .status(201)
      .json(success(await importGovernancePack(req.body, 'local-user')))
  } catch (err: unknown) {
    res
      .status(400)
      .json(error(getSafeErrorMessage(err, 'Governance pack import failed')))
  }
})

governanceRouter.get(
  '/packs/:id/export',
  async (req: Request, res: Response) => {
    try {
      res.json(
        success(await exportGovernancePack(requirePackId(req.params.id)))
      )
    } catch (err: unknown) {
      res
        .status(400)
        .json(error(getSafeErrorMessage(err, 'Governance pack export failed')))
    }
  }
)

/** Compare a stored candidate with the current target without mutating either resource. */
governanceRouter.get(
  '/packs/:id/impact',
  async (req: Request, res: Response) => {
    try {
      const projectPath =
        typeof req.query.projectPath === 'string'
          ? req.query.projectPath
          : undefined
      res.json(
        success(
          await previewGovernancePackActivation(
            requirePackId(req.params.id),
            projectPath
          )
        )
      )
    } catch (err: unknown) {
      res
        .status(400)
        .json(
          error(
            getSafeErrorMessage(err, 'Governance pack impact preview failed')
          )
        )
    }
  }
)

/**
 * Activation is deliberately separate from import and requires the reviewed manifest hash,
 * a reason, and a fixed local confirmation phrase. Relaxations require a second phrase.
 */
governanceRouter.post(
  '/packs/:id/activate',
  async (req: Request, res: Response) => {
    try {
      if (!isRecord(req.body)) throw new Error('Request body must be an object')
      const body = req.body
      rejectUnknownRequestFields(
        body,
        [
          'confirmation',
          'expectedManifestSha256',
          'expectedImpactSha256',
          'reason',
          'projectPath',
          'relaxationConfirmation'
        ],
        'governance pack activation'
      )
      res.status(201).json(
        success(
          await activateGovernancePack(
            requirePackId(req.params.id),
            {
              confirmation:
                typeof body.confirmation === 'string' ? body.confirmation : '',
              expectedManifestSha256:
                typeof body.expectedManifestSha256 === 'string'
                  ? body.expectedManifestSha256
                  : '',
              expectedImpactSha256:
                typeof body.expectedImpactSha256 === 'string'
                  ? body.expectedImpactSha256
                  : '',
              reason: typeof body.reason === 'string' ? body.reason : '',
              ...(typeof body.projectPath === 'string'
                ? { projectPath: body.projectPath }
                : {}),
              ...(typeof body.relaxationConfirmation === 'string'
                ? { relaxationConfirmation: body.relaxationConfirmation }
                : {})
            },
            'local-user'
          )
        )
      )
    } catch (err: unknown) {
      res
        .status(400)
        .json(
          error(getSafeErrorMessage(err, 'Governance pack activation failed'))
        )
    }
  }
)

governanceRouter.get(
  '/pack-activations',
  async (req: Request, res: Response) => {
    try {
      const targetKind =
        typeof req.query.targetKind === 'string'
          ? req.query.targetKind
          : undefined
      if (targetKind && !['global', 'repository'].includes(targetKind)) {
        throw new Error('targetKind must be global or repository')
      }
      res.json(
        success(
          await listGovernancePackActivations({
            activeOnly: req.query.activeOnly === 'true',
            ...(targetKind
              ? { targetKind: targetKind as 'global' | 'repository' }
              : {}),
            ...(typeof req.query.targetKey === 'string'
              ? { targetKey: req.query.targetKey }
              : {})
          })
        )
      )
    } catch (err: unknown) {
      res
        .status(400)
        .json(
          error(getSafeErrorMessage(err, 'Failed to load pack activations'))
        )
    }
  }
)

export const governanceInternals = {
  assess,
  normalizePathPolicy,
  requirePackId
}
