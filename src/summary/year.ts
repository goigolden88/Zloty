/**
 * «Год в деньгах» (Р-86): год складывается из чисел «Месяца», а не считается заново.
 *
 * Здесь, а не в учёте: году нужны разом учёт, долги и капитал, и сводит их
 * только сводка. Месяц — `monthReport` с теми же аргументами, что у экрана,
 * капитал — `capitalChange`, доли — `sharesOf`.
 *
 * — **Отложено — по месяцам, где его считает «Месяц».** Остальные названы
 *   с причиной: год без марта — не год, где в марте ничего не отложено.
 * — **Итоги за период — отдельно** (Р-20): по месяцам они не дробятся,
 *   а операции тех же дней могут быть частью итога, поэтому к «Потрачено»
 *   они не прибавляются.
 * — **Ничего не дорисовывается:** неполный год на двенадцать месяцев
 *   не растягивается, пробел назван словами.
 * — **Месяцы «не учитываю» — вне года** (Р-109): в них записано не всё. Они
 *   названы, и записанное в них стоит рядом. Капитал, итоги прежней таблицы
 *   и доли людей от отметки не зависят.
 *
 * Имена людей — только на экране: в срез итогов и в тексты для ИИ год не идёт.
 */

import type { Account, Balance, CurrencyCode, Entry, Money, Receipt, RoomSpend } from '../app/model.ts'
import { capitalDates, changeOf } from '../modules/capital/capital.ts'
import { sharesOf } from '../modules/debts/split.ts'
import { selfOf, type DebtsData } from '../modules/debts/summary.ts'
import { monthRecorded, pausedIn } from '../modules/ledger/entries.ts'
import {
  convertTo,
  flowOf,
  flowsOf,
  inFlow,
  isEmptySum,
  monthReport,
  operationsOf,
  provisional,
  savingsRate,
  sumOf,
  type Flow,
  type MonthData,
  type MonthReport,
  type SavingsRate,
  type Sum,
} from '../modules/ledger/month.ts'
import { addMonths, inPeriod, monthName, monthOf, monthsOf, yearPeriod } from '../shared/core/dates.ts'
import { noIncomeWords, recordedMonth } from './ask-sections.ts'
import { capitalChange, type CapitalChange } from './capital-change.ts'
import { transferHints } from './friend-shares.ts'
import { entryLinks } from './shares.ts'

/** Сколько категорий названо поимённо; прочие — строкой «остальное». */
export const YEAR_CATEGORIES = 5

/** Сколько людей названо поимённо; прочие — «и ещё N». */
export const YEAR_PEOPLE = 5

/** Всё, из чего складывается год. `data` — та же, что у «Месяца» (`monthData`). */
export type YearData = {
  data: MonthData
  accounts: readonly Account[]
  balances: readonly Balance[]
  debts: DebtsData
  receipts: readonly Receipt[]
}

/** Что не вошло без курса: валюта, сколько таких и на сколько — в самой валюте. */
export type NoRate = { currency: CurrencyCode; count: number; amount: number }

/** Подряд идущие месяцы, о которых сказано одно и то же. */
export type MonthRun = { from: string; to: string; text: string }

export type YearSaved = {
  /** Null — ни одного месяца, где «Отложено» посчитано. */
  amount: number | null
  rate: SavingsRate
  /** По скольким месяцам. */
  months: number
  income: Sum
  expense: Sum
  /** Прошедшие месяцы без «Отложено» — с причиной. */
  skipped: MonthRun[]
  /** Часть дней месяца накрыта итогом за период, но месяц остаётся за операциями (Р-20). */
  partly: { month: string; days: number; of: number }[]
}

/** Итоги за период одного вида, лежащие в году целиком. */
export type YearTotals = { sum: Sum; count: number; from: string; to: string; noRate: NoRate[] }

/** Итог, который заходит за границу года: сколько из него в этом году, неизвестно. */
export type CrossingTotal = { id: string; kind: Entry['kind']; money: Money; from: string; to: string }

export type YearCategories = {
  /** Самые большие, от большей к меньшей. */
  top: { categoryId: string; sum: Sum }[]
  /** Расход без категории; такого нет — null. */
  none: Sum | null
  rest: { count: number; sum: Sum } | null
}

