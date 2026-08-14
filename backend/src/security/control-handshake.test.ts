import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { getControlHandshakeError } from './control-handshake.js'

const security = {
  token: '0123456789abcdef',
  corsOrigin: 'http://localhost:5173'
}

describe('WebSocket local-control handshake', () => {
  it('accepts only a loopback host, exact origin, and valid token together', () => {
    assert.equal(
      getControlHandshakeError(
        {
          host: 'localhost:3001',
          origin: security.corsOrigin,
          controlToken: security.token
        },
        security
      ),
      null
    )
  })

  it('rejects every missing or untrusted credential before a connection handler can run', () => {
    const attempts = [
      { host: 'evil.example', origin: security.corsOrigin, controlToken: security.token },
      { host: 'localhost:3001', origin: 'http://evil.example', controlToken: security.token },
      { host: 'localhost:3001', origin: security.corsOrigin, controlToken: 'wrong-token-value' },
      { host: 'localhost:3001', origin: security.corsOrigin, controlToken: undefined }
    ]
    for (const attempt of attempts) {
      assert.notEqual(getControlHandshakeError(attempt, security), null)
    }
  })
})
