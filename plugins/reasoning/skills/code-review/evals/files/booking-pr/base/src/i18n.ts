import type { Locale } from './locale'

type Message = string | { one: string; other: string }

const messages: Record<Locale['tag'], Record<string, Message>> = {
  'de-DE': {
    'booking.date': 'Datum',
    'booking.slots.available': { one: '{count} Termin frei', other: '{count} Termine frei' },
    'booking.title': 'Termin buchen',
  },
  'en-GB': {
    'booking.date': 'Date',
    'booking.slots.available': { one: '{count} slot available', other: '{count} slots available' },
    'booking.title': 'Book a slot',
  },
  'es-ES': {
    'booking.date': 'Fecha',
    'booking.slots.available': { one: '{count} hora disponible', other: '{count} horas disponibles' },
    'booking.title': 'Reserva una cita',
  },
  'fr-FR': {
    'booking.date': 'Date',
    'booking.slots.available': { one: '{count} créneau disponible', other: '{count} créneaux disponibles' },
    'booking.title': 'Réserver un créneau',
  },
  'it-IT': {
    'booking.date': 'Data',
    'booking.slots.available': { one: '{count} orario libero', other: '{count} orari liberi' },
    'booking.title': 'Prenota un orario',
  },
}

export const translate = (tag: Locale['tag'], key: string, vars: Record<string, number | string> = {}) => {
  const message = messages[tag][key] ?? key
  const template =
    typeof message === 'string' ? message : message[new Intl.PluralRules(tag).select(Number(vars.count)) === 'one' ? 'one' : 'other']

  return template.replace(/\{(\w+)\}/g, (_, name: string) => String(vars[name] ?? ''))
}
