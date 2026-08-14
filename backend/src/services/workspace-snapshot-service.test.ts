import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  canonicalWorkspaceSnapshotManifest,
  computeWorkspaceSnapshotId,
  getWorkspaceSnapshotManifestError,
  verifyWorkspaceSnapshotId,
  type WorkspaceSnapshotManifest
} from './workspace-snapshot-service.js'
import { canonicalJson, sha256 } from './task-audit-service.js'

// These cases deliberately corrupt nested fields into values excluded by the production type.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type MalformedWorkspaceManifest = any

function manifest(): WorkspaceSnapshotManifest {
  const artifact = (hash: string, sizeBytes: number, mediaType: 'application/octet-stream' | 'application/vnd.git.diff' = 'application/octet-stream') => ({
    sha256: hash.repeat(64),
    sizeBytes,
    mediaType
  })
  const sources = [
    {
      kind: 'git-info-exclude' as const,
      identifier: 'git-info:exclude',
      artifact: artifact('9', 0)
    }
  ]
  return {
    format: 'ai-factory-workspace-snapshot-v3',
    algorithm: 'sha256',
    baseCommit: 'a'.repeat(40),
    headCommit: 'b'.repeat(40),
    runId: '1',
    tracked: {
      binaryDiffSha256: 'c'.repeat(64),
      nameStatusSha256: 'd'.repeat(64),
      binaryDiffArtifact: artifact('c', 10, 'application/vnd.git.diff'),
      nameStatusArtifact: artifact('d', 5),
      changes: [{ status: 'M', paths: ['src/index.ts'] }]
    },
    ignoredPolicy: {
      mode: 'git-exclude-standard-v1',
      policyId: 'control-plane-git-standard-ignored-exclusion-v1',
      policySha256: sha256(canonicalJson({
        mode: 'git-exclude-standard-v1',
        policyId: 'control-plane-git-standard-ignored-exclusion-v1',
        contentTreatment: 'excluded-by-bound-policy',
        sources
      })),
      contentTreatment: 'excluded-by-bound-policy',
      sources,
      ignoredPathsArtifact: artifact('0', 0),
      ignoredPathCount: 0
    },
    untracked: [
      {
        path: 'new.txt',
        kind: 'file',
        mode: 0o100644,
        sizeBytes: 3,
        contentSha256: 'e'.repeat(64),
        artifact: artifact('e', 3)
      },
      {
        path: 'link.txt',
        kind: 'symlink',
        mode: 0o120777,
        sizeBytes: 7,
        contentSha256: 'f'.repeat(64),
        artifact: artifact('f', 7)
      }
    ],
    workspaceArtifactBytes: 25,
    stability: {
      headBefore: 'b'.repeat(40),
      headAfter: 'b'.repeat(40),
      statusBeforeSha256: '1'.repeat(64),
      statusAfterSha256: '1'.repeat(64)
    },
    complete: true,
    errors: []
  }
}

