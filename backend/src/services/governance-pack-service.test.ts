import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  BUILTIN_GOVERNANCE_PACKS,
  GOVERNANCE_PACK_EXPORT_SCHEMA,
  GOVERNANCE_PACK_MINIMUM_DATABASE_SCHEMA,
  assertSafePortableVerificationCommand,
  getRiskPolicyPackRelaxations,
  getVerificationPackRelaxations,
  previewGovernancePackInput,
  validateGovernancePackExport,
  validateGovernancePackManifest
} from './governance-pack-service.js'
import { DEFAULT_RISK_POLICY, sha256Json } from './risk-policy-service.js'
import { CURRENT_DATABASE_SCHEMA_VERSION } from '../schema-version.js'

function clone<T>(value: T): T {
  return structuredClone(value)
}

describe('governance pack manifest', () => {
  it('ships canonical, explainable built-ins without inherited write authority', () => {
    assert.equal(BUILTIN_GOVERNANCE_PACKS.length, 2)
    for (const manifest of BUILTIN_GOVERNANCE_PACKS) {
      assert.deepEqual(validateGovernancePackManifest(manifest), manifest)
      assert.ok(manifest.explanations.length > 0)
      const preview = previewGovernancePackInput(manifest)
      assert.equal(preview.manifestSha256, sha256Json(manifest))
      assert.deepEqual(preview.inheritedAuthorities, {
        directExecution: false,
        verificationWaiver: false,
        taskAuthorization: false
      })
      assert.equal(preview.importedDisposition, 'candidate_only')
      assert.equal(preview.activationReady, false)
      assert.equal(preview.impactSha256, undefined)
      assert.equal(
        manifest.compatibility.minimumDatabaseSchema,
        GOVERNANCE_PACK_MINIMUM_DATABASE_SCHEMA
      )
      assert.ok(
        CURRENT_DATABASE_SCHEMA_VERSION >=
          GOVERNANCE_PACK_MINIMUM_DATABASE_SCHEMA
      )
    }
  })

  it('keeps each built-in key/version bound to an immutable manifest hash', () => {
    assert.deepEqual(
      BUILTIN_GOVERNANCE_PACKS.map((manifest) => ({
        packKey: manifest.packKey,
        version: manifest.version,
        manifestSha256: sha256Json(manifest)
      })),
      [
        {
          packKey: 'builtin/risk-balanced',
          version: '1.0.0',
          manifestSha256:
            '71f0859636792a1236c1160c519644748bbe1570c0d8c8fbcec6ae3bc4a165df'
        },
        {
          packKey: 'builtin/verification-node-standard',
          version: '1.0.0',
          manifestSha256:
            'c7af8d93e011749d39807ae85381d6d3703f44e8d77fe2c86e7bf7d3e1a0c01a'
        }
      ]
    )
  })

  it('verifies an export hash and rejects tampering', () => {
    const manifest = clone(BUILTIN_GOVERNANCE_PACKS[1])
    manifest.packKey = 'example/node-standard'
    const exported = {
      schemaVersion: GOVERNANCE_PACK_EXPORT_SCHEMA,
      manifestSha256: sha256Json(manifest),
      manifest
    }
    assert.deepEqual(validateGovernancePackExport(exported), exported)
    const tampered = clone(exported)
    tampered.manifest.description = 'tampered after review'
    assert.throws(() => validateGovernancePackExport(tampered), /hash mismatch/)
  })

  it('detaches a validated risk payload from caller-owned input', () => {
    const input = clone(BUILTIN_GOVERNANCE_PACKS[0])
    const validated = validateGovernancePackManifest(input)
    const originalLimit = (
      validated.payload as { policy: typeof DEFAULT_RISK_POLICY }
    ).policy.maxDirectChangedFiles
    const callerOwnedPolicy = (
      input.payload as { policy: typeof DEFAULT_RISK_POLICY }
    ).policy
    callerOwnedPolicy.maxDirectChangedFiles = 1
    assert.equal(
      (validated.payload as { policy: typeof DEFAULT_RISK_POLICY }).policy
        .maxDirectChangedFiles,
      originalLimit
    )
  })

  it('rejects authority and waiver fields instead of silently carrying them', () => {
    const manifest = clone(BUILTIN_GOVERNANCE_PACKS[0]) as unknown as Record<
      string,
      unknown
    >
    manifest.autoExecute = true
    assert.throws(
      () => validateGovernancePackManifest(manifest),
      /Unknown manifest fields/
    )

    const payloadManifest = clone(BUILTIN_GOVERNANCE_PACKS[1]) as unknown as {
      payload: Record<string, unknown>
    }
    payloadManifest.payload.verificationWaiver = { reason: 'inherited' }
    assert.throws(
      () => validateGovernancePackManifest(payloadManifest),
      /Unknown manifest fields/
    )

    const commandManifest = clone(BUILTIN_GOVERNANCE_PACKS[1]) as unknown as {
      payload: { commands: Array<Record<string, unknown>> }
    }
    commandManifest.payload.commands[0].envAllowlist = [
      'AI_FACTORY_MYSQL_PASSWORD'
    ]
    assert.throws(
      () => validateGovernancePackManifest(commandManifest),
      /Unknown manifest fields/
    )
  })

  it('fails closed on incompatible schema and non-canonical command defaults', () => {
    const future = clone(BUILTIN_GOVERNANCE_PACKS[0])
    future.compatibility.minimumDatabaseSchema = 999
    assert.throws(() => validateGovernancePackManifest(future), /incompatible/)

    const expired = clone(BUILTIN_GOVERNANCE_PACKS[0])
    expired.compatibility.minimumDatabaseSchema = 1
    expired.compatibility.maximumDatabaseSchema = 23
    assert.throws(() => validateGovernancePackManifest(expired), /incompatible/)

    const implicit = clone(BUILTIN_GOVERNANCE_PACKS[1]) as unknown as {
      payload: { commands: Array<Record<string, unknown>> }
    }
    delete implicit.payload.commands[0].timeout
    assert.throws(
      () => validateGovernancePackManifest(implicit),
      /Missing manifest fields/
    )
  })
})

