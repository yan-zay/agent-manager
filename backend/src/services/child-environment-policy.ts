/**
 * Fail-closed environment policy for every untrusted child process.
 *
 * Child processes must not inherit the manager's complete environment. The small baseline below
 * contains only operating-system, locale, user-directory and toolchain discovery variables. A
 * caller can additionally inherit named non-sensitive variables, while provider credentials need
 * an exact `allowedSensitiveNames` entry. Control-plane and database credentials are hard denied
 * even when a caller attempts to allow or overlay them.
 */

export interface ChildEnvironmentPolicyOptions {
  /** Source used for baseline and explicitly inherited variables. */
  source?: NodeJS.ProcessEnv
  /** Additional non-sensitive names copied from source (for example a project build flag). */
  allowedNames?: readonly string[]
  /** Exact provider-owned credential/config names copied from source or accepted from overlay. */
  allowedSensitiveNames?: readonly string[]
  /** Explicit values injected by trusted control-plane code after the inheritance decision. */
  overlay?: NodeJS.ProcessEnv
  /** Used by tests and documented to make case-insensitive Windows behavior explicit. */
  platform?: NodeJS.Platform
}

const SAFE_BASELINE_NAMES = new Set(
  [
    // Executable and operating-system discovery.
    'PATH',
    'PATHEXT',
    'SYSTEMROOT',
    'WINDIR',
    'COMSPEC',
    'OS',
    'PROCESSOR_ARCHITECTURE',
    'PROCESSOR_IDENTIFIER',
    'PROCESSOR_LEVEL',
    'PROCESSOR_REVISION',
    'NUMBER_OF_PROCESSORS',
    // User, temporary and application configuration directories.
    'HOME',
    'USERPROFILE',
    'HOMEDRIVE',
    'HOMEPATH',
    'USER',
    'USERNAME',
    'LOGNAME',
    'TEMP',
    'TMP',
    'TMPDIR',
    'APPDATA',
    'LOCALAPPDATA',
    'PROGRAMDATA',
    'PROGRAMFILES',
    'PROGRAMFILES(X86)',
    'COMMONPROGRAMFILES',
    'COMMONPROGRAMFILES(X86)',
    'XDG_CONFIG_HOME',
    'XDG_CACHE_HOME',
    'XDG_DATA_HOME',
    'XDG_STATE_HOME',
    'XDG_RUNTIME_DIR',
    // Locale and terminal behavior.
    'LANG',
    'LANGUAGE',
    'LC_ALL',
    'LC_CTYPE',
    'TZ',
    'TERM',
    'COLORTERM',
    'SHELL',
    // Common language/runtime discovery. These are paths, not manager credentials.
    'JAVA_HOME',
    'JRE_HOME',
    'M2_HOME',
    'MAVEN_HOME',
    'GRADLE_HOME',
    'DOTNET_ROOT',
    'DOTNET_CLI_HOME',
    'NUGET_PACKAGES',
    'GOPATH',
    'GOROOT',
    'GOMODCACHE',
    'CARGO_HOME',
    'RUSTUP_HOME',
    'PYTHONHOME',
    'PYTHONPATH',
    'VIRTUAL_ENV',
    'CONDA_PREFIX',
    'NODE_PATH',
    'NVM_HOME',
    'NVM_SYMLINK',
    'PNPM_HOME',
    'BUN_INSTALL',
    // Network trust and non-credentialed proxy routing. Credential-bearing values are rejected.
    'SSL_CERT_FILE',
    'SSL_CERT_DIR',
    'NODE_EXTRA_CA_CERTS',
    'HTTP_PROXY',
    'HTTPS_PROXY',
    'ALL_PROXY',
    'NO_PROXY',
    // Explicitly harmless process behavior and the fake-CLI integration fixture path.
    'CI',
    'AI_FACTORY_FAKE_CLI_LOG'
  ].map((name) => name.toUpperCase())
)