describe('workspace snapshot manifest', () => {
  it('is stable across untracked ordering and detects every material hash mutation', () => {
    const original = manifest()
    const expected = computeWorkspaceSnapshotId(original)
    assert.match(expected || '', /^sha256:[a-f0-9]{64}$/)

    const reordered = manifest()
    reordered.untracked.reverse()
    assert.equal(computeWorkspaceSnapshotId(reordered), expected)
    assert.equal(verifyWorkspaceSnapshotId(reordered, expected || ''), true)

    const trackedTamper = manifest()
    trackedTamper.tracked.binaryDiffSha256 = '0'.repeat(64)
    assert.notEqual(computeWorkspaceSnapshotId(trackedTamper), expected)

    const untrackedTamper = manifest()
    untrackedTamper.untracked[0].contentSha256 = '1'.repeat(64)
    assert.notEqual(computeWorkspaceSnapshotId(untrackedTamper), expected)
  })

  it('fails closed when an entry is unreadable, non-regular, duplicated, or malformed', () => {
    const unreadable = manifest()
    unreadable.complete = false
    unreadable.errors = ['new.txt was unreadable']
    unreadable.untracked[0] = {
      path: 'new.txt',
      kind: 'unreadable',
      mode: null,
      sizeBytes: null,
      contentSha256: null,
      artifact: null
    }
    assert.equal(computeWorkspaceSnapshotId(unreadable), undefined)

    const dishonest = manifest()
    dishonest.untracked[0] = {
      path: 'new.txt',
      kind: 'non_regular',
      mode: 0o40755,
      sizeBytes: 0,
      contentSha256: null,
      artifact: null
    }
    dishonest.workspaceArtifactBytes -= 3
    assert.match(getWorkspaceSnapshotManifestError(dishonest) || '', /completeness/)

    const duplicate = manifest()
    duplicate.untracked[1].path = duplicate.untracked[0].path
    assert.match(getWorkspaceSnapshotManifestError(duplicate) || '', /untracked entry/)
  })

  it('rejects every malformed manifest boundary and canonicalizes hashes and errors', () => {
    const canonicalInput = manifest()
    canonicalInput.baseCommit = 'A'.repeat(40)
    canonicalInput.headCommit = 'B'.repeat(40)
    canonicalInput.tracked.binaryDiffSha256 = 'C'.repeat(64)
    canonicalInput.tracked.binaryDiffArtifact.sha256 = 'C'.repeat(64)
    canonicalInput.untracked[0].contentSha256 = 'E'.repeat(64)
    if (canonicalInput.untracked[0].artifact) {
      canonicalInput.untracked[0].artifact.sha256 = 'E'.repeat(64)
    }
    canonicalInput.errors = ['z', 'a', 'z']
    const canonical = canonicalWorkspaceSnapshotManifest(canonicalInput)
    assert.equal(canonical.baseCommit, 'a'.repeat(40))
    assert.equal(canonical.untracked[0].path, 'link.txt')
    assert.deepEqual(canonical.errors, ['a', 'z'])

    const malformed: Array<[unknown, RegExp]> = [
      [null, /not an object/],
      [[], /not an object/],
      [{}, /format/],
      [{ ...manifest(), baseCommit: '' }, /baseCommit/],
      [{ ...manifest(), baseCommit: 'a'.repeat(41) }, /baseCommit/],
      [{ ...manifest(), headCommit: '' }, /headCommit/],
      [{ ...manifest(), tracked: undefined }, /tracked manifest/],
      [
        { ...manifest(), tracked: { ...manifest().tracked, binaryDiffSha256: '' } },
        /tracked manifest/
      ],
      [
        { ...manifest(), tracked: { ...manifest().tracked, nameStatusSha256: '' } },
        /tracked manifest/
      ],
      [
        { ...manifest(), tracked: { ...manifest().tracked, changes: null } },
        /tracked manifest/
      ],
      [
        { ...manifest(), tracked: { ...manifest().tracked, changes: [null] } },
        /tracked change/
      ],
      [
        { ...manifest(), tracked: { ...manifest().tracked, changes: [{ status: '', paths: ['x'] }] } },
        /tracked change/
      ],
      [
        { ...manifest(), tracked: { ...manifest().tracked, changes: [{ status: 'M', paths: [] }] } },
        /tracked change/
      ],
      [{ ...manifest(), untracked: null }, /untracked manifest/],
      [{ ...manifest(), untracked: [null] }, /untracked entry/],
      [
        {
          ...manifest(),
          untracked: [{ ...manifest().untracked[0], path: '', kind: 'file' }]
        },
        /untracked entry/
      ],
      [
        {
          ...manifest(),
          untracked: [{ ...manifest().untracked[0], kind: 'device' }]
        },
        /untracked entry/
      ],
      [
        {
          ...manifest(),
          untracked: [{ ...manifest().untracked[0], mode: -1 }]
        },
        /untracked entry/
      ],
      [
        {
          ...manifest(),
          untracked: [{ ...manifest().untracked[0], sizeBytes: -1 }]
        },
        /untracked entry/
      ],
      [
        {
          ...manifest(),
          untracked: [{ ...manifest().untracked[0], contentSha256: null }]
        },
        /content artifact/
      ],
      [{ ...manifest(), complete: 'yes' }, /completeness/],
      [{ ...manifest(), errors: [''] }, /error evidence/],
      [{ ...manifest(), errors: ['capture failed'] }, /claims completeness/]
    ]

    for (const [value, expected] of malformed) {
      assert.match(getWorkspaceSnapshotManifestError(value) || '', expected)
    }
    assert.equal(verifyWorkspaceSnapshotId(manifest(), `sha256:${'0'.repeat(64)}`), false)
  })

  it('validates artifact references, ignored-policy provenance, and exact byte accounting', () => {
    const mutate = (change: (value: MalformedWorkspaceManifest) => void): unknown => {
      const value: MalformedWorkspaceManifest = manifest()
      change(value)
      return value
    }
    const malformed: Array<[unknown, RegExp]> = [
      [mutate(value => { value.runId = '0' }), /runId/],
      [mutate(value => { value.runId = '1'.repeat(20) }), /runId/],
      [mutate(value => { value.tracked.binaryDiffArtifact = null }), /tracked manifest/],
      [mutate(value => { value.tracked.binaryDiffArtifact.sha256 = 'x'.repeat(64) }), /tracked manifest/],
      [mutate(value => { value.tracked.binaryDiffArtifact.sizeBytes = -1 }), /tracked manifest/],
      [mutate(value => { value.tracked.binaryDiffArtifact.sizeBytes = 1.5 }), /tracked manifest/],
      [mutate(value => { value.tracked.binaryDiffArtifact.mediaType = 'text/plain' }), /tracked manifest/],
      [mutate(value => { value.tracked.changes[0].paths = [''] }), /tracked change/],
      [mutate(value => { value.ignoredPolicy.sources = [] }), /ignored exclusion policy/],
      [mutate(value => { value.ignoredPolicy.ignoredPathCount = -1 }), /ignored exclusion policy/],
      [mutate(value => { value.ignoredPolicy.ignoredPathCount = 0.5 }), /ignored exclusion policy/],
      [
        mutate(value => {
          value.ignoredPolicy.sources.push({
            ...value.ignoredPolicy.sources[0],
            kind: 'unknown',
            identifier: 'unknown:source'
          })
        }),
        /ignored exclusion source/
      ],
      [mutate(value => { value.ignoredPolicy.sources[0].identifier = '' }), /ignored exclusion source/],
      [
        mutate(value => { value.ignoredPolicy.sources.push({ ...value.ignoredPolicy.sources[0] }) }),
        /ignored exclusion source/
      ],
      [mutate(value => { value.ignoredPolicy.sources[0].artifact = [] }), /ignored exclusion source/],
      [mutate(value => { value.ignoredPolicy.policySha256 = '0'.repeat(64) }), /policy hash/],
      [mutate(value => { value.untracked[0].artifact.sizeBytes = 4 }), /content artifact/],
      [
        mutate(value => {
          value.untracked[0] = {
            path: 'new.txt',
            kind: 'unreadable',
            mode: null,
            sizeBytes: null,
            contentSha256: 'e'.repeat(64),
            artifact: value.untracked[0].artifact
          }
        }),
        /uncaptured entry/
      ],
      [mutate(value => { value.workspaceArtifactBytes = -1 }), /artifact byte count is malformed/],
      [mutate(value => { value.workspaceArtifactBytes = 25.5 }), /artifact byte count is malformed/],
      [mutate(value => { value.workspaceArtifactBytes = 24 }), /does not match references/]
    ]

    for (const [value, expected] of malformed) {
      assert.match(getWorkspaceSnapshotManifestError(value) || '', expected)
    }
  })

  it('rejects malformed or concurrently mutated stability evidence and accepts a complete 64-hex manifest', () => {
    const mutate = (change: (value: MalformedWorkspaceManifest) => void): unknown => {
      const value: MalformedWorkspaceManifest = manifest()
      change(value)
      return value
    }
    const malformed: Array<[unknown, RegExp]> = [
      [mutate(value => { value.stability = null }), /stability evidence is malformed/],
      [mutate(value => { value.stability.headBefore = 'x' }), /stability evidence is malformed/],
      [mutate(value => { value.stability.headAfter = 'x' }), /stability evidence is malformed/],
      [mutate(value => { value.stability.statusBeforeSha256 = 'x' }), /stability evidence is malformed/],
      [mutate(value => { value.stability.statusAfterSha256 = 'x' }), /stability evidence is malformed/],
      [mutate(value => { value.stability.headAfter = 'c'.repeat(40) }), /concurrent mutation/],
      [mutate(value => { value.stability.statusAfterSha256 = '2'.repeat(64) }), /concurrent mutation/]
    ]
    for (const [value, expected] of malformed) {
      assert.match(getWorkspaceSnapshotManifestError(value) || '', expected)
    }

    const incomplete = manifest()
    incomplete.complete = false
    assert.equal(getWorkspaceSnapshotManifestError(incomplete), undefined)
    assert.equal(computeWorkspaceSnapshotId(incomplete), undefined)

    const longCommit = manifest()
    longCommit.baseCommit = 'a'.repeat(64)
    longCommit.headCommit = 'b'.repeat(64)
    longCommit.stability.headBefore = longCommit.headCommit
    longCommit.stability.headAfter = longCommit.headCommit
    assert.match(computeWorkspaceSnapshotId(longCommit) || '', /^sha256:[a-f0-9]{64}$/)
  })
})
