import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createE2ePreviewConfig } from '../e2e/vite-preview.config.mjs'

describe('E2E production-artifact preview config', () => {
  it('serves one fixed port and proxies API/WebSocket traffic to a loopback backend', () => {
    const config = createE2ePreviewConfig({
      AI_FACTORY_FRONTEND_PORT: '5199',
      AI_FACTORY_E2E_BACKEND_URL: 'http://127.0.0.1:3199'
    })
    assert.equal(config.preview.port, 5199)
    assert.equal(config.preview.strictPort, true)
    assert.equal(config.preview.proxy['/api'].target, 'http://127.0.0.1:3199')
    assert.equal(config.preview.proxy['/socket.io'].ws, true)
  })

  it('rejects invalid ports and non-loopback or credentialed backend URLs', () => {
    assert.throws(
      () =>
        createE2ePreviewConfig({
          AI_FACTORY_FRONTEND_PORT: '0',
          AI_FACTORY_E2E_BACKEND_URL: 'http://localhost:3101'
        }),
      /integer between 1 and 65535/
    )
    for (const backendUrl of [
      'https://localhost:3101',
      'http://example.com:3101',
      'http://user:secret@localhost:3101',
      'http://localhost:3101/path'
    ]) {
      assert.throws(
        () =>
          createE2ePreviewConfig({
            AI_FACTORY_FRONTEND_PORT: '5174',
            AI_FACTORY_E2E_BACKEND_URL: backendUrl
          }),
        /loopback HTTP origin/
      )
    }
  })
})
