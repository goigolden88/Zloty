/**
 * Необычная дата — вопрос до записи, а не запрет (Р-99): опечатка в годе молча
 * подменяет «Капитал» и прячет операцию из месяца, а запись заранее законна.
 * Прошлые даты вопроса не вызывают.
 */

import { formatMonth, isDateStr, monthOf, type DateStr } from '../shared/core/dates.ts'

/** Раньше этого года — скорее опечатка, чем дата. */
export const OLDEST_YEAR = 2000

export type DateQuestion = {
  text: string
  /** Можно ли записать как есть. Год из одной-двух цифр — нет: такую дату не показать, экран на ней упал бы. */
  writable: boolean
}

/** Незаполненная дата — не вопрос: о ней говорит сама форма. */
const FILLED = /^\d{4}-\d{2}-\d{2}$/

/** `0026-12-24` → `24.12.0026`: год — как вписан, а `formatDate` ядра на нём кидает. */
const shown = (day: DateStr) => day.split('-').reverse().join('.')

/** Тот же день через год; 29 февраля остаётся им: строка только сравнивается. */
const yearAfter = (day: DateStr) => `${Number(day.slice(0, 4)) + 1}${day.slice(4)}`

/** `lead` — с чего начать фразу: дата одна или это начало периода. */
function pastQuestion(day: DateStr, lead = 'Дата —'): DateQuestion | null {
  if (Number(day.slice(0, 4)) >= OLDEST_YEAR) return null
  if (!isDateStr(day)) {
    return { text: `${lead} ${shown(day)}. Такого года приложение не читает, записать нельзя: поправьте дату.`, writable: false }
  }
  return { text: `${lead} ${shown(day)}: это раньше ${OLDEST_YEAR} года, похоже на опечатку.`, writable: true }
}

/** Снимок: позже сегодняшнего дня или раньше `OLDEST_YEAR`. */
export function snapshotDateQuestion(day: DateStr, today: DateStr): DateQuestion | null {
  if (!FILLED.test(day)) return null
  const past = pastQuestion(day)
  if (past || day <= today) return past
  return {
    text: `Дата снимка — ${shown(day)}, этот день ещё не наступил. «Капитал» будет открываться на ${shown(day)}, а не на сегодняшнем дне.`,
    writable: true,
  }
}

/** Операция: больше чем на год вперёд или раньше `OLDEST_YEAR`. */
export function entryDateQuestion(day: DateStr, today: DateStr): DateQuestion | null {
  if (!FILLED.test(day)) return null
  const past = pastQuestion(day)
  if (past || day <= yearAfter(today)) return past
  return {
    text: `Дата операции — ${shown(day)}, это больше чем на год вперёд. Она ляжет в свой месяц — ${formatMonth(monthOf(day))}, в нынешнем её не будет.`,
    writable: true,
  }
}

/** `field` — какую из двух дат поправить; необычны обе — начало. */
export type PeriodQuestion = DateQuestion & { field: 'from' | 'to' }

/**
 * Итог за период (Р-101): начало раньше `OLDEST_YEAR` или конец больше чем на
 * год вперёд. Необычны обе даты — названы обе: «Записать всё равно» запишет их
 * разом. Начало позже конца — не вопрос, а отказ самой формы.
 */
export function periodDateQuestion(from: DateStr, to: DateStr, today: DateStr): PeriodQuestion | null {
  if (!FILLED.test(from) || !FILLED.test(to)) return null
  const start = pastQuestion(from, 'Период итога начинается')
  if (start && !start.writable) return { ...start, field: 'from' }
  const end =
    to > yearAfter(today)
      ? `Период итога кончается ${shown(to)}, это больше чем на год вперёд. Итог ляжет на каждый месяц периода, по ${formatMonth(monthOf(to))}.`
      : null
  if (start) return { text: end ? `${start.text} ${end}` : start.text, writable: true, field: 'from' }
  return end ? { text: end, writable: true, field: 'to' } : null
}