export type YearCapital =
  | { kind: 'change'; change: CapitalChange; share: number | null }
  /** Сравнить не с чем. `date` — единственный снимок, `null` — снимков к этому году нет. */
  | { kind: 'none'; date: string | null }

/** Доли по людям: `total` — ровно сумма строк `people`. */
export type YearSide = { total: number; people: { personId: string; amount: number }[]; noRate: NoRate[] }

export type YearPeople =
  /** Пометки «это я» нет — кто за кого платил, неизвестно. */
  | { kind: 'no-self' }
  | {
      kind: 'sides'
      /** Чужие доли в тратах, где платил я. */
      paid: YearSide
      /** Сколько из этих трат не связано ни с одной операцией. */
      unlinked: number
      /** Своя доля в тратах, где платил другой, — та же, что внутри «Потрачено». */
      covered: YearSide
    }

/** Месяцы года, которые не учитываются (Р-109), и сколько в них записано. */
export type YearOff = { months: string[]; income: Sum; expense: Sum; noRate: NoRate[] }

export type YearReport = {
  year: number
  /** Год нынешний: ещё идёт. */
  going: boolean
  /** Учитываемые месяцы года — отчётами «Месяца»; будущие — только если в них что-то записано. */
  months: MonthReport[]
  /** Отмеченных месяцев нет — null. */
  off: YearOff | null
  saved: YearSaved
  /** Почему месяцы записаны не до конца — словами «Месяца». */
  pending: MonthRun[]
  spent: Sum
  special: Sum
  /** Доходы, расходы и доли в чужих тратах, которым не хватило курса. */
  noRate: { income: NoRate[]; expense: NoRate[]; friends: NoRate[] }
  /** Операции, похожие на перевод другу и ни с чем не связанные (Р-75). */
  hints: number
  totals: { expense: YearTotals | null; income: YearTotals | null; crossing: CrossingTotal[] }
  /** Самый дорогой месяц; сравнивать не из чего — null. */
  dearest: { report: MonthReport; soFar: boolean } | null
  categories: YearCategories
  capital: YearCapital
  /** Трат комнат за год нет — null. */
  people: YearPeople | null
}

const live = <T extends { deleted?: boolean }>(list: readonly T[]): T[] => list.filter((each) => !each.deleted)

const inYear = (day: string, year: number) => inPeriod(day, yearPeriod(year))

// ─── Какой год показать ────────────────────────────────────────────────────

/** Живые траты живых комнат, с валютой комнаты. Закрытая считается: расход остался расходом. */
function liveSpends(debts: DebtsData): { spend: RoomSpend; currency: CurrencyCode }[] {
  const rooms = new Map(live(debts.rooms).map((each) => [each.id, each.currency]))
  const events = new Map(live(debts.roomEvents).map((each) => [each.id, rooms.get(each.roomId)]))
  return live(debts.roomSpends).flatMap((spend) => {
    const currency = events.get(spend.eventId)
    return currency === undefined ? [] : [{ spend, currency }]
  })
}

/**
 * Годы, которые открывают стрелки, и тот, что открыт сам.
 *
 * В январе сам открывается прошлый год — если в нём есть записи или снимки:
 * о нём и спрашивают, а новый ещё пуст. Год без записей и снимков стрелки
 * пропускают; открытый сам есть в списке всегда — к нему надо вернуться.
 */
export function yearChoices({ data, accounts, balances, debts }: YearData, today: string): { years: number[]; open: number } {
  const now = Number(today.slice(0, 4))
  const found = new Set<number>()
  const add = (from: string, to: string = from) => {
    for (let year = Number(from.slice(0, 4)); year <= Math.min(now, Number(to.slice(0, 4))); year++) found.add(year)
  }
  for (const entry of live(data.entries)) {
    if (entry.date) add(entry.date)
    if (entry.period) add(entry.period.from, entry.period.to)
  }
  for (const date of capitalDates({ accounts, balances })) add(date)
  for (const { spend } of liveSpends(debts)) add(spend.date)

  const open = today.slice(5, 7) === '01' && found.has(now - 1) ? now - 1 : now
  return { years: [...found.add(open)].sort((a, b) => a - b), open }
}

// ─── Сложение ──────────────────────────────────────────────────────────────

