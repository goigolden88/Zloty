/**
 * «Что принесла выписка» (Р-87): что загрузка сказала о деньгах — пять строк
 * сразу после записи.
 *
 * Здесь, а не в учёте: блоку нужны разом учёт, долги и чеки. Своего расчёта
 * у него нет — отложенное, доли и «Вышло за обычное» считает «Месяц» теми же
 * функциями и с теми же аргументами: второй расчёт разошёлся бы с ним.
 *
 * — **Месяц блока** — последний закончившийся среди дат пришедших операций:
 *   о нём уже есть что сказать. Такого нет — текущий.
 * — **Сказать нечего — строки нет.** Нулевых и пустых не бывает.
 * — Ничего не хранится: блок живёт, пока открыт экран.
 */

import type { Currency, Entry, Money, StoreRecord } from '../app/model.ts'
import { monthRecorded, pausedIn } from '../modules/ledger/entries.ts'
import {
  convertTo,
  flowOf,
  monthReport,
  overUsual,
  provisional,
  type MonthData,
  type MonthReport,
  type OverUsual,
  type Running,
} from '../modules/ledger/month.ts'
import { offMonths } from '../modules/ledger/month-off.ts'
import { payeeKey, payeeName } from '../modules/ledger/payee.ts'
import { baseCurrencyOf, readProfile } from '../modules/ledger/profile.ts'
import type { StoreData } from '../shared/core/db.ts'
import { monthOf, monthPeriod } from '../shared/core/dates.ts'
import { noIncomeWords } from './ask-sections.ts'
import { monthData } from './month-data.ts'
import { madeByReceipt } from './receipt-links.ts'

export type BroughtInput = {
  /** Операции базы до загрузки: по ним видно, какой получатель новый. */
  before: readonly Entry[]
  /** Операции, которые записала загрузка, — из её плана. */
  written: readonly Entry[]
  /** База после загрузки. */
  after: StoreData<StoreRecord>
  today: string
}

export type BroughtSaved = {
  report: MonthReport
  /** Почему число ещё изменится — словами «Месяца» (Р-62). */
  pending: string[]
  /** Почему отложенное не посчитано. Null — посчитано. */
  problem: string | null
}

export type BroughtLargest = {
  /** Самая крупная; ни у одной нет курса — null. */
  spend: { entry: Entry; /** Своя доля. */ money: Money; payee: string | null } | null
  /** Сколько трат не сравнивалось: нет курса. */
  noRate: number
}

export type BroughtPlace = {
  name: string
  /** Сколько раз. */
  count: number
  /** Своими долями, в валюте итогов; ни у одной траты нет курса — null. */
  amount: number | null
  /** Сколько трат в сумму не вошло: нет курса. */
  noRate: number
  /** Сколько ещё новых мест. */
  others: number
}

export type Brought = {
  month: string
  base: string
  currencies: readonly Currency[]
  saved: BroughtSaved
  largest: BroughtLargest | null
  place: BroughtPlace | null
  /** `off` — неучтённые месяцы, которых в «обычно» нет (Р-109). */
  grown: { row: OverUsual; running: Running | null; off: string[] } | null
  /** Сколько чеков эта загрузка связала с пришедшей операцией. */
  receipts: number
}

/**
 * Что пришло этой загрузкой: операции и итоги периодов. По базе, а не по плану:
 * говорится о том, что записано. Операция «по чеку» записана этой же загрузкой,
 * но пришла не из выписки.
 */
function arrivedOf({ written, after }: Pick<BroughtInput, 'written' | 'after'>): Entry[] {
  const ids = new Set(written.map((each) => each.id))
  return after.entries.filter((each) => ids.has(each.id) && !each.deleted && !madeByReceipt(each))
}

/**
 * Месяцы, отмеченные «не учитываю» (Р-107), о которых эта загрузка всё-таки
 * что-то принесла: операцию с датой в месяце или итог, накрывший его целиком.
 * О каждом экран спросит, вернуть ли; сама загрузка отметку не снимает (Р-108).
 */
export function offMonthsBrought(input: Pick<BroughtInput, 'written' | 'after'>): string[] {
  const arrived = arrivedOf(input)
  return offMonths(input.after.notes).filter((month) => {
    const { from, to } = monthPeriod(month)
    return arrived.some(({ date, period }) =>
      date !== undefined ? from <= date && date <= to : period !== undefined && period.from <= from && to <= period.to,
    )
  })
}

