/**
 * О чём напоминать (План, Этап 1, п. 9).
 *
 * Чистые функции, без React, без `db` и без уведомлений: механика окна,
 * звука и разрешений — ядра (`shared/notify.ts`), здесь только правило
 * «есть ли о чём говорить» и текст.
 *
 * Напоминаний два, и они про разное:
 *
 * — **«Внести месяц»** — за прошлый месяц не загружено ни одной записи.
 *   Это главная петля приложения: месяц, который не внесён, не отвечает
 *   на вопрос «сколько я отложил»;
 * — **«Регулярные»** — этого месяца ждут платежи, которых ещё нет.
 *
 * Оба молчат, пока молчать честно: напоминание, которое приходит всегда,
 * перестают читать. Молчат и о месяце, отмеченном «не учитываю» (Р-108).
 */

import { addMonths, formatMonth } from '../../shared/core/dates.ts'
import type { Entry, Note } from '../../app/model.ts'
import { monthOff } from './month-off.ts'
import { waitingIn, type Due, type RecurringData } from './recurring.ts'

/** Что нужно правилам: учёт и заметки — в них отметки месяцев (Р-107). */
export type RemindData = RecurringData & { notes: readonly Note[] }

/**
 * С какого числа напоминать о прошлом месяце.
 *
 * Не с первого: банки формируют выписку не мгновенно, а операции последних
 * чисел доходят с задержкой. Напоминание первого числа пришло бы раньше,
 * чем появилось бы что загружать.
 */
export const REMIND_FROM_DAY = 3

/** С какого числа напоминать о регулярных этого месяца. */
export const RECURRING_FROM_DAY = 10

/** Последний зов месяца, когда напоминает звонок. */
const LAST_RING_DAY = 20

/**
 * По каким числам звать, когда включён звонок (Р-77): он приходит точно в свой
 * день, и повторять одно и то же каждый день незачем.
 */
export const MONTH_RING_DAYS: readonly number[] = [REMIND_FROM_DAY, RECURRING_FROM_DAY, LAST_RING_DAY]
export const RECURRING_RING_DAYS: readonly number[] = [RECURRING_FROM_DAY, LAST_RING_DAY]

/** Текст уведомления — или null, если напоминать не о чем. */
export type Notice = { title: string; body: string } | null

function monthOf(day: string): string {
  return day.slice(0, 7)
}

function dayNumber(day: string): number {
  return Number(day.slice(8, 10))
}

/** Сколько живых записей за месяц: операций — по дате, итогов — накрывающих его. */
export type MonthRecords = { operations: number; totals: number }

/**
 * Записи месяца — операции с датой в нём и итоги периода, которые его
 * накрывают хоть одним днём. Итог периода закрывает месяц, который он
 * накрывает: вносить его второй раз не нужно (Р-12, п. 6).
 */
export function monthRecords(entries: readonly Entry[], month: string): MonthRecords {
  let operations = 0
  let totals = 0
  for (const each of entries) {
    if (each.deleted) continue
    if (each.date?.startsWith(`${month}-`)) operations += 1
    else if (each.period !== undefined && each.period.from <= `${month}-31` && `${month}-01` <= each.period.to) totals += 1
  }
  return { operations, totals }
}

/** Есть ли хоть одна живая запись за этот месяц — операцией или итогом. */
export function monthHasEntries(entries: readonly Entry[], month: string): boolean {
  const { operations, totals } = monthRecords(entries, month)
  return operations + totals > 0
}

/**
 * За какой месяц пора звать «внести месяц» — или null. Правило одно
 * на напоминание и на срез итогов (Р-50): второе рядом разошлось бы молча.
 * Молчит, если месяц уже внесён, если сегодня слишком рано или если записей
 * нет вовсе — новому человеку напоминать не о чем, ему показывают приветствие.
 * Молчит и об отмеченном месяце — а о том, что раньше него, вместо него не зовёт.
 */
export function missingMonth({ entries, notes }: Pick<RemindData, 'entries' | 'notes'>, day: string): string | null {
  if (dayNumber(day) < REMIND_FROM_DAY) return null
  if (entries.every((each) => each.deleted)) return null

  const past = addMonths(monthOf(day), -1)
  return monthHasEntries(entries, past) || monthOff(notes, past) ? null : past
}

/**
 * Регулярные идущего месяца, о которых пора звать: ждут и ещё не внесены.
 * Пусто — звать рано, не о чем или месяц отмечен «не учитываю». Правило одно
 * на напоминание и срез (Р-50).
 */
export function waitingRecurring(data: RemindData, day: string): Due[] {
  const month = monthOf(day)
  if (dayNumber(day) < RECURRING_FROM_DAY || monthOff(data.notes, month)) return []
  return waitingIn(data, month)
}

/**
 * Звать ли в этот день — поверх правил выше, а не внутри них: ими же считается
 * срез (Р-50), и он от звонка не зависит. Без звонка — каждый день, пока повод
 * в силе: браузер будит когда захочет и нужное число может пропустить (Р-77).
 */
export function callsOn(day: string, ringing: boolean, ringDays: readonly number[]): boolean {
  return !ringing || ringDays.includes(dayNumber(day))
}

/**
 * Числа словами — «3-го, 10-го и 20-го» — для «Настроек» и справки. Дефис
 * неразрывный: на узком экране строка иначе рвётся на «10-» и «го».
 */
export function ringDaysText(ringDays: readonly number[]): string {
  const names = ringDays.map((each) => `${each}‑го`)
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} и ${names.at(-1)}` : names.join('')
}

/** «Пора внести месяц» — текст к правилу `missingMonth`. */
export function monthNotice(data: Pick<RemindData, 'entries' | 'notes'>, day: string): Notice {
  const past = missingMonth(data, day)
  if (past === null) return null

  return {
    title: 'Пора внести месяц',
    body: `За ${formatMonth(past)} не внесено ни одной записи. Загрузите выписку — и станет видно, сколько вы отложили.`,
  }
}

/**
 * «Регулярные ждут». Считает только то, чего ещё нет: внесённое молчит.
 */
export function recurringNotice(data: RemindData, day: string): Notice {
  const left = waitingRecurring(data, day)
  if (left.length === 0) return null
  const month = monthOf(day)

  const names = left.map((each) => each.recurring.name).join(', ')
  return {
    title: left.length === 1 ? 'Регулярная не внесена' : 'Регулярные не внесены',
    body: `За ${formatMonth(month)} ещё нет: ${names}. Внести можно одним тапом на «Операциях».`,
  }
}