/** Готовые суммы месяцев — одной суммой с общим основанием. */
function together(list: readonly Sum[]): Sum {
  const sum: Sum = {
    amount: list.reduce((all, each) => all + each.amount, 0),
    entries: list.reduce((all, each) => all + each.entries, 0),
    missing: list.flatMap((each) => each.missing),
  }
  const friends = list.flatMap((each) => each.friends ?? [])
  if (friends.length > 0) {
    sum.friends = {
      amount: friends.reduce((all, each) => all + each.amount, 0),
      count: friends.reduce((all, each) => all + each.count, 0),
    }
  }
  return sum
}

/** Подряд идущие месяцы с одним и тем же текстом — одной строкой. Пустой текст пропускается. */
function runsOf(list: readonly { month: string; text: string }[]): MonthRun[] {
  const out: MonthRun[] = []
  for (const { month, text } of list) {
    if (text === '') continue
    const last = out.at(-1)
    if (last && last.text === text && addMonths(last.to, 1) === month) last.to = month
    else out.push({ from: month, to: month, text })
  }
  return out
}

export const nameOfMonth =(month: string) => monthName(Number(month.slice(5, 7)))

/** «январь — февраль», а один месяц — «март»: год стоит рядом с заголовком. */
export function runMonths({ from, to }: Pick<MonthRun, 'from' | 'to'>): string {
  return from === to ? nameOfMonth(from) : `${nameOfMonth(from)} — ${nameOfMonth(to)}`
}

/** Чему не хватило курса, по валютам. */
function lacks(parts: readonly { money: Money; date: string }[], data: MonthData): NoRate[] {
  const found = new Map<CurrencyCode, NoRate>()
  for (const { money, date } of parts) {
    if (!('missing' in convertTo(money, date, data))) continue
    const was = found.get(money.currency) ?? { currency: money.currency, count: 0, amount: 0 }
    found.set(money.currency, { ...was, count: was.count + 1, amount: was.amount + money.amount })
  }
  return [...found.values()]
}

const partOf = (flow: Flow, data: MonthData) => ({ money: flowOf(flow, data), date: flow.date ?? flow.period?.to ?? '' })

// ─── Год ───────────────────────────────────────────────────────────────────

/** Почему «Отложено» месяца не посчитано — словами. */
function skipReason(report: MonthReport, data: MonthData): string {
  if (report.savedProblem === 'covered') return 'расход записан итогом за период'
  if (!recordedMonth(data.entries, report.month)) return 'записей нет'
  return noIncomeWords(report.income)
}

export function yearReport(input: YearData, year: number, today: string): YearReport {
  const { data, accounts, debts, receipts } = input
  const now = monthOf(today)
  const { recorded, paused } = monthRecorded(accounts)
  const all = monthsOf(year)
    .map((month) => monthReport(data, month, today, recorded?.day ?? null))
    .filter((each) => each.month <= now || each.savedProblem === 'covered' || flowsOf(data, each.month).length > 0)
  const isOff = (month: string) => data.off?.has(month) ?? false
  const months = all.filter((each) => !isOff(each.month))
  const flows = months.flatMap((each) => flowsOf(data, each.month))
  const expenses = flows.filter((each) => each.kind === 'expense')

  /** Чем число месяца ещё не окончательно; у месяца без записей говорить не о чем. */
  const pendingOf = (report: MonthReport): string =>
    flowsOf(data, report.month).length === 0
      ? ''
      : provisional(report.running, recorded, report.month <= now ? pausedIn(paused, report.month) : []).join('; ')

  const lacksOf = (list: readonly Flow[]) => lacks(list.map((each) => partOf(each, data)), data)

  return {
    year,
    going: year === Number(today.slice(0, 4)),
    months,
    off: offOf(all.filter((each) => isOff(each.month)), data),
    saved: savedOf(months, data),
    pending: runsOf(months.map((each) => ({ month: each.month, text: pendingOf(each) }))),
    spent: together(months.map((each) => each.expense)),
    special: together(months.map((each) => each.specialExpense)),
    noRate: {
      income: lacksOf(flows.filter((each) => each.kind === 'income')),
      expense: lacksOf(expenses.filter((each) => !each.paidByOther)),
      friends: lacksOf(expenses.filter((each) => each.paidByOther)),
    },
    hints: new Set(
      transferHints(data.entries, debts, receipts)
        .flatMap((each) => each.entries)
        // Подсказка — о расходе года, а в неучтённых месяцах его нет.
        .filter((each) => inYear(each.date ?? '', year) && !isOff(monthOf(each.date ?? '')))
        .map((each) => each.id),
    ).size,
    totals: totalsOf(data, year),
    dearest: dearestOf(months, data, pendingOf),
    categories: categoriesOf(expenses, data),
    capital: capitalOf(input, year),
    people: peopleOf(input, year),
  }
}

