export const DEPLOYMENT_MODES = [
  'local_single_instance',
  'team_single_instance',
  'multi_instance'
] as const

export type DeploymentMode = (typeof DEPLOYMENT_MODES)[number]

export interface DeploymentModeCapability {
  mode: DeploymentMode
  status: 'supported' | 'blocked'
  blockerCodes: string[]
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
  capabilities: DeploymentModeCapability[]
}
