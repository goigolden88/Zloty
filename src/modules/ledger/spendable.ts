/**
 * «Можно тратить до конца месяца» (Р-84): сколько ещё можно потратить, чтобы
 * хватило на ждущие платежи и цель, — и сколько это в день.
 *
 * Доход месяца плюс доходные регулярные, которых ждут, минус весь расход,
 * минус расходные регулярные, которых ждут, минус цель. Всё — записанное или
 * обещанное шаблоном: ни темпа трат, ни прошлых месяцев (Р-22, п. 3).
 *
 * — **Доход не считается дважды:** есть в месяце доход той же категории без
 *   отметки регулярной — ждущий не прибавлен, а назван. Число лучше меньше,
 *   чем с лишними деньгами;
 * — **дни — с последнего записанного** (Р-24): дни, которых в базе нет, —
 *   не дни без трат;
 * — **не вошедшее названо:** без курса, без категории (Р-04, Р-07).
 */

import { addDays, formatDate } from '../../shared/core/dates.ts'
import type { Money, Recurring } from '../../app/model.ts'
import { convertTo, coveredSpans, flowOf, type Missing, type MonthData, type MonthReport } from './month.ts'
import { waitingIn, type RecurringData } from './recurring.ts'

/**
 * Почему числа нет.
 *
 * — `covered` — расход месяца записан итогом за период, как у «Отложено»;
 * — `not-recorded` — выписки до этого месяца не дошли;
 * — `no-income` — дохода не записано, и ждать его не из чего;
 * — `no-rate` — доход есть или ждётся, но весь в валюте без курса.
 */
export type SpendProblem = 'covered' | 'not-recorded' | 'no-income' | 'no-rate'

/** Ждущие регулярные одной стороны: сумма в базовой валюте и сами шаблоны. */
export type Expected = { amount: number; list: Recurring[] }

/** Регулярные, которые в число не вошли, — каждая со своей причиной. */
export type SpendLeftOut = {
  /** Доход той же категории уже есть, но без отметки: возможно, это он. */
  unsure: Recurring[]
  /** Категория удалена — расход это или доход, неизвестно. */
  noCategory: Recurring[]
  /** Нет курса на сегодня. */
  noRate: Recurring[]
  /** Те же, что `noRate`, — для «Подтянуть курсы». */
  missing: Missing[]
}

export type SpendNumber = {
  /** Сколько можно потратить. Меньше нуля — уже больше, чем позволяет цель или доход. */
  amount: number
  /** То же без вычета цели. */
  withoutGoal: number
  /** Доход расчёта: записанный и ждущий. От него и доля цели. */
  income: number
  /** Цель в базовой валюте. Ноль — цели нет. */
  goal: number
  waitingIncome: Expected
  waitingExpense: Expected
  /** Первый день после записанных — и последний день месяца. */
  from: string
  days: number
  /** Вниз до минимальной единицы. Число меньше нуля — null. */
  perDay: number | null
}

export type Spendable = { left: SpendLeftOut } & ({ problem: SpendProblem } | ({ problem: null } & SpendNumber))

/**
 * Null — блока нет: месяц не текущий. `report` — тот же, что у «Месяца»:
 * доход и расход обязаны быть теми же числами. `through` — день, по который
 * доведены выписки; null — срока не задаёт ни одна.
 */
