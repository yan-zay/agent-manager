import {
  chmodSync,
  existsSync,
  lstatSync,
  readdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { writePrivateWindowsTextFile } from './windows-native-boundaries.js'

const TEMP_PROMPT_NAME = /^(?:codex-prompt|claude-prompt|claude-mcp|codewhale-prompt)-[0-9a-f-]+\.txt$/i
const WORKSPACE_PROMPT_NAME = /^codewhale-[0-9a-f-]+\.md$/i

export function writePrivateTextFile(file: string, content: string): void {
  if (process.platform === 'win32') {
    // Windows must create the file with a protected DACL in the same CreateFileW call. Creating a
    // broadly inherited file and tightening it later with chmod/icacls would leave a disclosure
    // race, so a native-boundary failure is deliberately fail-closed.
    writePrivateWindowsTextFile(file, content)
    return
  }
  // `wx` prevents following or overwriting an attacker-precreated path. POSIX enforces 0600 at
  // creation; chmod is repeated explicitly for filesystems that honor it post-create.
  writeFileSync(file, content, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
  chmodSync(file, 0o600)
}

function cleanDirectory(directory: string, pattern: RegExp, cutoff: number): number {
  if (!existsSync(directory)) return 0
  let removed = 0
  for (const name of readdirSync(directory)) {
    pattern.lastIndex = 0
    if (!pattern.test(name)) continue
    const file = join(directory, name)
    try {
      const stat = lstatSync(file)
      if (!stat.isFile() || stat.mtimeMs > cutoff) continue
      unlinkSync(file)
      removed++
    } catch {
      // Startup cleanup is best effort; active invocations also remove their files in finally.
    }
  }
  return removed
}

/** Removes only recognized, stale prompt files; unrelated temp/workspace files are never touched. */
export function cleanupStalePromptFiles(
  maxAgeMs: number,
  workspaceRoots: readonly string[] = [],
  now: number = Date.now(),
  temporaryDirectory: string = tmpdir()
): number {
  const cutoff = now - maxAgeMs
  let removed = cleanDirectory(temporaryDirectory, TEMP_PROMPT_NAME, cutoff)
  for (const workspaceRoot of workspaceRoots) {
    const promptDirectory = join(resolve(workspaceRoot), '.git', 'ai-factory-prompts')
    removed += cleanDirectory(promptDirectory, WORKSPACE_PROMPT_NAME, cutoff)
  }
  return removed
}

export function cleanupStaleWorkspacePromptDirectory(
  promptDirectory: string,
  maxAgeMs: number,
  now: number = Date.now()
): number {
  return cleanDirectory(promptDirectory, WORKSPACE_PROMPT_NAME, now - maxAgeMs)
}
