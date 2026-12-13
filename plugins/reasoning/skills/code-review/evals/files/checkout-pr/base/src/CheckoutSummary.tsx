type Props = {
  subtotalCents: number
}

export const CheckoutSummary = ({ subtotalCents }: Props) => (
  <section aria-label="Order summary">
    <p>Total: ${(subtotalCents / 100).toFixed(2)}</p>
  </section>
)