describe('portable verification pack safety', () => {
  for (const command of [
    'npm test',
    'npm run lint',
    'cargo test',
    'go test ./...',
    'python -m pytest',
    './mvnw verify',
    './gradlew test',
    'dotnet test',
    'ruff check .'
  ]) {
    it(`accepts bounded command: ${command}`, () => {
      assert.doesNotThrow(() => assertSafePortableVerificationCommand(command))
    })
  }

  for (const [command, expected] of [
    ['npm test && echo bypassed', /cannot contain shell syntax/],
    ['npm test -- "&& echo quoted-bypass"', /cannot contain shell syntax/],
    ['npm test -- "$(whoami)"', /cannot contain shell syntax/],
    ['npm test -- "%COMSPEC%"', /cannot contain shell syntax/],
    ['npm run prepublish', /only run/],
    ['npx arbitrary-package', /not allowed/],
    ['rm -rf .', /not allowed/],
    ['python -c malicious.py', /require -m/],
    ['go test -exec=helper', /cannot override/],
    ['./mvnw deploy', /limited/],
    ['./gradlew publish', /limited/],
    ['dotnet test --settings=/outside.runsettings', /unsafe argument/],
    ['C:/tools/npm.cmd test', /bare command/]
  ] as Array<[string, RegExp]>) {
    it(`rejects unportable or dangerous command: ${command}`, () => {
      assert.throws(
        () => assertSafePortableVerificationCommand(command),
        expected
      )
    })
  }

  it('requires every portable command to remain a required gate', () => {
    const manifest = clone(BUILTIN_GOVERNANCE_PACKS[1])
    const payload = manifest.payload as {
      commands: Array<{ required: boolean }>
    }
    payload.commands[0].required = false
    assert.throws(
      () => validateGovernancePackManifest(manifest),
      /must all be required/
    )
  })

  it('rejects duplicate commands that could inflate verification coverage', () => {
    const manifest = clone(BUILTIN_GOVERNANCE_PACKS[1])
    const payload = manifest.payload as {
      commands: Array<{
        name: string
        command: string
        required: true
        timeout: number
      }>
    }
    payload.commands.push({
      ...payload.commands[0],
      name: 'duplicate test gate'
    })
    assert.throws(
      () => validateGovernancePackManifest(manifest),
      /duplicate commands/
    )
  })
})

describe('governance relaxation preview', () => {
  it('rejects policies that exceed the built-in portable safety ceiling', () => {
    const manifest = clone(BUILTIN_GOVERNANCE_PACKS[0])
    const payload = manifest.payload as { policy: typeof DEFAULT_RISK_POLICY }
    payload.policy.maxDirectChangedFiles =
      DEFAULT_RISK_POLICY.maxDirectChangedFiles + 1
    assert.throws(
      () => validateGovernancePackManifest(manifest),
      /safety ceiling/
    )
  })

  it('rejects removal of mandatory protected paths', () => {
    const manifest = clone(BUILTIN_GOVERNANCE_PACKS[0])
    const payload = manifest.payload as { policy: typeof DEFAULT_RISK_POLICY }
    payload.policy.protectedPaths = payload.policy.protectedPaths.filter(
      (path) => path !== '.github/**'
    )
    assert.throws(
      () => validateGovernancePackManifest(manifest),
      /retain protected path/
    )
  })

  it('explains risk and required-command relaxations for a stronger second confirmation', () => {
    const strict = {
      ...DEFAULT_RISK_POLICY,
      maxDirectChangedFiles: 5,
      minVerificationCommands: 3,
      repositoryDeny: ['private/**']
    }
    const riskRelaxations = getRiskPolicyPackRelaxations(
      strict,
      DEFAULT_RISK_POLICY
    )
    assert.ok(
      riskRelaxations.some((value) => value.includes('maxDirectChangedFiles'))
    )
    assert.ok(riskRelaxations.some((value) => value.includes('命令下限')))
    assert.ok(riskRelaxations.some((value) => value.includes('仓库 deny')))

    const verificationRelaxations = getVerificationPackRelaxations(
      [
        { name: 'test', command: 'npm test', required: true, timeout: 120000 },
        {
          name: 'lint',
          command: 'npm run lint',
          required: true,
          timeout: 120000
        }
      ],
      [{ name: 'test', command: 'npm test', required: true, timeout: 120000 }]
    )
    assert.deepEqual(verificationRelaxations, [
      '移除 required verification 命令：lint (npm run lint)'
    ])

    assert.deepEqual(
      getVerificationPackRelaxations(
        [{ name: 'test', command: 'npm test', required: true, timeout: 1000 }],
        [{ name: 'test', command: 'npm test', required: true, timeout: 2000 }]
      ),
      ['required verification 超时由 1000ms 放宽至 2000ms：npm test']
    )
  })
})
