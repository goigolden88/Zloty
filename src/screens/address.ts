/**
 * Адрес приложения — того, где открыт промпт, а не константа: ссылка на чек
 * из беседы должна вести туда же — на сайт, на копию друга, на локальный
 * сервер (Р-65, п. 5).
 */
export function appAddress(): string {
  return `${location.origin}${import.meta.env.BASE_URL}`
}
