function parsePort(value) {
  const port = Number(value)
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(
      'AI_FACTORY_FRONTEND_PORT must be an integer between 1 and 65535'
    )
  }
  return port
}

function parseLoopbackBackendUrl(value) {
  let parsed
  try {
    parsed = new URL(value)
  } catch (error) {
    throw new Error('AI_FACTORY_E2E_BACKEND_URL must be a valid URL', {
      cause: error
    })
  }
  const loopbackHosts = new Set(['localhost', '127.0.0.1', '::1'])
  if (
    parsed.protocol !== 'http:' ||
    !loopbackHosts.has(parsed.hostname) ||
    parsed.username ||
    parsed.password ||
    parsed.pathname !== '/' ||
    parsed.search ||
    parsed.hash
  ) {
    throw new Error('AI_FACTORY_E2E_BACKEND_URL must be a loopback HTTP origin')
  }
  return parsed.origin
}

/**
 * This is an E2E artifact server, not a production deployment configuration. It intentionally
 * loads no TypeScript config, Vue plugin, or build transform: Vite preview only serves the already
 * built dist directory and proxies the same local API/WebSocket paths used by the dev fixture.
 */
export function createE2ePreviewConfig(environment = process.env) {
  const port = parsePort(environment.AI_FACTORY_FRONTEND_PORT || '5174')
  const backendUrl = parseLoopbackBackendUrl(
    environment.AI_FACTORY_E2E_BACKEND_URL || 'http://localhost:3101'
  )
  const frontendOrigin = `http://localhost:${port}`

  return {
    preview: {
      host: 'localhost',
      port,
      strictPort: true,
      proxy: {
        '/api': {
          target: backendUrl,
          changeOrigin: true,
          configure(proxy) {
            proxy.on('proxyReq', (proxyRequest) => {
              proxyRequest.setHeader('origin', frontendOrigin)
            })
          }
        },
        '/socket.io': {
          target: backendUrl,
          changeOrigin: true,
          ws: true,
          configure(proxy) {
            proxy.on('proxyReqWs', (proxyRequest) => {
              proxyRequest.setHeader('origin', frontendOrigin)
            })
          }
        }
      }
    }
  }
}

export default createE2ePreviewConfig()
