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

function pastQuestion(day: DateStr): DateQuestion | null {
  if (Number(day.slice(0, 4)) >= OLDEST_YEAR) return null
  if (!isDateStr(day)) {
    return { text: `Дата — ${shown(day)}. Такого года приложение не читает, записать нельзя: поправьте дату.`, writable: false }
  }
  return { text: `Дата — ${shown(day)}: это раньше ${OLDEST_YEAR} года, похоже на опечатку.`, writable: true }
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
