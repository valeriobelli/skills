type EventName = 'slot_list_viewed' | 'slot_selected'

export const track = (event: EventName, properties: Record<string, number | string> = {}) =>
  fetch('/api/track', { body: JSON.stringify({ event, properties }), method: 'POST' }).catch(() => undefined)
