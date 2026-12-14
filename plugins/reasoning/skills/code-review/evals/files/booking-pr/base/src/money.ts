import type { Locale } from './locale'

export const formatMoney = (cents: number, { currency, tag }: Locale) =>
  new Intl.NumberFormat(tag, { currency, style: 'currency' }).format(cents / 100)
