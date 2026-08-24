import { existsSync, readdirSync, readFileSync } from 'fs'
import { join } from 'path'
import { parseArgvCommand } from '../utils/command-parser.js'
import { getChildEnvironmentNameValidationError } from './child-environment-policy.js'

export interface VerificationCommand {
  name: string
  command: string
  required: boolean
  timeout: number
  /** Exact non-sensitive manager variables this project command may inherit. Default: none. */
  envAllowlist?: string[]
}

export interface VerificationProfile {
  projectPath: string
  name: string
  commands: VerificationCommand[]
}

function isVerificationObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Single structural validator for API writes and every persisted-profile read. Keeping this in
 * the profile service prevents a malformed row from being hashed into apparently valid evidence.
 */
export function getVerificationCommandsValidationError(value: unknown): string | null {
  if (!Array.isArray(value)) return 'commands must be an array'
  if (value.length > 20) return 'commands must contain at most 20 entries'
  for (const command of value) {
    if (!isVerificationObject(command)) return 'Each command must be an object'
    if (typeof command.name !== 'string' || !command.name.trim() || command.name.length > 100) {
      return 'Each command name must be a non-empty string of at most 100 characters'
    }
    if (
      typeof command.command !== 'string' ||
      !command.command.trim() ||
      command.command.length > 1000
    ) {
      return 'Each command must be a non-empty string of at most 1000 characters'
    }
    if (
      command.timeout !== undefined &&
      (!Number.isInteger(command.timeout) ||
        Number(command.timeout) < 1000 ||
        Number(command.timeout) > 600000)
    ) {
      return 'Command timeout must be an integer between 1000 and 600000 milliseconds'
    }
    if (command.required !== undefined && typeof command.required !== 'boolean') {
      return 'Command required must be boolean'
    }
    if (command.envAllowlist !== undefined) {
      if (!Array.isArray(command.envAllowlist)) {
        return 'Command envAllowlist must be an array'
      }
      if (command.envAllowlist.length > 20) {
        return 'Command envAllowlist must contain at most 20 entries'
      }
      const seen = new Set<string>()
      for (const name of command.envAllowlist) {
        if (typeof name !== 'string') {
          return 'Command envAllowlist entries must be strings'
        }
        const normalized = name.trim().toUpperCase()
        const validationError = getChildEnvironmentNameValidationError(name.trim())
        if (validationError) return validationError
        if (seen.has(normalized)) {
          return `Command envAllowlist must not contain duplicate names: ${name}`
        }
        seen.add(normalized)
      }
    }
    try {
      parseArgvCommand(command.command)
    } catch (error: unknown) {
      return error instanceof Error ? error.message : 'Invalid verification command'
    }
  }
  return null
}

/** Validate and canonicalize commands before building a profile snapshot or persisting a row. */
export function normalizeVerificationCommands(value: unknown): VerificationCommand[] {
  const validationError = getVerificationCommandsValidationError(value)
  if (validationError) throw new Error(`Verification profile commands are invalid: ${validationError}`)
  return (value as Array<Record<string, unknown>>).map(command => {
    const envAllowlist = Array.isArray(command.envAllowlist)
      ? command.envAllowlist.map(name => String(name).trim())
      : []
    return {
      name: String(command.name).trim(),
      command: String(command.command).trim(),
      required: command.required !== false,
      timeout: command.timeout === undefined ? 120000 : Number(command.timeout),
      ...(envAllowlist.length > 0 ? { envAllowlist } : {})
    }
  })
}

function addUniqueCommand(
  commands: VerificationCommand[],
  command: Omit<VerificationCommand, 'required' | 'envAllowlist'>
): void {
  if (commands.some(existing => existing.command === command.command)) return
  commands.push({ ...command, required: true })
}

/** 只检测项目结构，不运行任何命令。 */
export function detectAutoVerificationCommands(
  projectPath: string,
  platform: NodeJS.Platform = process.platform
): VerificationCommand[] {
  const commands: VerificationCommand[] = []
  const packagePath = join(projectPath, 'package.json')
  if (existsSync(packagePath)) {
    const pkg = JSON.parse(readFileSync(packagePath, 'utf-8')) as {
      scripts?: Record<string, string>
    }
    for (const script of ['test', 'build', 'lint', 'typecheck']) {
      if (!pkg.scripts?.[script]) continue
      addUniqueCommand(commands, {
        name: `npm ${script}`,
        command: script === 'test' ? 'npm test' : `npm run ${script}`,
        timeout: script === 'test' ? 120000 : 180000
      })
    }
  }

  if (existsSync(join(projectPath, 'Cargo.toml'))) {
    addUniqueCommand(commands, { name: 'cargo test', command: 'cargo test', timeout: 300000 })
  }
  if (existsSync(join(projectPath, 'go.mod'))) {
    addUniqueCommand(commands, { name: 'go test', command: 'go test ./...', timeout: 120000 })
  }
  if (existsSync(join(projectPath, 'pyproject.toml'))) {
    addUniqueCommand(commands, {
      name: 'pytest',
      command: 'python -m pytest',
      timeout: 120000
    })
  }

  if (existsSync(join(projectPath, 'pom.xml'))) {
    const wrapper =
      platform === 'win32' && existsSync(join(projectPath, 'mvnw.cmd'))
        ? './mvnw.cmd'
        : existsSync(join(projectPath, 'mvnw'))
          ? './mvnw'
          : 'mvn'
    addUniqueCommand(commands, {
      name: 'Maven test',
      command: `${wrapper} test`,
      timeout: 600000
    })
  }

  const hasGradleProject = ['build.gradle', 'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts'].some(
    file => existsSync(join(projectPath, file))
  )
  if (hasGradleProject) {
    const wrapper =
      platform === 'win32' && existsSync(join(projectPath, 'gradlew.bat'))
        ? './gradlew.bat'
        : existsSync(join(projectPath, 'gradlew'))
          ? './gradlew'
          : 'gradle'
    addUniqueCommand(commands, {
      name: 'Gradle test',
      command: `${wrapper} test`,
      timeout: 600000
    })
  }

  const dotnetTarget = readdirSync(projectPath, { withFileTypes: true })
    .filter(entry => entry.isFile() && /\.(?:sln|slnx|csproj|fsproj)$/i.test(entry.name))
    .map(entry => entry.name)
    .sort()[0]
  if (dotnetTarget) {
    const quotedTarget = dotnetTarget.includes(' ') ? `"${dotnetTarget}"` : dotnetTarget
    addUniqueCommand(commands, {
      name: '.NET test',
      command: `dotnet test ${quotedTarget}`,
      timeout: 600000
    })
  }

  return commands
}
