import React, { createContext, useCallback, useContext, useEffect, useState } from "react";
import { prefs } from "../prefs";
import { POS_LOCALE_LABELS, PosLocale, posDictionaries } from "./dictionaries";

interface I18nContextType {
  locale: PosLocale;
  setLocale: (locale: PosLocale) => void;
  toggleLocale: () => void;
  t: (key: string, params?: Record<string, string | number>) => string;
  locales: Array<{ id: PosLocale; label: string }>;
}

const LOCALE_PREF = "locale";

const isLocale = (value: string | null): value is PosLocale => value === "en" || value === "ml";

const I18nContext = createContext<I18nContextType>({
  locale: "en",
  setLocale: () => {},
  toggleLocale: () => {},
  t: (key) => posDictionaries.en[key] ?? key,
  locales: [],
});

export const I18nProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [locale, setLocaleState] = useState<PosLocale>(() => {
    const stored = prefs.get(LOCALE_PREF);
    return isLocale(stored) ? stored : "en";
  });

  useEffect(() => {
    prefs.set(LOCALE_PREF, locale);
    document.documentElement.lang = locale;
  }, [locale]);

  const setLocale = useCallback((next: PosLocale) => setLocaleState(next), []);
  const toggleLocale = useCallback(
    () => setLocaleState((prev) => (prev === "en" ? "ml" : "en")),
    []
  );

  const t = useCallback(
    (key: string, params?: Record<string, string | number>) => {
      const template = posDictionaries[locale][key] ?? posDictionaries.en[key] ?? key;
      if (!params) return template;
      return template.replace(/\{(\w+)\}/g, (match, name) =>
        params[name] !== undefined ? String(params[name]) : match
      );
    },
    [locale]
  );

  return (
    <I18nContext.Provider
      value={{
        locale,
        setLocale,
        toggleLocale,
        t,
        locales: Object.entries(POS_LOCALE_LABELS).map(([id, label]) => ({
          id: id as PosLocale,
          label,
        })),
      }}
    >
      {children}
    </I18nContext.Provider>
  );
};

export const useI18n = (): I18nContextType => useContext(I18nContext);
