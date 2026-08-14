import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { detectAutoVerificationCommands } from './verification-profile-service.js'

const tempDirectories: string[] = []

function createProject(files: Record<string, string>): string {
  const directory = mkdtempSync(join(tmpdir(), 'verification-detection-'))
  tempDirectories.push(directory)
  for (const [name, content] of Object.entries(files)) writeFileSync(join(directory, name), content)
  return directory
}

afterEach(() => {
  while (tempDirectories.length > 0) {
    const directory = tempDirectories.pop()
    if (directory) rmSync(directory, { recursive: true, force: true })
  }
})

describe('automatic verification detection', () => {
  it('detects Maven and prefers its platform wrapper', () => {
    const project = createProject({ 'pom.xml': '<project/>', 'mvnw.cmd': '' })
    assert.deepEqual(detectAutoVerificationCommands(project, 'win32'), [
      {
        name: 'Maven test',
        command: './mvnw.cmd test',
        required: true,
        timeout: 600000
      }
    ])
  })

  it('detects Gradle and dotnet projects', () => {
    const project = createProject({
      'build.gradle.kts': 'plugins {}',
      gradlew: '',
      'My App.sln': ''
    })
    assert.deepEqual(detectAutoVerificationCommands(project, 'linux'), [
      {
        name: 'Gradle test',
        command: './gradlew test',
        required: true,
        timeout: 600000
      },
      {
        name: '.NET test',
        command: 'dotnet test "My App.sln"',
        required: true,
        timeout: 600000
      }
    ])
  })

  it('returns no commands for an unknown project instead of silently passing it', () => {
    const project = createProject({ 'README.md': 'unknown project' })
    assert.deepEqual(detectAutoVerificationCommands(project), [])
  })
})
