import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  DEPLOYMENT_BLOCKER_CODES,
  getDeploymentCapabilityReport
} from './deployment-capability-service.js'

describe('deployment capability service', () => {
  it('supports only the local single-instance deployment mode', () => {
    const report = getDeploymentCapabilityReport()

    assert.equal(report.currentMode, 'local_single_instance')
    assert.deepEqual(report.supportedModes, ['local_single_instance'])
    assert.deepEqual(report.safetyEnvelope, {
      networkAccess: 'loopback_only',
      managerInstances: 'exactly_one',
      operatorBoundary: 'single_local_os_identity'
    })
    assert.deepEqual(
      report.capabilities.filter(
        (capability) => capability.status === 'supported'
      ),
      [
        {
          mode: 'local_single_instance',
          status: 'supported',
          blockerCodes: []
        }
      ]
    )
  })

  it('fails closed for team and multi-instance targets with stable blocker codes', () => {
    const report = getDeploymentCapabilityReport()
    const team = report.capabilities.find(
      (capability) => capability.mode === 'team_single_instance'
    )
    const multi = report.capabilities.find(
      (capability) => capability.mode === 'multi_instance'
    )
    const stableCodes = new Set(Object.values(DEPLOYMENT_BLOCKER_CODES))

    assert.equal(team?.status, 'blocked')
    assert.ok(team && team.blockerCodes.length > 0)
    assert.equal(multi?.status, 'blocked')
    assert.ok(multi && multi.blockerCodes.length > team.blockerCodes.length)

    for (const capability of [team, multi]) {
      assert.ok(capability)
      assert.equal(
        new Set(capability.blockerCodes).size,
        capability.blockerCodes.length
      )
      for (const code of capability.blockerCodes)
        assert.ok(stableCodes.has(code), code)
    }

    assert.ok(
      team.blockerCodes.includes(DEPLOYMENT_BLOCKER_CODES.RBAC_NOT_IMPLEMENTED)
    )
    assert.ok(
      team.blockerCodes.includes(
        DEPLOYMENT_BLOCKER_CODES.MANAGED_SECRETS_NOT_IMPLEMENTED
      )
    )
    assert.ok(
      multi.blockerCodes.includes(
        DEPLOYMENT_BLOCKER_CODES.END_TO_END_WRITER_FENCING_NOT_VALIDATED
      )
    )
    assert.ok(
      multi.blockerCodes.includes(
        DEPLOYMENT_BLOCKER_CODES.NETWORK_PARTITION_CHAOS_NOT_VALIDATED
      )
    )
  })

  it('does not derive or expose machine-specific deployment details', () => {
    const serialized = JSON.stringify(getDeploymentCapabilityReport())
    const forbiddenPatterns = [
      /AI_FACTORY_/i,
      /process\.env/i,
      /authorization/i,
      /bearer/i,
      /credential/i,
      /hostname/i,
      /database/i,
      /mysql/i,
      /postgres/i,
      /[a-z]:[\\/]/i,
      /\/(?:home|users|var|tmp)\//i
    ]

    for (const pattern of forbiddenPatterns)
      assert.doesNotMatch(serialized, pattern)
  })

  it('returns a fresh report so a caller cannot alter later responses', () => {
    const first = getDeploymentCapabilityReport()
    first.capabilities[0].status = 'blocked'
    first.capabilities[1].blockerCodes.length = 0

    const next = getDeploymentCapabilityReport()
    assert.equal(next.capabilities[0].status, 'supported')
    assert.ok(next.capabilities[1].blockerCodes.length > 0)
  })
})
