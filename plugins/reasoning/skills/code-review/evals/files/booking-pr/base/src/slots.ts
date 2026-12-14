export type Slot = {
  id: string
  priceCents: number
  startsAt: string
}

export const parseSlots = (raw: unknown): Slot[] => {
  if (!Array.isArray(raw)) {
    throw new Error('Unexpected slots payload')
  }

  return raw.map((item: Record<string, unknown>) => {
    if (typeof item.id !== 'string' || typeof item.priceCents !== 'number' || typeof item.startsAt !== 'string') {
      throw new Error('Unexpected slot')
    }

    return { id: item.id, priceCents: item.priceCents, startsAt: item.startsAt }
  })
}

export const fetchSlots = async (serviceId: string, date: string, signal?: AbortSignal) => {
  const response = await fetch(`/api/slots?${new URLSearchParams({ date, serviceId })}`, { signal })

  if (!response.ok) {
    throw new Error(`Slots request failed: ${response.status}`)
  }

  return parseSlots(await response.json())
}
