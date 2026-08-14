import {
  isTrustedControlOrigin,
  isTrustedLoopbackHost,
  isValidControlToken,
  type LocalControlSecurity
} from './local-control.js'

export interface ControlHandshakeEvidence {
  host: string | undefined
  origin: string | undefined
  controlToken: string | undefined
}

export function getControlHandshakeError(
  handshake: ControlHandshakeEvidence,
  security: LocalControlSecurity
): string | null {
  if (!isTrustedLoopbackHost(handshake.host)) return 'Untrusted control host'
  if (!isTrustedControlOrigin(handshake.origin, security.corsOrigin)) {
    return 'Untrusted control origin'
  }
  if (!isValidControlToken(handshake.controlToken, security.token)) {
    return 'A valid local control token is required'
  }
  return null
}
