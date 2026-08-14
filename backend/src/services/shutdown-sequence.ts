export type ShutdownSignal = 'SIGTERM' | 'SIGINT' | 'SIGTERM-equivalent'

/** Runs the service shutdown body against one hard deadline and always clears its timer. */
export async function runShutdownWithDeadline(
  timeoutMs: number,
  operation: () => Promise<void>
): Promise<void> {
  let deadline: NodeJS.Timeout | undefined
  try {
    await Promise.race([
      operation(),
      new Promise<never>((_resolve, reject) => {
        deadline = setTimeout(
          () => reject(new Error(`Shutdown deadline exceeded ${timeoutMs}ms`)),
          timeoutMs
        )
        deadline.unref()
      })
    ])
  } finally {
    if (deadline) clearTimeout(deadline)
  }
}

/** Installs the exact SIGTERM/SIGINT dispatch used by both the server and the chaos service. */
export function registerShutdownSignalHandlers(
  shutdown: (signal: 'SIGTERM' | 'SIGINT') => Promise<void>
): () => void {
  const onSigterm = () => void shutdown('SIGTERM')
  const onSigint = () => void shutdown('SIGINT')
  process.on('SIGTERM', onSigterm)
  process.on('SIGINT', onSigint)
  return () => {
    process.off('SIGTERM', onSigterm)
    process.off('SIGINT', onSigint)
  }
}
