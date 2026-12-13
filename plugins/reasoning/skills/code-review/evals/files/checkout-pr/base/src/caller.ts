import { computeSubtotalCents } from './orderTotal'
import type { NonEmptyOrder, OrderItem } from './schema'

export const submitValidatedOrder = (orderId: string, rawItems: readonly OrderItem[]) => {
  if (rawItems.length === 0) {
    throw new Error('Order must contain at least one item')
  }

  const order: NonEmptyOrder = {
    id: orderId,
    items: [rawItems[0], ...rawItems.slice(1)],
  }

  return {
    orderId: order.id,
    totalCents: computeSubtotalCents(order),
  }
}
