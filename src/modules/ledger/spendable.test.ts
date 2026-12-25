import { describe, expect, it } from 'vitest'
import type { Category, Currency, Entry, Money, Rate, Recurring } from '../../app/model.ts'
import { monthReport, ratesToAsk, type MonthData } from './month.ts'
import { coveredWords, expectedWords, overspentWords, spendable, type Spendable, type SpendNumber } from './spendable.ts'

/** Суммы, названия и категории выдуманы: код публичный (CLAUDE.md, «Личные данные»). */
const AT = '2026-12-24T10:00:00.000Z'
const RUB: Currency = { id: 'c1', updatedAt: AT, code: 'RUB', name: 'Рубль', decimals: 2, order: 0 }
const USD: Currency = { id: 'c2', updatedAt: AT, code: 'USD', name: 'Доллар', decimals: 2, order: 1 }

const category = (id: string, side: Category['side'], more: Partial<Category> = {}): Category => ({
  id,
  updatedAt: AT,
  name: id,
  side,
  order: 0,
  ...more,
})
const CATEGORIES = [category('pay', 'income'), category('advance', 'income'), category('link', 'expense'), category('food', 'expense')]

const kop = (rubles: number): number => Math.round(rubles * 100)
const rub = (rubles: number): Money => ({ amount: kop(rubles), currency: 'RUB' })

let seq = 0
function entry(kind: Entry['kind'], rubles: number, fields: Partial<Entry> = {}): Entry {
  return { id: `e-${++seq}`, updatedAt: AT, kind, accountId: 'acc', money: rub(rubles), date: '2026-12-10', ...fields }
}

function template(name: string, categoryId: string, rubles: number, more: Partial<Recurring> = {}): Recurring {
  return { id: name, updatedAt: AT, name, categoryId, expected: rub(rubles), every: { months: 1 }, from: '2026-01', order: 0, ...more }
}

const SALARY = entry('income', 120_000, { categoryId: 'pay' })
const SPENT = entry('expense', 95_000, { categoryId: 'food' })
const ADVANCE = template('Аванс', 'advance', 60_000)
const INTERNET = template('Интернет', 'link', 700)
const PHONE = template('Связь', 'link', 650)

type Case = {
  entries?: Entry[]
  recurring?: Recurring[]
  categories?: Category[]
  rates?: Rate[]
  shares?: Map<string, Money>
  goal?: number | null
  today?: string
  through?: string | null
  month?: string
}

/** Пример задачи: сегодня 24.12, выписки по 18.12; каждый тест меняет одно. */
function calc(over: Case = {}): Spendable | null {
  const today = over.today ?? '2026-12-24'
  const through = over.through === undefined ? '2026-12-18' : over.through
  const entries = over.entries ?? [SALARY, SPENT]
  const data: MonthData = { entries, currencies: [RUB, USD], rates: over.rates ?? [], base: 'RUB' }
  if (over.shares) data.shares = over.shares
  return spendable({
    data,
    waiting: {
      recurring: over.recurring ?? [ADVANCE, INTERNET, PHONE],
      categories: over.categories ?? CATEGORIES,
      accounts: [],
      entries,
    },
    report: monthReport(data, over.month ?? '2026-12', today, through),
    goal: over.goal === undefined ? 0.2 : over.goal,
    today,
    through,
  })
}

function number(over: Case = {}): SpendNumber & Pick<Spendable, 'left'> {
  const spend = calc(over)
  if (spend === null || spend.problem !== null) throw new Error(`числа нет: ${spend?.problem ?? 'и блока тоже'}`)
  return spend
}

const problem = (over: Case) => calc(over)?.problem
const names = (list: readonly Recurring[]) => list.map((each) => each.name)

