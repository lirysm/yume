import { useSyncExternalStore } from "react";
import { de } from "./de.ts";
import { en, type Messages } from "./en.ts";
import { es } from "./es.ts";
import { fr } from "./fr.ts";

/**
 * Interface languages. English is the source: every other file implements the `Messages` type,
 * so a missing or extra key fails the typecheck. To add a language: copy `fr.ts`, translate,
 * then add one line here.
 */
export const LOCALES = [
  { id: "en", label: "English", messages: en },
  { id: "fr", label: "Français", messages: fr },
  { id: "de", label: "Deutsch", messages: de },
  { id: "es", label: "Español", messages: es },
] as const satisfies readonly { id: string; label: string; messages: Messages }[];

export type Locale = (typeof LOCALES)[number]["id"];
export type { Messages };

const STORAGE_KEY = "yume.locale";
const listeners = new Set<() => void>();

function isLocale(value: unknown): value is Locale {
  return LOCALES.some((l) => l.id === value);
}

function readLocale(): Locale {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return isLocale(stored) ? stored : "en";
  } catch {
    return "en";
  }
}

let current: Locale = readLocale();
applyDocumentLang(current);

function applyDocumentLang(locale: Locale) {
  if (typeof document !== "undefined") document.documentElement.lang = locale;
}

export function getLocale(): Locale {
  return current;
}

export function setLocale(locale: Locale) {
  if (locale === current) return;
  
  current = locale;
  
  try {
    localStorage.setItem(STORAGE_KEY, locale);
  } catch {
    // storage unavailable: language not remembered
  }
  applyDocumentLang(locale);
  
  for (const l of listeners) l();
}

/** Messages of the current language, outside React (store actions, formatters). */
export function getT(): Messages {
  return LOCALES.find((l) => l.id === current)?.messages ?? en;
}

/** Current language; re-renders the component when it changes. */
export function useLocale(): Locale {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
  );
}

/** Messages of the current language: `const t = useT(); t.sidebar.newThread`. */
export function useT(): Messages {
  const locale = useLocale();
  return LOCALES.find((l) => l.id === locale)?.messages ?? en;
}
