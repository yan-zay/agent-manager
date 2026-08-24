export const DEPLOYMENT_BLOCKER_CODES = Object.freeze({
  AUTHENTICATED_IDENTITY_NOT_IMPLEMENTED:
    'AUTHENTICATED_IDENTITY_NOT_IMPLEMENTED',
  RBAC_NOT_IMPLEMENTED: 'RBAC_NOT_IMPLEMENTED',
  MANAGED_SECRETS_NOT_IMPLEMENTED: 'MANAGED_SECRETS_NOT_IMPLEMENTED',
  REMOTE_NETWORK_BOUNDARY_NOT_VALIDATED:
    'REMOTE_NETWORK_BOUNDARY_NOT_VALIDATED',
  DISTRIBUTED_LEASE_NOT_VALIDATED: 'DISTRIBUTED_LEASE_NOT_VALIDATED',
  TEAM_AUDIT_ASSURANCE_NOT_VALIDATED: 'TEAM_AUDIT_ASSURANCE_NOT_VALIDATED',
  PRODUCTION_RECOVERY_NOT_VALIDATED: 'PRODUCTION_RECOVERY_NOT_VALIDATED',
  WORKER_IDENTITY_NOT_IMPLEMENTED: 'WORKER_IDENTITY_NOT_IMPLEMENTED',
  END_TO_END_WRITER_FENCING_NOT_VALIDATED:
    'END_TO_END_WRITER_FENCING_NOT_VALIDATED',
  CROSS_INSTANCE_SCHEDULING_NOT_IMPLEMENTED:
    'CROSS_INSTANCE_SCHEDULING_NOT_IMPLEMENTED',
  CROSS_INSTANCE_EVENT_DELIVERY_NOT_IMPLEMENTED:
    'CROSS_INSTANCE_EVENT_DELIVERY_NOT_IMPLEMENTED',
  REMOTE_WORKSPACE_ISOLATION_NOT_IMPLEMENTED:
    'REMOTE_WORKSPACE_ISOLATION_NOT_IMPLEMENTED',
  NETWORK_PARTITION_CHAOS_NOT_VALIDATED: 'NETWORK_PARTITION_CHAOS_NOT_VALIDATED'
} as const)

export type DeploymentBlockerCode =
  (typeof DEPLOYMENT_BLOCKER_CODES)[keyof typeof DEPLOYMENT_BLOCKER_CODES]

export type DeploymentMode =
  'local_single_instance' | 'team_single_instance' | 'multi_instance'

export interface DeploymentModeCapability {
  mode: DeploymentMode
  status: 'supported' | 'blocked'
  blockerCodes: DeploymentBlockerCode[]
}

export interface DeploymentCapabilityReport {
  schemaVersion: 1
  currentMode: 'local_single_instance'
  supportedModes: ['local_single_instance']
  safetyEnvelope: {
    networkAccess: 'loopback_only'
    managerInstances: 'exactly_one'
    operatorBoundary: 'single_local_os_identity'
  }
  capabilities: [
    DeploymentModeCapability,
    DeploymentModeCapability,
    DeploymentModeCapability
  ]
}

const TEAM_SINGLE_INSTANCE_BLOCKERS: readonly DeploymentBlockerCode[] =
  Object.freeze([
    DEPLOYMENT_BLOCKER_CODES.AUTHENTICATED_IDENTITY_NOT_IMPLEMENTED,
    DEPLOYMENT_BLOCKER_CODES.RBAC_NOT_IMPLEMENTED,
    DEPLOYMENT_BLOCKER_CODES.MANAGED_SECRETS_NOT_IMPLEMENTED,
    DEPLOYMENT_BLOCKER_CODES.REMOTE_NETWORK_BOUNDARY_NOT_VALIDATED,
    DEPLOYMENT_BLOCKER_CODES.DISTRIBUTED_LEASE_NOT_VALIDATED,
    DEPLOYMENT_BLOCKER_CODES.TEAM_AUDIT_ASSURANCE_NOT_VALIDATED,
    DEPLOYMENT_BLOCKER_CODES.PRODUCTION_RECOVERY_NOT_VALIDATED
  ])

const MULTI_INSTANCE_BLOCKERS: readonly DeploymentBlockerCode[] = Object.freeze(
  [
    ...TEAM_SINGLE_INSTANCE_BLOCKERS,
    DEPLOYMENT_BLOCKER_CODES.WORKER_IDENTITY_NOT_IMPLEMENTED,
    DEPLOYMENT_BLOCKER_CODES.END_TO_END_WRITER_FENCING_NOT_VALIDATED,
    DEPLOYMENT_BLOCKER_CODES.CROSS_INSTANCE_SCHEDULING_NOT_IMPLEMENTED,
    DEPLOYMENT_BLOCKER_CODES.CROSS_INSTANCE_EVENT_DELIVERY_NOT_IMPLEMENTED,
    DEPLOYMENT_BLOCKER_CODES.REMOTE_WORKSPACE_ISOLATION_NOT_IMPLEMENTED,
    DEPLOYMENT_BLOCKER_CODES.NETWORK_PARTITION_CHAOS_NOT_VALIDATED
  ]
)

/**
 * Returns a static, fail-closed statement of the deployment modes this build supports.
 * It intentionally performs no host, environment, filesystem, or dependency discovery.
 */
export function getDeploymentCapabilityReport(): DeploymentCapabilityReport {
  return {
    schemaVersion: 1,
    currentMode: 'local_single_instance',
    supportedModes: ['local_single_instance'],
    safetyEnvelope: {
      networkAccess: 'loopback_only',
      managerInstances: 'exactly_one',
      operatorBoundary: 'single_local_os_identity'
    },
    capabilities: [
      {
        mode: 'local_single_instance',
        status: 'supported',
        blockerCodes: []
      },
      {
        mode: 'team_single_instance',
        status: 'blocked',
        blockerCodes: [...TEAM_SINGLE_INSTANCE_BLOCKERS]
      },
      {
        mode: 'multi_instance',
        status: 'blocked',
        blockerCodes: [...MULTI_INSTANCE_BLOCKERS]
      }
    ]
  }
}
