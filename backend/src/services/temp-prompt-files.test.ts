import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cleanupStalePromptFiles, writePrivateTextFile } from './temp-prompt-files.js'

describe('temporary prompt files', () => {
  it('creates prompt files exclusively with a native private platform boundary', () => {
    const directory = mkdtempSync(join(tmpdir(), 'private-prompt-test-'))
    const file = join(directory, 'codex-prompt-00000000-0000-0000-0000-000000000000.txt')
    try {
      writePrivateTextFile(file, 'secret prompt')
      assert.equal(readFileSync(file, 'utf8'), 'secret prompt')
      assert.throws(() => writePrivateTextFile(file, 'overwrite'), /EEXIST/)
      if (process.platform !== 'win32') {
        assert.equal(statSync(file).mode & 0o777, 0o600)
      } else {
        const acl = JSON.parse(
          execFileSync(
            'powershell.exe',
            [
              '-NoLogo',
              '-NoProfile',
              '-NonInteractive',
              '-Command',
              [
                '$file = New-Object System.IO.FileInfo([Environment]::GetEnvironmentVariable(\'AI_FACTORY_ACL_TEST_PATH\', \'Process\'))',
                '$acl = $file.GetAccessControl()',
                '$sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value',
                '$rules = @($acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]) | ForEach-Object { [pscustomobject]@{ sid = $_.IdentityReference.Value; inherited = $_.IsInherited; type = [string]$_.AccessControlType } })',
                '[pscustomobject]@{ protected = $acl.AreAccessRulesProtected; currentSid = $sid; rules = $rules } | ConvertTo-Json -Depth 5 -Compress',
              ].join('; '),
            ],
            {
              encoding: 'utf8',
              windowsHide: true,
              env: { ...process.env, AI_FACTORY_ACL_TEST_PATH: file },
            }
          ).trim()
        ) as {
          protected: boolean
          currentSid: string
          rules: Array<{ sid: string; inherited: boolean; type: string }>
        }
        assert.equal(acl.protected, true)
        assert.ok(acl.rules.length > 0)
        assert.ok(
          acl.rules.every(
            rule => rule.sid === acl.currentSid && !rule.inherited && rule.type === 'Allow'
          )
        )
      }
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('sweeps only stale recognized prompt files', () => {
    const directory = mkdtempSync(join(tmpdir(), 'prompt-sweep-test-'))
    const stale = join(directory, 'codex-prompt-00000000-0000-0000-0000-000000000000.txt')
    const recent = join(directory, 'claude-prompt-00000000-0000-0000-0000-000000000001.txt')
    const unrelated = join(directory, 'keep-me.txt')
    try {
      writeFileSync(stale, 'old')
      writeFileSync(recent, 'new')
      writeFileSync(unrelated, 'keep')
      const now = Date.now()
      utimesSync(stale, new Date(now - 120_000), new Date(now - 120_000))

      assert.equal(cleanupStalePromptFiles(60_000, [], now, directory), 1)
      assert.equal(readFileSync(recent, 'utf8'), 'new')
      assert.equal(readFileSync(unrelated, 'utf8'), 'keep')
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })
})
