import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { isAllowedLocalOrigin, isLoopbackHost, parsePort } from './config.js'

describe('local-only server configuration', () => {
  it('allows only explicit loopback bind hosts', () => {
    for (const host of ['localhost', '127.0.0.1', '::1', '[::1]']) {
      assert.equal(isLoopbackHost(host), true, host)
    }
    for (const host of ['0.0.0.0', '192.168.1.10', 'example.com', '']) {
      assert.equal(isLoopbackHost(host), false, host)
    }
  })

  it('allows only a single loopback HTTP origin', () => {
    for (const origin of [
      'http://localhost:5173',
      'https://localhost:5173',
      'http://127.0.0.1:5173',
      'http://[::1]:5173',
    ]) {
      assert.equal(isAllowedLocalOrigin(origin), true, origin)
    }
    for (const origin of [
      '*',
      'http://0.0.0.0:5173',
      'http://192.168.1.10:5173',
      'http://localhost:5173/path',
      'file:///tmp/index.html',
    ]) {
      assert.equal(isAllowedLocalOrigin(origin), false, origin)
    }
  })

  it('rejects malformed and out-of-range ports', () => {
    assert.equal(parsePort('3001', 'PORT'), 3001)
    for (const value of ['0', '65536', '3.5', '3001x', '']) {
      assert.throws(() => parsePort(value, 'PORT'), /PORT must be an integer/)
    }
  })
})
