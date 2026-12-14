import { useState } from 'react'
import { translate } from './i18n'
import { useLocale } from './locale'

type Props = {
  initialDate: string
  serviceId: string
}

export const BookingPage = ({ initialDate, serviceId }: Props) => {
  const locale = useLocale()
  const [date, setDate] = useState(initialDate)

  return (
    <main data-service-id={serviceId}>
      <h1>{translate(locale.tag, 'booking.title')}</h1>
      <input
        aria-label={translate(locale.tag, 'booking.date')}
        onChange={(event) => setDate(event.target.value)}
        type="date"
        value={date}
      />
    </main>
  )
}
