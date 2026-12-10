// Translation for toasts fired OUTSIDE React -- stores, and anything else that reports
// to the user without a component around it to call `useScopedT`.

import { DEFAULT_LOCALE, type I18nNamespace, LOCALE_STORAGE_KEY, type Locale } from "./config";
import { getAvailableLocales, translate } from "./loader";

/**
 * The language a toast fired outside React speaks. Same source as `I18nProvider` (stored
 * preference, else the default), validated so a stale value cannot push `translate` onto a locale
 * it does not have.
 */
function toastLocale(): Locale {
	let locale: Locale = DEFAULT_LOCALE;
	try {
		const stored = localStorage.getItem(LOCALE_STORAGE_KEY);
		if (stored && getAvailableLocales().includes(stored as Locale)) locale = stored as Locale;
	} catch {
		// localStorage may be unavailable -- the default locale is a fine answer.
	}
	return locale;
}

/** Toasts fired outside React still have to speak the user's language. */
export function toastText(
	namespace: I18nNamespace,
	key: string,
	vars?: Record<string, string | number>,
): string {
	return translate(toastLocale(), namespace, key, vars);
}

/**
 * A toast that counts something, in the repo's One/Many convention (see `scriptMatchedKey`): the
 * catalog has `${key}One` and `${key}Many`, and the form is chosen by the plural category of the
 * user's language, not by `count === 1` (French counts 0 as one). `{{count}}` is filled in.
 */
export function toastCountText(
	namespace: I18nNamespace,
	key: string,
	count: number,
	vars?: Record<string, string | number>,
): string {
	const locale = toastLocale();
	const form = new Intl.PluralRules(locale).select(count) === "one" ? "One" : "Many";
	return translate(locale, namespace, `${key}${form}`, { ...vars, count });
}