function offOf(months: readonly MonthReport[], data: MonthData): YearOff | null {
  if (months.length === 0) return null
  const flows = months.flatMap((each) => flowsOf(data, each.month)).filter((each) => each.kind !== 'transfer')
  return {
    months: months.map((each) => each.month),
    income: together(months.map((each) => each.income)),
    expense: together(months.map((each) => each.expense)),
    noRate: lacks(flows.map((each) => partOf(each, data)), data),
  }
}

function savedOf(months: readonly MonthReport[], data: MonthData): YearSaved {
  const counted = months.filter((each) => each.saved !== null)
  const income = together(counted.map((each) => each.income))
  const expense = together(counted.map((each) => each.expense))
  const amount = counted.length === 0 ? null : counted.reduce((all, each) => all + (each.saved ?? 0), 0)
  return {
    amount,
    rate: savingsRate({ income, expense, saved: amount }),
    months: counted.length,
    income,
    expense,
    skipped: runsOf(months.map((each) => ({ month: each.month, text: each.saved === null ? skipReason(each, data) : '' }))),
    partly: months
      .filter((each) => each.savedProblem !== 'covered' && each.coveredDays > 0)
      .map((each) => ({ month: each.month, days: each.coveredDays, of: each.monthDays })),
  }
}

/**
 * Месяц с наибольшим «Расходом». Месяц, записанный итогом, и месяц с одной
 * долей в чужой трате — не месяцы расхода. Своя операция без курса — тоже
 * операция, поэтому смотрятся сами операции, а не число посчитанных.
 */
function dearestOf(
  months: readonly MonthReport[],
  data: MonthData,
  pendingOf: (report: MonthReport) => string,
): YearReport['dearest'] {
  const own = months.filter(
    (each) =>
      each.savedProblem !== 'covered' && operationsOf(data, each.month).some((entry) => entry.kind === 'expense'),
  )
  if (own.length < 2) return null
  const report = own.reduce((best, each) => (each.expense.amount > best.expense.amount ? each : best))
  // Курса не хватило всем: «самый дорогой — 0 ₽» был бы неправдой.
  return report.expense.amount > 0 ? { report, soFar: pendingOf(report) !== '' } : null
}

/** Итоги за период, задевающие год: внутри него — суммой, через границу — по одному. */
function totalsOf(data: MonthData, year: number): YearReport['totals'] {
  const { from: first, to: last } = yearPeriod(year)
  const touching = data.entries.filter(
    (each) =>
      !each.deleted &&
      each.kind !== 'transfer' &&
      each.period !== undefined &&
      each.period.from <= last &&
      each.period.to >= first &&
      inFlow(each, data),
  )
  const whole = (each: Entry) => inYear(each.period?.from ?? '', year) && inYear(each.period?.to ?? '', year)

  const inside = (kind: Entry['kind']): YearTotals | null => {
    const list = touching.filter((each) => each.kind === kind && whole(each))
    const periods = list.flatMap((each) => each.period ?? [])
    const from = periods.map((each) => each.from).sort()[0]
    const to = periods.map((each) => each.to).sort().at(-1)
    if (from === undefined || to === undefined) return null
    return {
      sum: sumOf(list, data),
      count: list.length,
      from,
      to,
      noRate: lacks(list.map((each) => partOf(each, data)), data),
    }
  }

  return {
    expense: inside('expense'),
    income: inside('income'),
    crossing: touching
      .filter((each) => !whole(each))
      .map((each) => ({
        id: each.id,
        kind: each.kind,
        money: flowOf(each, data),
        from: each.period?.from ?? '',
        to: each.period?.to ?? '',
      }))
      .sort((a, b) => a.from.localeCompare(b.from) || a.id.localeCompare(b.id)),
  }
}

