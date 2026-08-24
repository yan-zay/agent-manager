import mysql from 'mysql2/promise'
import {
  cleanupOwnedE2eWorkspaceArtifactsDirectory,
  prepareE2eWorkspaceArtifactsDirectory
} from './e2e-environment.js'

async function main(): Promise<void> {
  const database = process.env.AI_FACTORY_E2E_MYSQL_DATABASE
  const productionDatabase = process.env.AI_FACTORY_MYSQL_DATABASE

  if (!database || !/^[A-Za-z0-9_]+_e2e$/.test(database)) {
    throw new Error(
      'AI_FACTORY_E2E_MYSQL_DATABASE must be an isolated database name ending in _e2e'
    )
  }

  if (database === productionDatabase) {
    throw new Error(
      'Refusing to reset the configured application database for E2E tests'
    )
  }

  const host = process.env.AI_FACTORY_MYSQL_HOST
  const port = Number(process.env.AI_FACTORY_MYSQL_PORT)
  const user = process.env.AI_FACTORY_MYSQL_USER
  const password = process.env.AI_FACTORY_MYSQL_PASSWORD

  if (!host || !Number.isInteger(port) || port <= 0 || !user || !password) {
    throw new Error(
      'Missing MySQL connection settings required by the E2E server'
    )
  }

  const artifactOwnership = await prepareE2eWorkspaceArtifactsDirectory(
    process.cwd(),
    database,
    process.env.AI_FACTORY_E2E_WORKSPACE_ARTIFACTS_DIR || ''
  )
  process.once('exit', () => {
    cleanupOwnedE2eWorkspaceArtifactsDirectory(artifactOwnership)
  })

  const connection = await mysql.createConnection({
    host,
    port,
    user,
    password
  })

  try {
    // The validated identifier and mandatory _e2e suffix make this destructive reset explicit.
    await connection.query(`DROP DATABASE IF EXISTS \`${database}\``)
    await connection.query(
      `CREATE DATABASE \`${database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
    )
  } finally {
    await connection.end()
  }

  process.env.AI_FACTORY_MYSQL_DATABASE = database
  process.env.AI_FACTORY_WORKSPACE_ARTIFACTS_DIR =
    artifactOwnership.artifactsDirectory
  await import('../index.js')
}

main().catch((error) => {
  console.error('[E2E] Failed to start isolated backend:', error)
  process.exit(1)
})
