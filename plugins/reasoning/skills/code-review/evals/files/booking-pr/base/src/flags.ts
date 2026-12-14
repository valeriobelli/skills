const enabledFlags = new Set(['beta-q7-slot-picker'])

export const useFlag = (name: string) => enabledFlags.has(name)
