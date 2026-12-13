import type { DiscountQuote } from './schema'

export const DiscountBadge = ({ quote }: { quote: DiscountQuote }) => (
  <span role="status">
    {quote.code}: -{quote.kind === 'percent' ? `${quote.amountCents}%` : `$${(quote.amountCents / 100).toFixed(2)}`}
  </span>
)
