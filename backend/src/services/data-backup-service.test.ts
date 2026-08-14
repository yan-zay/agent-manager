import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { canonicalJson, sha256 } from './task-audit-service.js'
import {
  assertArtifactLedgerMatchesSnapshot,
  referencedArtifactHashesFromDump,
  verifyBackupManifestShape,
  type BackupManifest
} from './data-backup-service.js'

function validManifest(): BackupManifest {
  const unsigned: Omit<BackupManifest, 'rootSha256'> = {
    format: 'ai-factory-backup-v1',
    snapshotStartedAt: '2026-08-12T23:59:00.000Z',
    createdAt: '2026-08-13T00:00:00.000Z',
    sourceDatabase: 'ai_factory',
    consistency: 'mysql-single-transaction',
    attestation: {
      status: 'unsigned',
      authenticity: 'not_authenticated',
      integrityClaim: 'internal_self_consistency_only'
    },
    databaseDump: { path: 'database.sql', sha256: 'a'.repeat(64), sizeBytes: 42 },
    artifacts: [
      {
        sha256: 'b'.repeat(64),
        sizeBytes: 12,
        path: `artifacts/bb/${'b'.repeat(64)}`
      }
    ],
    artifactBytes: 12
  }
  return { ...unsigned, rootSha256: sha256(canonicalJson(unsigned)) }
}

describe('data backup manifest', () => {
  it('accepts a canonical manifest with content-addressed paths', () => {
    assert.deepEqual(verifyBackupManifestShape(validManifest()), validManifest())
  })

  it('detects metadata tampering', () => {
    const manifest = validManifest()
    manifest.createdAt = '2026-08-14T00:00:00.000Z'
    assert.throws(() => verifyBackupManifestShape(manifest), /root hash mismatch/)
  })

  it('rejects artifact path traversal even with a recomputed root', () => {
    const manifest = validManifest()
    manifest.artifacts[0].path = '../outside'
    const unsigned = Object.fromEntries(
      Object.entries(manifest).filter(([key]) => key !== 'rootSha256')
    )
    manifest.rootSha256 = sha256(canonicalJson(unsigned))
    assert.throws(() => verifyBackupManifestShape(manifest), /metadata is invalid/)
  })

  it('derives references only from the completed snapshot, independent of later live commits', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'backup-snapshot-parser-'))
    try {
      const snapshotHash = '1'.repeat(64)
      const concurrentlyCommittedHash = '2'.repeat(64)
      const dump = join(directory, 'database.sql')
      await writeFile(
        dump,
        `INSERT INTO \`content_artifacts\` (\`sha256\`,\`size_bytes\`) VALUES ('${snapshotHash}',10);\n` +
          `INSERT INTO \`task_history_records\` (\`id\`,\`artifact_sha256\`,\`inline_payload\`) VALUES (1,'${snapshotHash}',NULL);\n`,
        'utf8'
      )

      // This models a commit after mysqldump's consistent snapshot closed. It is intentionally not
      // added to database.sql and therefore must not leak into the backup artifact ledger.
      const simulatedLiveDatabase = new Set([snapshotHash, concurrentlyCommittedHash])
      assert.equal(simulatedLiveDatabase.size, 2)
      assert.deepEqual(await referencedArtifactHashesFromDump(dump), [snapshotHash])
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('fails closed on dump format drift and on a manifest missing a snapshot reference', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'backup-snapshot-fault-'))
    try {
      const hash = '3'.repeat(64)
      const dump = join(directory, 'database.sql')
      await writeFile(
        dump,
        `INSERT INTO \`content_artifacts\` VALUES ('${hash}',10);\n`,
        'utf8'
      )
      await assert.rejects(
        referencedArtifactHashesFromDump(dump),
        /not a complete single-row INSERT/
      )
      assert.throws(
        () => assertArtifactLedgerMatchesSnapshot([hash], []),
        /does not match database snapshot references/
      )
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
})