/** Блок целиком. Загрузка не принесла ни одной операции с датой — null. */
export function broughtBy({ before, written, after, today }: BroughtInput): Brought | null {
  const arrived = arrivedOf({ written, after }).filter((each) => each.date !== undefined)
  if (arrived.length === 0) return null

  const currency = baseCurrencyOf(readProfile(after.profile), after.currencies)
  if (!('code' in currency)) return null

  const data = monthData({
    entries: after.entries,
    currencies: after.currencies,
    rates: after.rates,
    base: currency.code,
    debts: after,
    receipts: after.receipts,
    specials: after.specials,
    notes: after.notes,
  })
  const month = monthOfBlock(arrived, today)
  const { recorded, paused } = monthRecorded(after.accounts)
  const through = recorded?.day ?? null
  const report = monthReport(data, month, today, through)
  const over = overUsual(data, month, { today, through })
  // Сам неучтённый месяц с обычным не сравнивается, как и на «Месяце» (Р-107).
  const row = data.off?.has(month) ? undefined : over.over.find((each) => each.delta > 0)

  const spends = spendsOf(arrived, data)
  const arrivedIds = new Set(arrived.map((each) => each.id))

  return {
    month,
    base: data.base,
    currencies: data.currencies,
    saved: {
      report,
      pending: provisional(report.running, recorded, pausedIn(paused, month)),
      problem: savedProblem(report),
    },
    largest: largestOf(spends),
    place: placeOf(spends, before),
    grown: row ? { row, running: over.running, off: over.off } : null,
    receipts: after.receipts.filter((each) => !each.deleted && each.entryId !== undefined && arrivedIds.has(each.entryId))
      .length,
  }
}

function monthOfBlock(arrived: readonly Entry[], today: string): string {
  const now = monthOf(today)
  return arrived
    .map((each) => monthOf(each.date ?? today))
    .filter((each) => each < now)
    .reduce((last, each) => (last === now || each > last ? each : last), now)
}

function savedProblem(report: MonthReport): string | null {
  if (report.savedProblem === 'covered') return 'расход за этот месяц записан итогом за период, помесячно он неизвестен'
  if (report.savedProblem === 'no-income') return noIncomeWords(report.income)
  return null
}

/** Пришедшая трата со своей долей; `amount` — доля в валюте итогов, без курса — null. */
type Spend = { entry: Entry; money: Money; amount: number | null }

/** Возврат, долг и перевод комнаты — доля ноль — тратами здесь не считаются (Р-72). */
function spendsOf(arrived: readonly Entry[], data: MonthData): Spend[] {
  return arrived.flatMap((entry) => {
    if (entry.kind !== 'expense') return []
    const money = flowOf(entry, data)
    if (money.amount <= 0) return []
    const result = convertTo(money, entry.date ?? '', data)
    return [{ entry, money, amount: 'amount' in result ? result.amount : null }]
  })
}

function largestOf(spends: readonly Spend[]): BroughtLargest | null {
  if (spends.length === 0) return null
  let best: (Spend & { amount: number }) | null = null
  let noRate = 0
  for (const { entry, money, amount } of spends) {
    if (amount === null) noRate += 1
    else if (best === null || amount > best.amount) best = { entry, money, amount }
  }
  return {
    spend: best && { entry: best.entry, money: best.money, payee: payeeName(best.entry.bankText) },
    noRate,
  }
}

function placeOf(spends: readonly Spend[], before: readonly Entry[]): BroughtPlace | null {
  const known = new Set<string>()
  for (const each of before) {
    const key = each.deleted ? null : payeeKey(each.bankText)
    if (key !== null) known.add(key)
  }
  // Первая выписка вся новая, и это не новость.
  if (known.size === 0) return null

  const found = new Map<string, Omit<BroughtPlace, 'others'>>()
  for (const { entry, amount } of spends) {
    const key = payeeKey(entry.bankText)
    if (key === null || known.has(key)) continue
    const place = found.get(key) ?? { name: payeeName(entry.bankText) ?? key, count: 0, amount: null, noRate: 0 }
    place.count += 1
    if (amount === null) place.noRate += 1
    else place.amount = (place.amount ?? 0) + amount
    found.set(key, place)
  }

  // Без курса — последними: насколько они крупные, неизвестно.
  const [first, ...rest] = [...found.values()].sort((a, b) => (b.amount ?? -1) - (a.amount ?? -1) || b.count - a.count)
  return first ? { ...first, others: rest.length } : null
}
