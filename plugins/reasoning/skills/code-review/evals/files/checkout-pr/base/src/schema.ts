export type OrderItem = {
  sku: string
  cents: number
  quantity: number
  warehouse: 'eu-central' | 'us-east'
}

export type NonEmptyOrder = {
  id: string
  items: readonly [OrderItem, ...OrderItem[]]
}

export type DiscountQuote = {
  code: string
  amountCents: number
  kind: 'percent' | 'fixed'
}

export const parseDiscountQuote = (raw: unknown): DiscountQuote | null => {
  if (typeof raw !== 'object' || raw === null) return null
  const record = raw as Record<string, unknown>
  if (
    typeof record.code === 'string' &&
    typeof record.amountCents === 'number' &&
    Number.isFinite(record.amountCents) &&
    (record.kind === 'percent' || record.kind === 'fixed')
  ) {
    return {
      code: record.code,
      amountCents: record.amountCents,
      kind: record.kind,
    }
  }
  return null
}
