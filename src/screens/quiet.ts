import { createContext, useContext } from 'react'

/**
 * «Не учитываемый» месяц не зовёт (Р-107): то, что блоки «Месяца» говорят
 * красным, на его экране — серым. Слова те же: чего в числе нет, названо
 * всегда (Р-04). Ответ формы на нажатие остаётся красным — его ждут.
 */
const Quiet = createContext(false)

export const QuietMonth = Quiet.Provider

/** Класс предупреждения: `error`, а на экране отмеченного месяца — `muted`. */
export function useAlarm(): 'error' | 'muted' {
  return useContext(Quiet) ? 'muted' : 'error'
}
