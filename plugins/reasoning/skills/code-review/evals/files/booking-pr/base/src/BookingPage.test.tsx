import { render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it } from 'vitest'
import { BookingPage } from './BookingPage'
import { LocaleProvider } from './locale'

const SpanishLocale = ({ children }: { children: ReactNode }) => (
  <LocaleProvider value={{ currency: 'EUR', tag: 'es-ES' }}>{children}</LocaleProvider>
)

describe('BookingPage', () => {
  it('shows the title in the visitor locale', () => {
    render(<BookingPage initialDate="2026-03-02" serviceId="svc-1" />, { wrapper: SpanishLocale })

    expect(screen.getByRole('heading', { name: 'Reserva una cita' })).toBeInTheDocument()
  })
})