describe('можно тратить до конца месяца (Р-84)', () => {
  it('пример задачи: слагаемые, число, дни и сколько в день', () => {
    const spend = number()
    expect(spend.income).toBe(kop(180_000))
    expect(spend.waitingIncome).toEqual({ amount: kop(60_000), list: [ADVANCE] })
    expect(spend.waitingExpense).toEqual({ amount: kop(1_350), list: [INTERNET, PHONE] })
    expect(spend.goal).toBe(kop(36_000))
    expect(spend.amount).toBe(kop(47_650))
    expect(spend.from).toBe('2026-12-19')
    expect(spend.days).toBe(13)
    expect(spend.perDay).toBe(kop(3_665.38))
  })

  it('цели нет — она не вычитается', () => {
    for (const goal of [null, 0]) {
      expect(number({ goal })).toMatchObject({ goal: 0, amount: kop(83_650), withoutGoal: kop(83_650) })
    }
  })

  it('доходной регулярной нет — доход только записанный, и цель от него', () => {
    const spend = number({ recurring: [INTERNET, PHONE] })
    expect(spend).toMatchObject({ income: kop(120_000), goal: kop(24_000), amount: kop(-350) })
    expect(spend.waitingIncome.list).toEqual([])
  })

  it('регулярная внесена другой суммой — второй раз не вычитается', () => {
    const paid = entry('expense', 900, { categoryId: 'link', recurringId: INTERNET.id, for: '2026-12' })
    const spend = number({ entries: [SALARY, SPENT, paid] })
    expect(names(spend.waitingExpense.list)).toEqual(['Связь'])
    expect(spend.amount).toBe(kop(180_000 - 95_900 - 650 - 36_000))
  })

  it('годовую ждут только в её месяц', () => {
    const yearly = (from: string) => template('Страховка', 'link', 12_000, { from, every: { months: 12 } })
    expect(number({ recurring: [ADVANCE, yearly('2026-03')] }).waitingExpense.list).toEqual([])
    expect(number({ recurring: [ADVANCE, yearly('2025-12')] }).waitingExpense.amount).toBe(kop(12_000))
  })

  it('меньше нуля с целью: сколько лишнего и что было бы без неё; в день — не пишется', () => {
    const spend = number({ entries: [SALARY, entry('expense', 150_000)] })
    expect(spend).toMatchObject({ amount: kop(-7_350), withoutGoal: kop(28_650), perDay: null })
    expect(overspentWords(spend, (amount) => `${amount / 100} ₽`)).toBe(
      'уже на 7350 ₽ больше, чем позволяет цель; без цели осталось бы 28650 ₽',
    )
  })

  it('меньше нуля и без цели — о цели не говорится', () => {
    const show = (amount: number) => `${amount / 100} ₽`
    const spend = number({ entries: [SALARY, entry('expense', 200_000)] })
    expect(overspentWords(spend, show)).toBe('трат и ждущих платежей на 21350 ₽ больше дохода')
    expect(overspentWords(number(), show)).toBeNull()
  })

  it('последний день месяца — один день, без деления на ноль', () => {
    for (const through of ['2026-12-30', '2026-12-31', null]) {
      expect(number({ today: '2026-12-31', through })).toMatchObject({ from: '2026-12-31', days: 1, perDay: kop(47_650) })
    }
  })

  it('записано по сегодня или выписок нет — дни с сегодня', () => {
    for (const through of ['2026-12-24', null]) expect(number({ through })).toMatchObject({ from: '2026-12-24', days: 8 })
  })

  it('выписка по конец прошлого месяца: первого числа число есть, позже — нет', () => {
    const entries: Entry[] = []
    const first = { entries, today: '2026-12-01', through: '2026-11-30' }
    expect(number(first)).toMatchObject({ from: '2026-12-01', days: 31, amount: kop(60_000 - 1_350 - 12_000) })
    expect(problem({ ...first, today: '2026-12-02' })).toBe('not-recorded')
    expect(problem({ ...first, through: '2026-11-29' })).toBe('not-recorded')
  })

  it('доход той же категории пришёл без отметки — ждущий не прибавлен, а назван', () => {
    const came = entry('income', 60_000, { categoryId: 'advance' })
    const spend = number({ entries: [SALARY, came, SPENT] })
    expect(spend.amount).toBe(kop(47_650))
    expect(names(spend.left.unsure)).toEqual(['Аванс'])
    expect(spend.waitingIncome.amount).toBe(0)
  })

  it('отметка другой живой регулярной — отметка, удалённой — нет; возврат долга доходом не считается', () => {
    const bonus = template('Премия', 'advance', 5_000)
    const marked = entry('income', 5_000, { categoryId: 'advance', recurringId: bonus.id, for: '2026-12' })
    const entries = [SALARY, marked, SPENT]
    expect(number({ entries, recurring: [ADVANCE, bonus] }).left.unsure).toEqual([])
    expect(names(number({ entries, recurring: [ADVANCE, { ...bonus, deleted: true }] }).left.unsure)).toEqual(['Аванс'])

    const back = entry('income', 5_000, { categoryId: 'advance' })
    const shares = new Map([[back.id, rub(0)]])
    expect(number({ entries: [SALARY, back, SPENT], shares }).left.unsure).toEqual([])
  })

  it('расход месяца записан итогом за период — числа нет, как у «Отложено»', () => {
    const { date: _date, ...rest } = entry('expense', 90_000)
    const total: Entry = { ...rest, period: { from: '2026-12-01', to: '2026-12-31' } }
    expect(problem({ entries: [SALARY, total] })).toBe('covered')
  })

  it('часть дней записана итогом — дни названы, а число прежнее (Р-90)', () => {
    const total = (from: string, to: string, kind: Entry['kind'] = 'expense'): Entry => {
      const { date: _date, ...rest } = entry(kind, 7_000)
      return { ...rest, period: { from, to } }
    }
    const words = (...totals: Entry[]) => {
      const entries = [SALARY, SPENT, ...totals]
      expect(number({ entries }).amount).toBe(kop(47_650))
      const data: MonthData = { entries, currencies: [RUB, USD], rates: [], base: 'RUB' }
      return coveredWords(monthReport(data, '2026-12', '2026-12-24', '2026-12-18'))
    }
    expect(words()).toBeNull()
    expect(words(total('2026-12-03', '2026-12-07', 'income'))).toBeNull()
    expect(words(total('2026-12-03', '2026-12-07'))).toBe('траты за 03.12–07.12 записаны итогом и сюда не вошли')
    // Край чужого месяца не называется, задетые дважды дни — один раз.
    expect(words(total('2026-12-09', '2026-12-09'), total('2026-11-28', '2026-12-02'), total('2026-12-02', '2026-12-04'))).toBe(
      'траты за 01.12–04.12, 09.12 записаны итогом и сюда не вошли',
    )
  })

  it('дохода нет, и ждать его не из чего — причина, а не минус', () => {
    expect(problem({ entries: [SPENT], recurring: [INTERNET] })).toBe('no-income')
    expect(number({ entries: [SPENT] }).amount).toBe(kop(60_000 - 95_000 - 1_350 - 12_000))
  })

  it('ждущая в валюте — по курсу на сегодня, без курса — не вошла, названа и спрашивается', () => {
    const cloud = template('Облако', 'link', 0, { expected: { amount: 1_000, currency: 'USD' } })
    const rate: Rate = { id: 'r1', updatedAt: AT, date: '2026-12-20', from: 'USD', to: 'RUB', rate: 90, source: 'manual' }
    expect(number({ recurring: [ADVANCE, cloud], rates: [rate] }).waitingExpense.amount).toBe(kop(900))

    const without = number({ recurring: [ADVANCE, cloud] })
    expect(without.waitingExpense.list).toEqual([])
    expect(names(without.left.noRate)).toEqual(['Облако'])
    expect(ratesToAsk(without.left.missing, 'RUB')).toMatchObject({ dates: ['2026-12-24'], codes: ['USD'] })
  })

  it('доход есть, но весь без курса — это не «дохода нет»', () => {
    const paid = entry('income', 0, { categoryId: 'pay', money: { amount: 100_000, currency: 'USD' } })
    expect(problem({ entries: [paid, SPENT], recurring: [INTERNET] })).toBe('no-rate')
    const abroad = template('Аванс', 'advance', 0, { expected: { amount: 100_000, currency: 'USD' } })
    expect(problem({ entries: [SPENT], recurring: [abroad] })).toBe('no-rate')
  })

  it('шаблон с удалённой категорией не вошёл и назван', () => {
    const categories = CATEGORIES.map((each) => (each.id === 'link' ? { ...each, deleted: true } : each))
    const spend = number({ categories })
    expect(names(spend.left.noCategory)).toEqual(['Интернет', 'Связь'])
    expect(spend.waitingExpense.amount).toBe(0)
  })

  it('у прошлого и будущего месяца блока нет', () => {
    expect(calc({ month: '2026-11' })).toBeNull()
    expect(calc({ month: '2027-01' })).toBeNull()
  })

  it('слагаемое называет регулярные по именам: одну — без суммы, несколько и в валюте — с ней', () => {
    const show = (money: Money) => `${money.amount / 100} ${money.currency}`
    const cloud = template('Облако', 'link', 0, { expected: { amount: 1_000, currency: 'USD' } })
    expect(expectedWords([ADVANCE], 'RUB', show)).toBe('регулярная «Аванс»')
    expect(expectedWords([INTERNET, PHONE], 'RUB', show)).toBe('регулярные «Интернет» — 700 RUB, «Связь» — 650 RUB')
    expect(expectedWords([cloud], 'RUB', show)).toBe('регулярная «Облако» — 10 USD; валюта — по курсу на сегодня')
  })
})
