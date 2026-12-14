import { createContext, type ReactNode, useContext } from 'react'

export type Locale = {
  currency: 'EUR' | 'GBP'
  tag: 'de-DE' | 'en-GB' | 'es-ES' | 'fr-FR' | 'it-IT'
}

const LocaleContext = createContext<Locale>({ currency: 'EUR', tag: 'it-IT' })

export const LocaleProvider = ({ children, value }: { children: ReactNode; value: Locale }) => (
  <LocaleContext.Provider value={value}>{children}</LocaleContext.Provider>
)

export const useLocale = () => useContext(LocaleContext)
