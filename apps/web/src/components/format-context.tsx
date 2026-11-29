'use client';
import { type ReactNode, createContext, useContext } from 'react';

export interface FormatSettings {
  locale: string;
  baseCurrency: string;
  timeZone: string;
}

const Ctx = createContext<FormatSettings>({ locale: 'fr-FR', baseCurrency: 'EUR', timeZone: 'Europe/Paris' });

export function FormatProvider({ value, children }: { value: FormatSettings; children: ReactNode }) {
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useFormat(): FormatSettings {
  return useContext(Ctx);
}
