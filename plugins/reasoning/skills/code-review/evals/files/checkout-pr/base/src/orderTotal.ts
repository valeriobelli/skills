import type { NonEmptyOrder } from './schema'

export const CHECKOUT_STEPS = ['cart', 'shipping', 'payment', 'confirm'] as const

export const computeSubtotalCents = (order: NonEmptyOrder) =>
  order.items.reduce((sum, item) => sum + item.cents * item.quantity, 0)