/** Весь расход года по категориям, вместе с особым: строки складываются в «Потрачено». */
function categoriesOf(expenses: readonly Flow[], data: MonthData): YearCategories {
  const byId = new Map<string | undefined, Flow[]>()
  for (const flow of expenses) {
    const was = byId.get(flow.categoryId)
    if (was) was.push(flow)
    else byId.set(flow.categoryId, [flow])
  }

  const named: YearCategories['top'] = []
  let none: Sum | null = null
  for (const [categoryId, flows] of byId) {
    const sum = sumOf(flows, data)
    // Всё без курса — суммы у строки нет, а валюта названа отдельно.
    if (isEmptySum(sum)) continue
    if (categoryId === undefined) none = sum
    else named.push({ categoryId, sum })
  }
  named.sort((a, b) => b.sum.amount - a.sum.amount || a.categoryId.localeCompare(b.categoryId))

  const rest = named.slice(YEAR_CATEGORIES)
  return {
    top: named.slice(0, YEAR_CATEGORIES),
    none,
    rest: rest.length > 0 ? { count: rest.length, sum: together(rest.map((each) => each.sum)) } : null,
  }
}

/**
 * Капитал от начала года к концу. Начало — последний день снимков не позже
 * 1 января, нет такого — первый в году; конец — последний не позже 1 января
 * следующего: снимок вечером 31-го и утром 1-го — одни и те же деньги.
 */
function capitalOf({ data, accounts, balances, debts }: YearData, year: number): YearCapital {
  const dates = capitalDates({ accounts, balances })
  const from = dates.filter((date) => date <= yearPeriod(year).from).at(-1) ?? dates.find((date) => inYear(date, year))
  const to = dates.filter((date) => date <= yearPeriod(year + 1).from).at(-1)
  if (from === undefined || to === undefined || from === to) return { kind: 'none', date: to ?? null }

  const { currencies, rates, base } = data
  const change = capitalChange({ accounts, balances, currencies, rates, base, debts }, data.entries, from, to)
  return { kind: 'change', change, share: changeOf(change.to.net, change.from.net) }
}

// ─── Кто за кого платил ────────────────────────────────────────────────────

/** Доли — по людям, от большей к меньшей; без курса — названы отдельно. */
function sideOf(parts: readonly { personId: string; money: Money; date: string }[], data: MonthData): YearSide {
  const sums = new Map<string, number>()
  for (const { personId, money, date } of parts) {
    const result = convertTo(money, date, data)
    if ('amount' in result) sums.set(personId, (sums.get(personId) ?? 0) + result.amount)
  }
  const people = [...sums]
    .map(([personId, amount]) => ({ personId, amount }))
    .sort((a, b) => b.amount - a.amount || a.personId.localeCompare(b.personId))
  return { total: people.reduce((all, each) => all + each.amount, 0), people, noRate: lacks(parts, data) }
}

/**
 * Кто за кого платил — по тратам комнат года, а не по операциям: в операциях
 * нет имён, а у части трат операция ещё не пришла. Это не долг: переводы,
 * возвраты и разовые долги сюда не идут.
 */
function peopleOf({ data, debts, receipts }: YearData, year: number): YearPeople | null {
  const spends = liveSpends(debts).filter(({ spend }) => inYear(spend.date, year))
  if (spends.length === 0) return null
  const me = selfOf(debts.people)
  if (!me) return { kind: 'no-self' }

  const linkOf = entryLinks(debts, receipts)
  const linked = new Set(
    live(data.entries)
      .filter((each) => each.kind === 'expense')
      .flatMap((each) => linkOf(each).refs),
  )

  const others = spends
    .filter(({ spend }) => spend.payerId === me.id)
    .map(({ spend, currency }) => ({
      id: spend.id,
      parts: [...sharesOf(spend)]
        .filter(([personId, amount]) => personId !== me.id && amount > 0)
        .map(([personId, amount]) => ({ personId, money: { amount, currency }, date: spend.date })),
    }))
    .filter((each) => each.parts.length > 0)

  // Своя доля — готовая, та же, что в расходе; трата говорит только, кто платил.
  const payerOf = new Map(spends.map(({ spend }) => [spend.id, spend.payerId]))
  const own = (data.friendShares ?? []).flatMap(({ id, money, date }) => {
    const personId = payerOf.get(id)
    return personId === undefined ? [] : [{ personId, money, date }]
  })
  if (others.length === 0 && own.length === 0) return null

  return {
    kind: 'sides',
    paid: sideOf(others.flatMap((each) => each.parts), data),
    unlinked: others.filter((each) => !linked.has(each.id)).length,
    covered: sideOf(own, data),
  }
}
