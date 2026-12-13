const SESSION_TTL_MS = 15 * 60 * 1000

export const isSessionFresh = (issuedAtMs: number) =>
  Date.now() - issuedAtMs < SESSION_TTL_MS