export function spendable({
  data,
  waiting,
  report,
  goal,
  today,
  through,
}: {
  data: MonthData
  waiting: RecurringData
  report: MonthReport
  goal: number | null
  today: string
  through: string | null
}): Spendable | null {
  const { month, running } = report
  if (!running?.going) return null

  const left: SpendLeftOut = { unsure: [], noCategory: [], noRate: [], missing: [] }
  if (report.savedProblem === 'covered') return { problem: 'covered', left }

  // Первого числа записывать ещё нечего: хватает прошлого месяца целиком.
  const fresh = running.elapsed === 1 && through === addDays(`${month}-01`, -1)
  if (running.passed === 0 && !fresh) return { problem: 'not-recorded', left }

  const waitingIncome: Expected = { amount: 0, list: [] }
  const waitingExpense: Expected = { amount: 0, list: [] }
  let incomeWithoutRate = report.income.missing.length > 0

  for (const { recurring } of waitingIn(waiting, month)) {
    const side = waiting.categories.find((each) => each.id === recurring.categoryId && !each.deleted)?.side
    if (side === undefined) {
      left.noCategory.push(recurring)
      continue
    }
    if (side === 'income' && maybeCame(recurring, data, waiting.recurring, month)) {
      left.unsure.push(recurring)
      continue
    }
    const sum = convertTo(recurring.expected, today, data)
    if ('missing' in sum) {
      left.noRate.push(recurring)
      left.missing.push(sum.missing)
      if (side === 'income') incomeWithoutRate = true
      continue
    }
    const to = side === 'income' ? waitingIncome : waitingExpense
    to.amount += sum.amount
    to.list.push(recurring)
  }

  if (report.income.entries === 0 && waitingIncome.list.length === 0) {
    return { problem: incomeWithoutRate ? 'no-rate' : 'no-income', left }
  }

  const income = report.income.amount + waitingIncome.amount
  const withoutGoal = income - report.expense.amount - waitingExpense.amount
  const share = goal !== null && goal > 0 && goal < 1 ? Math.round(income * goal) : 0
  const amount = withoutGoal - share

  // Записано по сегодня — сегодня ещё тратится, иначе — с первого незаписанного.
  const first = Math.min(running.passed + 1, running.elapsed)
  const days = running.total - first + 1

  return {
    problem: null,
    left,
    amount,
    withoutGoal,
    income,
    goal: share,
    waitingIncome,
    waitingExpense,
    from: `${month}-${String(first).padStart(2, '0')}`,
    days,
    perDay: amount < 0 ? null : Math.floor(amount / days),
  }
}

/**
 * Есть ли в месяце доход той же категории без отметки регулярной. Отметка
 * удалённого шаблона — не отметка: доход мог прийти по прежнему такому же.
 * Доля ноль — возврат или долг, а не доход (Р-72).
 */
function maybeCame(recurring: Recurring, data: MonthData, list: readonly Recurring[], month: string): boolean {
  return data.entries.some(
    (each) =>
      !each.deleted &&
      each.kind === 'income' &&
      each.categoryId === recurring.categoryId &&
      each.date?.startsWith(`${month}-`) === true &&
      flowOf(each, data).amount !== 0 &&
      !list.some((one) => one.id === each.recurringId && !one.deleted),
  )
}

/**
 * Дни месяца, записанные итогом за период, а не операциями: их траты в число
 * не вошли, и оно больше, чем есть (Р-90). Число от этого не меняется. Таких
 * дней нет — null.
 */
export function coveredWords({ periodTotals, month }: Pick<MonthReport, 'periodTotals' | 'month'>): string | null {
  const spans = coveredSpans(periodTotals, month).map(({ from, to }) =>
    from === to ? dayMonth(from) : `${dayMonth(from)}–${dayMonth(to)}`,
  )
  return spans.length === 0 ? null : `траты за ${spans.join(', ')} записаны итогом и сюда не вошли`
}

/** «19.12»: год у текущего месяца лишний. */
export function dayMonth(day: string): string {
  return formatDate(day).slice(0, 5)
}

/**
 * Число меньше нуля — словами: сколько лишнего против цели и что было бы без
 * неё; не хватает и без цели — о ней уже не говорится. Не меньше нуля — null.
 */
export function overspentWords(
  { amount, withoutGoal }: Pick<SpendNumber, 'amount' | 'withoutGoal'>,
  show: (amount: number) => string,
): string | null {
  if (amount >= 0) return null
  if (withoutGoal < 0) return `трат и ждущих платежей на ${show(-withoutGoal)} больше дохода`
  return `уже на ${show(-amount)} больше, чем позволяет цель; без цели осталось бы ${show(withoutGoal)}`
}

/**
 * Регулярные слагаемого по именам: «регулярные „Интернет“ — 700 ₽, „Связь“ —
 * 650 ₽». Одна в валюте итогов — без суммы: она и есть сумма строки.
 */
export function expectedWords(list: readonly Recurring[], base: string, show: (money: Money) => string): string {
  const foreign = list.some((each) => each.expected.currency !== base)
  const names = list.map((each) =>
    list.length > 1 || foreign ? `«${each.name}» — ${show(each.expected)}` : `«${each.name}»`,
  )
  return `${list.length === 1 ? 'регулярная' : 'регулярные'} ${names.join(', ')}${foreign ? '; валюта — по курсу на сегодня' : ''}`
}
