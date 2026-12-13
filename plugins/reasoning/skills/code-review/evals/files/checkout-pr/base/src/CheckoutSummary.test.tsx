import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { CheckoutSummary } from './CheckoutSummary'

describe('CheckoutSummary', () => {
  it('renders formatted subtotal', () => {
    render(<CheckoutSummary subtotalCents={2500} />)

    expect(screen.getByText('Total: $25.00')).toBeInTheDocument()
  })
})
