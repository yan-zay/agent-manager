/**
 * Latest immutable database schema understood by this build.
 *
 * Keep migration filenames and compatibility checks bound to this single value so a pack with a
 * maximum schema cannot be accepted merely because its subsystem was introduced in an older
 * migration.
 */
export const CURRENT_DATABASE_SCHEMA_VERSION = 24

/**
 * Immutable application migrations in dependency order.
 *
 * This list is shared by the production migrator and upgrade fixtures. Keeping it next to the
 * current schema version prevents a fixture from silently proving an older migration target.
 */
export const DATABASE_SCHEMA_FILES = [
  '04-tasks-table.sql',
  '07-settings-table.sql',
  '08-task-runs-table.sql',
  '09-verification-profiles.sql',
  '10-agent-invocations.sql',
  '11-control-plane-audit.sql',
  '12-durable-run-leases.sql',
  '13-resource-governance.sql',
  '14-workspace-artifacts.sql',
  '15-task-history-artifacts.sql',
  '17-verification-baselines.sql',
  '18-observability-slo.sql',
  '19-risk-policy-templates.sql',
  '20-task-worktrees.sql',
  '21-task-dependencies.sql',
  '22-governance-packs.sql',
  '23-delivery-requests.sql',
  '24-task-evidence-references.sql'
] as const

export type DatabaseSchemaFile = (typeof DATABASE_SCHEMA_FILES)[number]

export function databaseSchemaFileVersion(file: DatabaseSchemaFile): number {
  return Number(file.slice(0, 2))
}
