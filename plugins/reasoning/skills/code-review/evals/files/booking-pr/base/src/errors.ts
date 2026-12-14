export const reportError = (error: unknown, context: Record<string, string> = {}) => {
  console.error('[error-tracker]', error, context)
}