const PROVIDER_CONFIGURATION_NAMES = new Set([
  'OPENAI_API_KEY',
  'OPENAI_BASE_URL',
  'CODEX_HOME',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_BASE_URL',
  'DEEPSEEK_API_KEY',
  'DEEPSEEK_BASE_URL'
])

function canonicalName(name: string): string {
  return name.trim().toUpperCase()
}

/** Credentials that belong to the control plane can never be delegated to a child. */
export function isHardDeniedChildEnvironmentName(name: string): boolean {
  const normalized = canonicalName(name)
  return (
    normalized === 'AI_FACTORY_CONTROL_TOKEN' ||
    normalized === 'PGPASSWORD' ||
    /(?:^|_)MYSQL(?:_|$)/.test(normalized) ||
    /(?:^|_)(?:DATABASE|DB)_(?:URL|URI|DSN|CONNECTION|CONNECTION_STRING|HOST|PORT|USER|USERNAME|PASSWORD|PASSWD|NAME)(?:_|$)/.test(
      normalized
    ) ||
    /(?:^|_)(?:MONGO(?:DB)?|POSTGRES(?:QL)?|PG|REDIS|MARIADB|SQLSERVER)_(?:URL|URI|DSN|PASSWORD|PASSWD|CONNECTION_STRING)(?:_|$)/.test(
      normalized
    ) ||
    /^(?:PGHOST|PGHOSTADDR|PGPORT|PGUSER|PGDATABASE|PGSERVICE|PGSERVICEFILE|PGPASSFILE)$/i.test(
      normalized
    ) ||
    normalized === 'SQLALCHEMY_DATABASE_URI'
  )
}

/** Names that are secrets/capabilities or known provider authentication configuration. */
export function isSensitiveChildEnvironmentName(name: string): boolean {
  const normalized = canonicalName(name)
  if (isHardDeniedChildEnvironmentName(normalized)) return true
  if (PROVIDER_CONFIGURATION_NAMES.has(normalized)) return true
  return /(?:^|_)(?:API_?)?KEY(?:_|$)|SECRET|TOKEN|PASS(?:WORD|WD)|CREDENTIAL|AUTH(?:ORIZATION)?|COOKIE|PRIVATE_KEY/.test(
    normalized
  )
}

/** Reject credentials or database connection material hidden behind an innocuous variable name. */
export function isSensitiveChildEnvironmentValue(value: string): boolean {
  const trimmed = value.trim()
  if (!trimmed) return false
  return (
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/i.test(trimmed) ||
    /\b(?:bearer|basic)\s+[A-Za-z0-9+/_.=-]{8,}/i.test(trimmed) ||
    /^(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{16,}|glpat-[A-Za-z0-9_-]{16,}|AKIA[A-Z0-9]{16}|eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/.test(
      trimmed
    ) ||
    /(?:^|[?&;\s])(?:api[-_]?key|secret|token|password|passwd|credential|authorization|cookie)\s*[:=]\s*\S+/i.test(
      trimmed
    ) ||
    /(?:mysql|mariadb|postgres(?:ql)?|mongodb(?:\+srv)?|redis|sqlserver):\/\//i.test(
      trimmed
    ) ||
    /^[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s/:@]+:[^\s/@]+@/.test(trimmed)
  )
}

/**
 * Values that must never cross an untrusted process boundary, even when the variable name is an
 * explicitly allowed provider credential. This is intentionally narrower than
 * `isSensitiveChildEnvironmentValue`: a real API key is expected to look secret and is safe only
 * under its exact provider-owned name, while database/credential-bearing URIs are never a valid
 * provider key or base URL.
 */
function isForbiddenDelegatedCredentialValue(value: string): boolean {
  const trimmed = value.trim()
  if (!trimmed) return false
  return (
    /(?:mysql|mariadb|postgres(?:ql)?|mongodb(?:\+srv)?|redis|sqlserver):\/\//i.test(
      trimmed
    ) ||
    /^[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s/:@]+:[^\s/@]+@/.test(trimmed) ||
    /(?:^|[?&;\s])(?:api[-_]?key|secret|token|password|passwd|credential|authorization|cookie)\s*[:=]\s*\S+/i.test(
      trimmed
    )
  )
}

