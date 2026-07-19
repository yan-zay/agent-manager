/** Splits a verification command into argv without invoking a shell. */
export function parseArgvCommand(command: string): { executable: string; args: string[] } {
  const tokens: string[] = []
  let token = ''
  let quote: '"' | "'" | null = null

  for (const char of command.trim()) {
    if (quote) {
      if (char === quote) quote = null
      else token += char
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
    } else if (/\s/.test(char)) {
      if (token) {
        tokens.push(token)
        token = ''
      }
    } else if (/[&|;<>\r\n]/.test(char)) {
      throw new Error(`Shell operator is not allowed in verification command: ${char}`)
    } else {
      token += char
    }
  }

  if (quote) throw new Error('Unclosed quote in verification command')
  if (token) tokens.push(token)
  const executable = tokens.shift()
  if (!executable) throw new Error('Verification command is empty')
  return { executable, args: tokens }
}