export function getChildEnvironmentNameValidationError(name: string): string | null {
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(name)) {
    return 'Environment variable names must use 1-128 ASCII letters, digits, or underscores'
  }
  if (isHardDeniedChildEnvironmentName(name)) {
    return `Environment variable is control-plane/database restricted: ${name}`
  }
  if (isSensitiveChildEnvironmentName(name)) {
    return `Sensitive environment variable is not allowed for verification: ${name}`
  }
  return null
}

function sourceEntriesByCanonicalName(source: NodeJS.ProcessEnv): Map<string, [string, string]> {
  const entries = new Map<string, [string, string]>()
  for (const [name, value] of Object.entries(source)) {
    if (typeof value !== 'string' || value.includes('\0')) continue
    entries.set(canonicalName(name), [name, value])
  }
  return entries
}

/**
 * Return a new environment object. No entry is included merely because it exists in process.env.
 * Matching is case-insensitive on every platform so casing cannot bypass the security rules.
 */
export function buildScrubbedChildEnvironment(
  options: ChildEnvironmentPolicyOptions = {}
): NodeJS.ProcessEnv {
  const source = options.source ?? process.env
  const sourceEntries = sourceEntriesByCanonicalName(source)
  const allowedNames = new Set((options.allowedNames ?? []).map(canonicalName))
  const allowedSensitiveNames = new Set(
    (options.allowedSensitiveNames ?? []).map(canonicalName)
  )
  const result = new Map<string, [string, string]>()

  const admit = (
    name: string,
    value: string | undefined,
    explicitlySensitive = false
  ): void => {
    if (typeof value !== 'string' || value.includes('\0')) return
    const normalized = canonicalName(name)
    if (!normalized || isHardDeniedChildEnvironmentName(normalized)) return
    const sensitiveName = isSensitiveChildEnvironmentName(normalized)
    const exactSensitiveGrant =
      explicitlySensitive && allowedSensitiveNames.has(normalized)
    if (sensitiveName && !exactSensitiveGrant) return
    if (exactSensitiveGrant) {
      // The exact provider name is the security boundary for a key/token. A base URL must still
      // be credential-free, and no explicitly granted name may smuggle database connection data.
      if (isForbiddenDelegatedCredentialValue(value)) return
    } else if (isSensitiveChildEnvironmentValue(value)) {
      // Non-sensitive allowlists cannot hide a credential behind an innocuous variable name.
      return
    }
    result.set(normalized, [name, value])
  }

  const inheritedNames = new Set([...SAFE_BASELINE_NAMES, ...allowedNames])
  for (const normalized of inheritedNames) {
    const entry = sourceEntries.get(normalized)
    if (entry) admit(entry[0], entry[1])
  }
  for (const normalized of allowedSensitiveNames) {
    const entry = sourceEntries.get(normalized)
    if (entry) admit(entry[0], entry[1], true)
  }
  for (const [name, value] of Object.entries(options.overlay ?? {})) {
    admit(name, value, allowedSensitiveNames.has(canonicalName(name)))
  }

  // Preserve native casing on Windows and source casing on Unix; security matching above remains
  // case-insensitive on both. The branch documents the intentional cross-platform behavior.
  const environment: NodeJS.ProcessEnv = {}
  for (const [name, value] of result.values()) environment[name] = value
  void options.platform
  return environment
}

/** Minimal environment for Git and other repository inspection commands.
 *
 * A repository may activate hooks, fsmonitor helpers, filters or external diff drivers, so these
 * processes are treated as an untrusted repository boundary even when the executable itself is
 * the system Git binary.
 */
export function buildRepositoryToolEnvironment(
  overlay: NodeJS.ProcessEnv = {}
): NodeJS.ProcessEnv {
  return buildScrubbedChildEnvironment({
    overlay: {
      ...overlay,
      GIT_TERMINAL_PROMPT: '0',
      GIT_PAGER: 'cat'
    }
  })
}
