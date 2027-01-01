import { describe, expect, it } from 'vitest'
import type { Account, Category, Currency, Entry, Rate, Recurring } from '../../app/model.ts'
import { needed, rareIds } from './need.ts'
import {
  againstUsual,
  barTitle,
  basisWords,
  coveredSpans,
  daysCoveredBy,
  DAYS_IN_MONTH,
  deltaWords,
  droppedWords,
  growthByCategory,
  growthOf,
  GROWTH_MIN,
  GROWTH_MONTHS,
  isEmptySum,
  monthlyExpenses,
  monthReport,
  monthShare,
  noUsualWords,
  observations,
  onlyShareNote,
  overUsual,
  OVER_USUAL_MIN,
  ownsMonth,
  perMonth,
  provisional,
  recordedWords,
  RATE_DATES_MAX,
  ratesToAsk,
  savingsRate,
  SAVINGS_TIMES_LIMIT,
  sharesApart,
  spanBasis,
  spanWords,
  toDate,
  usualMonth,
  USUAL_MONTHS,
  type FriendShare,
  type MonthData,
  type Observation,
} from './month.ts'

/** Суммы и категории выдуманы: код публичный (CLAUDE.md, «Личные данные»). */
const AT = '2026-09-20T10:00:00.000Z'

const RUB: Currency = { id: 'c1', updatedAt: AT, code: 'RUB', name: 'Рубль', decimals: 2, order: 0 }
const USD: Currency = { id: 'c2', updatedAt: AT, code: 'USD', name: 'Доллар', decimals: 2, order: 1 }

let seq = 0
function entry(fields: Partial<Entry> & { kind: Entry['kind']; amount: number }): Entry {
  const { amount, ...rest } = fields
  return {
    id: `e-${++seq}`,
    updatedAt: AT,
    accountId: 'acc',
    money: { amount, currency: 'RUB' },
    ...rest,
  } as Entry
}

function data(entries: Entry[], rates: Rate[] = []): MonthData {
  return { entries, currencies: [RUB, USD], rates, base: 'RUB' }
}

describe('каких курсов спросить (Р-73)', () => {
  const lacks = (currency: string, date: string) => ({ currency, date, count: 1 })
  /** `n` дней подряд с первого августа. */
  const daysFrom = (n: number) =>
    Array.from({ length: n }, (_, at) => new Date(Date.UTC(2026, 7, 1 + at)).toISOString().slice(0, 10))

  it('даты и валюты — без повторов и по порядку', () => {
    const list = [lacks('ILS', '2026-09-22'), lacks('USD', '2026-09-10'), lacks('ILS', '2026-09-22'), lacks('ILS', '2026-09-10')]
    expect(ratesToAsk(list, 'RUB')).toEqual({ dates: ['2026-09-10', '2026-09-22'], left: 0, codes: ['ILS', 'USD'] })
  })

  it('базовая валюта и запись без даты не попадают', () => {
    expect(ratesToAsk([lacks('RUB', '2026-09-22'), lacks('ILS', '')], 'RUB')).toEqual({ dates: [], left: 0, codes: [] })
  })

  it('ровно предел — все; больше — последние, остаток назван', () => {
    expect(RATE_DATES_MAX).toBe(31)
    const full = daysFrom(31)
    expect(ratesToAsk(full.map((date) => lacks('ILS', date)), 'RUB')).toEqual({ dates: full, left: 0, codes: ['ILS'] })

    const more = daysFrom(33)
    const asked = ratesToAsk([lacks('USD', more[0] ?? ''), ...more.map((date) => lacks('ILS', date))], 'RUB')
    expect(asked.dates).toEqual(more.slice(2))
    expect(asked.left).toBe(2)
    // Валюта, которой не хватило только в отложенных днях, ждёт вместе с ними.
    expect(asked.codes).toEqual(['ILS'])
  })

  it('берутся прямо из отчёта: трата в чужой валюте без курса', () => {
    const spend = entry({ kind: 'expense', amount: 2500, date: '2026-09-22' })
    const report = monthReport(data([{ ...spend, money: { amount: 2500, currency: 'USD' } }]), '2026-09')
    expect(ratesToAsk(report.expense.missing, 'RUB')).toEqual({ dates: ['2026-09-22'], left: 0, codes: ['USD'] })
  })
})

describe('отчёт месяца', () => {
  const list = [
    entry({ kind: 'income', amount: 20000000, date: '2026-09-05' }),
    entry({ kind: 'expense', amount: 500000, date: '2026-09-10', categoryId: 'food' }),
    entry({ kind: 'expense', amount: 300000, date: '2026-09-12', categoryId: 'ride' }),
    entry({ kind: 'expense', amount: 9000000, date: '2026-09-15', categoryId: 'tech', special: true }),
    entry({ kind: 'transfer', amount: 1000000, date: '2026-09-16' }),
  ]

  it('перевод не входит ни в доход, ни в расход', () => {
    const report = monthReport(data(list), '2026-09')
    expect(report.income.amount).toBe(20000000)
    expect(report.expense.amount).toBe(9800000)
    expect(report.transfers).toBe(1)
  })

  it('особая трата в расход входит, в обычный — нет', () => {
    const report = monthReport(data(list), '2026-09')
    expect(report.specialExpense.amount).toBe(9000000)
    expect(report.usualExpense.amount).toBe(800000)
  })

  it('отложено и норма сбережений считаются от всего расхода', () => {
    const report = monthReport(data(list), '2026-09')
    expect(report.saved).toBe(10200000)
    expect(report.savingsRate).toBeCloseTo(0.51, 5)
  })

  it('дохода нет — отложенного не существует, и это не ноль (Р-07)', () => {
    const noIncome = list.filter((each) => each.kind !== 'income')
    const report = monthReport(data(noIncome), '2026-09')
    expect(report.income.entries).toBe(0)
    expect(report.saved).toBeNull()
    expect(report.savingsRate).toBeNull()
  })

  it('каждое число знает, по скольким записям оно посчитано', () => {
    const report = monthReport(data(list), '2026-09')
    expect(report.expense.entries).toBe(3)
    expect(report.income.entries).toBe(1)
  })

  it('записи чужих месяцев не в счёт', () => {
    const report = monthReport(data(list), '2026-08')
    expect(report.expense.entries).toBe(0)
    expect(report.income.entries).toBe(0)
  })

  it('надгробие в итог не входит', () => {
    const gone = [...list, entry({ kind: 'expense', amount: 5000000, date: '2026-09-11', deleted: true })]
    expect(monthReport(data(gone), '2026-09').expense.amount).toBe(9800000)
  })
})

describe('итог периода по месяцам не дробится (Р-12, п. 6)', () => {
  const covered = [
    entry({ kind: 'expense', amount: 9000000, period: { from: '2026-08-20', to: '2026-09-25' } }),
    entry({ kind: 'expense', amount: 100000, date: '2026-09-10', categoryId: 'food' }),
  ]

  it('число из чужого периода в месяц не попадает', () => {
    const report = monthReport(data(covered), '2026-09')
    expect(report.expense.amount).toBe(100000)
  })

  it('но месяц называет, каким периодом он покрыт', () => {
    const report = monthReport(data(covered), '2026-09')
    expect(report.periodTotals.map((each) => each.period?.to)).toEqual(['2026-09-25'])
    expect(monthReport(data(covered), '2026-08').periodTotals).toHaveLength(1)
  })

  it('отложенное по такому месяцу не считается — и сказано почему', () => {
    const withIncome = [...covered, entry({ kind: 'income', amount: 20000000, date: '2026-09-05' })]
    const report = monthReport(data(withIncome), '2026-09')
    expect(report.saved).toBeNull()
    expect(report.savedProblem).toBe('covered')
    expect(report.savingsRate).toBeNull()
  })

  it('иначе отложенным оказался бы весь доход — число уверенное и неверное', () => {
    // Тот же доход в месяце без итогов периода считается как обычно.
    const clean = [entry({ kind: 'income', amount: 20000000, date: '2026-09-05' })]
    const report = monthReport(data(clean), '2026-09')
    expect(report.saved).toBe(20000000)
    expect(report.savedProblem).toBeNull()
  })

  it('причина различается: нет дохода — это не то же, что расход записан периодом', () => {
    const noIncome = [entry({ kind: 'expense', amount: 100000, date: '2026-09-10' })]
    expect(monthReport(data(noIncome), '2026-09').savedProblem).toBe('no-income')
  })

  it('итог периода по доходу расход месяца не прячет', () => {
    const incomeTotal = [
      entry({ kind: 'income', amount: 500000, period: { from: '2026-08-20', to: '2026-09-25' } }),
      entry({ kind: 'income', amount: 20000000, date: '2026-09-05' }),
      entry({ kind: 'expense', amount: 100000, date: '2026-09-10' }),
    ]
    const report = monthReport(data(incomeTotal), '2026-09')
    expect(report.savedProblem).toBeNull()
    expect(report.saved).toBe(19900000)
  })
})

describe('позиция без курса называется, а не пропадает (Р-04)', () => {
  const mixed = [
    entry({ kind: 'expense', amount: 100000, date: '2026-09-10' }),
    { ...entry({ kind: 'expense', amount: 5000, date: '2026-09-11' }), money: { amount: 5000, currency: 'USD' } },
  ]

  it('без курса сумма в итог не входит и названа', () => {
    const report = monthReport(data(mixed), '2026-09')
    expect(report.expense.amount).toBe(100000)
    expect(report.expense.entries).toBe(1)
    expect(report.expense.missing).toEqual([{ currency: 'USD', date: '2026-09-11', count: 1 }])
  })

  it('с курсом на дату входит и ничего не пропущено', () => {
    const rate: Rate = { id: 'r', updatedAt: AT, date: '2026-09-11', from: 'USD', to: 'RUB', rate: 80, source: 'manual' }
    const report = monthReport(data(mixed, [rate]), '2026-09')
    expect(report.expense.amount).toBe(500000)
    expect(report.expense.missing).toHaveLength(0)
  })

  it('прямого курса нет — через промежуточную валюту (Р-37)', () => {
    // Курс USD→EUR и EUR→RUB: доллар в рубли через евро.
    const legs: Rate[] = [
      { id: 'r1', updatedAt: AT, date: '2026-09-11', from: 'USD', to: 'EUR', rate: 0.5, source: 'manual' },
      { id: 'r2', updatedAt: AT, date: '2026-09-11', from: 'EUR', to: 'RUB', rate: 160, source: 'manual' },
    ]
    const report = monthReport(data(mixed, legs), '2026-09')
    expect(report.expense.amount).toBe(500000)
    expect(report.expense.missing).toHaveLength(0)
  })

  it('одинаковой нехватки не набирается список из ста строк', () => {
    const many = [
      { ...entry({ kind: 'expense', amount: 1, date: '2026-09-11' }), money: { amount: 1, currency: 'USD' } },
      { ...entry({ kind: 'expense', amount: 2, date: '2026-09-11' }), money: { amount: 2, currency: 'USD' } },
    ]
    expect(monthReport(data(many), '2026-09').expense.missing).toEqual([
      { currency: 'USD', date: '2026-09-11', count: 2 },
    ])
  })
})

describe('доля ноль — не операция потока (Р-72)', () => {
  /** Те же записи, у которых доля `zero` — ноль: возврат, долг, чек, где моего нет. */
  const withZero = (entries: Entry[], zero: Entry[]): MonthData => ({
    ...data(entries),
    shares: new Map(zero.map((each) => [each.id, { amount: 0, currency: 'USD' }])),
  })
  const back = entry({ kind: 'income', amount: 100000, date: '2026-09-20' })
  const food = entry({ kind: 'expense', amount: 300000, date: '2026-09-12', categoryId: 'food' })
  const lent = entry({ kind: 'expense', amount: 500000, date: '2026-09-03' })

  it('единственный приход — возврат: доход не внесён, отложенного нет', () => {
    const report = monthReport(withZero([back, food], [back]), '2026-09')
    expect(report.income).toEqual({ amount: 0, entries: 0, missing: [] })
    expect(report.savedProblem).toBe('no-income')
    expect(report.saved).toBeNull()
  })

  it('в «по N операциям» её нет, и курса она не просит', () => {
    const report = monthReport(withZero([back, food, lent], [back, lent]), '2026-09')
    expect(report.expense).toEqual({ amount: 300000, entries: 1, missing: [] })
  })

  it('месяц из одних таких операций наблюдением с нулём не становится', () => {
    const shown = withZero([lent], [lent])
    expect(observations(shown, '2026-10').list).toEqual([])
    expect(overUsual(shown, '2026-10').months).toBe(0)
    expect(growthByCategory(shown, '2026-10').months).toBe(0)
  })
})

describe('доли в тратах, за которые платил другой (Р-74)', () => {
  const friend = (date: string, amount: number, categoryId?: string): FriendShare => ({
    id: `f-${date}-${amount}`,
    kind: 'expense',
    paidByOther: true,
    date,
    money: { amount, currency: 'RUB' },
    ...(categoryId === undefined ? {} : { categoryId }),
  })
  const withFriends = (entries: Entry[], friendShares: FriendShare[]): MonthData => ({ ...data(entries), friendShares })
  const food = (date: string, amount: number) => entry({ kind: 'expense', amount, date, categoryId: 'food' })
  const past = [food('2026-05-10', 1000000), food('2026-06-10', 1000000), food('2026-07-10', 1000000), food('2026-08-10', 1000000)]

  it('в расход и в отложенное входят, а операциями не считаются', () => {
    const list = [entry({ kind: 'income', amount: 1000000, date: '2026-09-05' }), food('2026-09-10', 300000)]
    const report = monthReport(withFriends(list, [friend('2026-09-12', 100000), friend('2026-10-01', 900000)]), '2026-09')
    expect(report.expense).toEqual({ amount: 400000, entries: 1, friends: { amount: 100000, count: 1 }, missing: [] })
    expect(report.saved).toBe(600000)
    expect(report.income.friends).toBeUndefined()
  })

  it('срок записей не сдвигают: доля после записанного дня в сравнение не идёт', () => {
    const shown = withFriends([food('2026-09-05', 300000)], [friend('2026-09-04', 100000), friend('2026-09-20', 700000)])
    const report = monthReport(shown, '2026-09', '2026-09-25', '2026-09-10')
    expect(report.running?.passed).toBe(10)
    expect(report.expense.amount).toBe(1100000)
    expect(report.spanExpense.amount).toBe(400000)
  })

  it('обычный месяц: к своим тратам прибавляются, а месяца без них не заводят', () => {
    const shown = withFriends(past, [friend('2026-08-20', 400000), friend('2026-04-20', 100000)])
    const { list } = observations(shown, '2026-09')
    expect(list.map((each) => [each.label, each.monthly])).toEqual([
      ['2026-08', 1400000],
      ['2026-07', 1000000],
      ['2026-06', 1000000],
      ['2026-05', 1000000],
    ])
    const only = withFriends([], [friend('2026-08-20', 400000)])
    expect(observations(only, '2026-09').list).toEqual([])
    expect(overUsual(only, '2026-09').months).toBe(0)
    expect(growthByCategory(only, '2026-09').months).toBe(0)
  })

  it('«вышло за обычное», рост по категориям и столбики — с ними', () => {
    const shown = withFriends([...past, food('2026-09-10', 1000000)], [
      friend('2026-08-20', 400000, 'food'),
      friend('2026-09-20', 200000, 'food'),
      friend('2026-04-20', 100000),
    ])
    expect(overUsual(shown, '2026-09').over).toMatchObject([{ categoryId: 'food', now: 1200000, usual: 1100000 }])
    expect(growthByCategory(shown, '2026-09').rows).toMatchObject([{ categoryId: 'food', early: 1000000, late: 1200000 }])
    // Год с опечаткой — четырьмя знаками и на шаге назад: `202-11` — уже не месяц.
    expect(monthlyExpenses(shown, '0202-02', 3).map((each) => each.month)).toEqual(['0201-12', '0202-01', '0202-02'])
    expect(monthlyExpenses(shown, '2026-09', 6).map((each) => each.amount)).toEqual([
      100000, 1000000, 1000000, 1000000, 1400000, 1200000,
    ])
  })

  it('основание называет их отдельно; нет таких трат — прежнее', () => {
    const sum = { amount: 0, missing: [] }
    expect(basisWords({ ...sum, entries: 14 })).toBe('14 операциям')
    expect(basisWords({ ...sum, entries: 14, friends: { amount: 1, count: 2 } })).toBe(
      '14 операциям и 2 тратам, за которые платил другой',
    )
    expect(basisWords({ ...sum, entries: 0, friends: { amount: 1, count: 1 } })).toBe('1 трате, за которую платил другой')
    expect(isEmptySum({ ...sum, entries: 0 })).toBe(true)
    expect(isEmptySum({ ...sum, entries: 0, friends: { amount: 1, count: 1 } })).toBe(false)
  })

  it('записанное в неучтённом месяце — суммы с основанием; чего нет — не названо (Р-111)', () => {
    const show = (amount: number) => `${amount / 100} ₽`
    const none = { amount: 0, missing: [], entries: 0 }
    const income = { ...none, amount: 390000, entries: 1 }
    const expense = { ...none, amount: 130000, entries: 2 }
    expect(recordedWords(income, expense, show)).toEqual([
      'записано дохода 3900 ₽ — по 1 операции',
      'записано расхода 1300 ₽ — по 2 операциям',
    ])
    expect(recordedWords(none, expense, show)).toEqual(['записано расхода 1300 ₽ — по 2 операциям'])
    expect(recordedWords(none, none, show)).toEqual([])
  })
})

describe('доля в чужой трате — не весь расход месяца (Р-90)', () => {
  const show = (amount: number) => `${amount / 100} ₽`
  const total = entry({ kind: 'expense', amount: 4500000, period: { from: '2026-06-01', to: '2026-06-30' } })
  const dinner: FriendShare = {
    id: 'dinner',
    kind: 'expense',
    paidByOther: true,
    date: '2026-06-12',
    money: { amount: 100000, currency: 'RUB' },
  }
  const june = (own: Entry[], friendShares: FriendShare[] = [dinner]): MonthData => ({ ...data(own), friendShares })
  const food = entry({ kind: 'expense', amount: 300000, date: '2026-06-10' })
  const abroad = { ...entry({ kind: 'expense', amount: 0, date: '2026-06-11' }), money: { amount: 5000, currency: 'USD' } }
  const LABEL = 'июнь 2026: 1000 ₽ — только ваша доля в тратах, за которые платил другой; своих операций нет'

  it('итог за период и одна доля — «записан периодом», доля отдельно', () => {
    const report = monthReport(june([total]), '2026-06')
    expect(report.byPeriod).toBe(true)
    expect(sharesApart(report.expense, show)).toBe('ваша доля в 1 трате, за которую платил другой, — 1000 ₽, она в «Долгах»')
    const two = monthReport(june([total], [dinner, { ...dinner, id: 'taxi' }]), '2026-06')
    expect(sharesApart(two.expense, show)).toBe('ваша доля в 2 тратах, за которые платил другой, — 2000 ₽, она в «Долгах»')
  })

  it('долей нет — тоже «записан периодом», и говорить о них нечего', () => {
    const report = monthReport(june([total], []), '2026-06')
    expect(report.byPeriod).toBe(true)
    expect(sharesApart(report.expense, show)).toBeNull()
  })

  it('своя операция есть, хоть и без курса, — расход показан суммой', () => {
    for (const own of [food, abroad]) {
      const report = monthReport(june([total, own]), '2026-06')
      expect(report.savedProblem).toBe('covered')
      expect(report.byPeriod).toBe(false)
      expect(monthlyExpenses(june([total, own]), '2026-06', 1)[0]?.onlyShare).toBeUndefined()
    }
  })

  it('месяц итогом не записан — доля остаётся расходом', () => {
    const report = monthReport(june([]), '2026-06')
    expect(report.byPeriod).toBe(false)
    expect(report.expense.amount).toBe(100000)
  })

  it('столбик той же высоты подписан: месяц итогом, до учёта, из одних возвратов', () => {
    const back = entry({ kind: 'expense', amount: 500000, date: '2026-06-20' })
    const returned: MonthData = { ...june([back]), shares: new Map([[back.id, { amount: 0, currency: 'RUB' }]]) }
    for (const shown of [june([total]), june([]), returned]) {
      const bars = monthlyExpenses(shown, '2026-07', 2)
      expect(bars.map((each) => each.amount)).toEqual([100000, 0])
      expect(bars.map((each) => barTitle(each, show))).toEqual([LABEL, 'июль 2026: записей нет'])
      expect(onlyShareNote(bars)).toBe(LABEL.replace(': 1000 ₽', ''))
    }
  })

  it('своя операция есть — подпись и график прежние', () => {
    const bars = monthlyExpenses(june([total, food]), '2026-06', 1)
    expect(bars.map((each) => barTitle(each, show))).toEqual(['июнь 2026: 4000 ₽'])
    expect(onlyShareNote(bars)).toBeNull()
  })
})

describe('приведение промежутка к месяцу', () => {
  it('месяц в 30,44 дня — сам себе равен', () => {
    expect(DAYS_IN_MONTH).toBe(30.44)
    const month = perMonth(3044000, { from: '2026-09-01', to: '2026-09-30' })
    expect(month).toBe(Math.round((3044000 / 30) * DAYS_IN_MONTH))
  })

  it('период длиннее месяца даёт расход меньше своего итога', () => {
    const long = perMonth(6000000, { from: '2026-01-05', to: '2026-02-14' })
    expect(long).toBeLessThan(6000000)
  })

  it('период в один день не делится на ноль', () => {
    expect(perMonth(1000, { from: '2026-01-05', to: '2026-01-05' })).toBe(Math.round(1000 * DAYS_IN_MONTH))
  })
})

describe('обычный месяц (Р-07)', () => {
  const history = [
    entry({ kind: 'expense', amount: 1000000, date: '2026-06-10', categoryId: 'food' }),
    entry({ kind: 'expense', amount: 2000000, date: '2026-07-10', categoryId: 'food' }),
    entry({ kind: 'expense', amount: 3000000, date: '2026-08-10', categoryId: 'food' }),
    entry({ kind: 'expense', amount: 9000000, date: '2026-09-10', categoryId: 'food' }),
  ]

  it('считается по прошлым месяцам, не включая этот', () => {
    const { list } = observations(data(history), '2026-09')
    expect(list.map((each) => each.label)).toEqual(['2026-08', '2026-07', '2026-06'])
    expect(usualMonth(list)?.monthly).toBe(2000000)
  })

  it('месяц без записей наблюдением не становится: он значит «не вносил»', () => {
    const gap = history.filter((each) => each.date !== '2026-07-10')
    const { list } = observations(data(gap), '2026-09')
    expect(list).toHaveLength(2)
    expect(usualMonth(list)?.months).toBe(2)
  })

  it('особые траты в обычный месяц не идут', () => {
    const withSpecial = [...history, entry({ kind: 'expense', amount: 50000000, date: '2026-08-15', special: true })]
    const { list } = observations(data(withSpecial), '2026-09')
    expect(usualMonth(list)?.monthly).toBe(2000000)
  })

  it('итоги периодов — тоже наблюдения: на них стоит история таблицы', () => {
    const table = [
      entry({ kind: 'expense', amount: 6000000, period: { from: '2026-01-05', to: '2026-02-14' } }),
      entry({ kind: 'expense', amount: 3000000, date: '2026-08-10' }),
    ]
    const { list } = observations(data(table), '2026-09')
    expect(list.map((each) => each.kind).sort()).toEqual(['month', 'period'])
    expect(usualMonth(list)?.periods).toBe(1)
  })

  it('наблюдений нет — обычного месяца нет, а не ноль', () => {
    expect(usualMonth([])).toBeNull()
  })

  // Прежний фильтр брал периоды, кончившиеся строго раньше первого числа,
  // и выбрасывал период, кончающийся ровно первым, — то есть самый свежий
  // период прежней таблицы.
  it('период, кончающийся первым числом месяца, наблюдением остаётся', () => {
    const edge = [entry({ kind: 'expense', amount: 10000000, period: { from: '2026-08-02', to: '2026-09-01' } })]
    const { list } = observations(data(edge), '2026-09')
    expect(list.map((each) => each.kind)).toEqual(['period'])
  })

  // Одни и те же деньги двумя наблюдениями: неполный месяц выписки тянет
  // среднее вниз, а период, который его накрывает, стоит рядом целым (Р-20).
  it('месяц, которым владеет период, вторым наблюдением не становится', () => {
    const both = [
      entry({ kind: 'expense', amount: 10000000, period: { from: '2026-08-02', to: '2026-09-01' } }),
      entry({ kind: 'expense', amount: 4000000, date: '2026-08-18' }),
      entry({ kind: 'expense', amount: 1000000, date: '2026-08-25' }),
    ]
    const usual = usualMonth(observations(data(both), '2026-09').list)
    expect(usual?.months).toBe(0)
    expect(usual?.periods).toBe(1)
  })

  it('период, задевший месяц краем, наблюдение у него не отнимает', () => {
    const edge = [
      entry({ kind: 'expense', amount: 10000000, period: { from: '2026-07-02', to: '2026-08-02' } }),
      entry({ kind: 'expense', amount: 3000000, date: '2026-08-18' }),
    ]
    const usual = usualMonth(observations(data(edge), '2026-09').list)
    expect(usual?.months).toBe(1)
    expect(usual?.periods).toBe(1)
  })

  it('период, владеющий самим этим месяцем, его наблюдением не становится', () => {
    const now = [entry({ kind: 'expense', amount: 10000000, period: { from: '2026-08-25', to: '2026-09-25' } })]
    expect(observations(data(now), '2026-09').list).toHaveLength(0)
  })

  it('два итога за одни даты — одно наблюдение с общей суммой', () => {
    const dates = { from: '2026-07-02', to: '2026-08-02' }
    const twice = [
      entry({ kind: 'expense', amount: 3000000, period: dates }),
      entry({ kind: 'expense', amount: 1000000, period: dates }),
    ]
    const { list } = observations(data(twice), '2026-09')
    expect(list.map((each) => each.monthly)).toEqual([perMonth(4000000, dates)])
    expect(usualMonth(list)?.periods).toBe(1)
  })

  it('из длинной истории берутся последние по дате итоги, а не последние записанные', () => {
    const months = ['01', '02', '03', '04', '05', '06', '07', '08']
    const total = (month: string) =>
      entry({ kind: 'expense', amount: 1000000, period: { from: `2026-${month}-01`, to: `2026-${month}-28` } })
    // Историю вносили с конца: самый старый итог записан последним.
    const backwards = [...months].reverse().map(total)
    expect(observations(data(backwards), '2026-09').list.map((each) => each.end)).toEqual(
      months.slice(-USUAL_MONTHS).map((month) => `2026-${month}-28`),
    )
  })

  it('итог без курса назван, а не вычеркнут молча', () => {
    const dates = { from: '2026-07-02', to: '2026-08-02' }
    const dollars = { ...entry({ kind: 'expense', amount: 0, period: dates }), money: { amount: 70000, currency: 'USD' } }
    const seen = observations(data([dollars]), '2026-09')
    expect(seen.list).toEqual([])
    expect(seen.missing).toEqual([{ currency: 'USD', date: '2026-08-02', count: 1 }])
  })

  it('берётся ровно столько месяцев, сколько сказано константой', () => {
    expect(USUAL_MONTHS).toBe(6)
    const long = Array.from({ length: 12 }, (_, at) =>
      entry({ kind: 'expense', amount: 1000000, date: `2026-${String(at + 1).padStart(2, '0')}-10` }),
    )
    expect(observations(data(long), '2026-12').list.filter((each) => each.kind === 'month')).toHaveLength(USUAL_MONTHS)
  })
})

describe('итоги прежней таблицы старше 12 месяцев (Р-92)', () => {
  const total = (amount: number, from: string, to: string) => entry({ kind: 'expense', amount, period: { from, to } })
  const old = [
    total(3000000, '2025-07-01', '2025-07-30'),
    total(3300000, '2025-08-01', '2025-08-30'),
    total(3600000, '2025-09-01', '2025-09-30'),
    total(3300000, '2025-10-01', '2025-10-30'),
  ]
  const june = total(5400000, '2026-06-01', '2026-06-30')
  const months = [
    entry({ kind: 'expense', amount: 6000000, date: '2026-09-10' }),
    entry({ kind: 'expense', amount: 6600000, date: '2026-10-10' }),
    entry({ kind: 'expense', amount: 6300000, date: '2026-11-10' }),
  ]
  const all = [...old, june, ...months]

  /** Обычный месяц и нужный доход — теми же вызовами, что у экрана. */
  function shown(entries: Entry[], month = '2026-12') {
    const insurance: Category = { id: 'cat', updatedAt: AT, name: 'Страховка', side: 'expense', order: 0 }
    const yearly: Recurring = {
      id: 'r',
      updatedAt: AT,
      name: 'Страховка',
      categoryId: 'cat',
      expected: { amount: 1200000, currency: 'RUB' },
      every: { months: 12 },
      from: '2025-01',
      order: 0,
    }
    const needData = { ...data(entries), recurring: [yearly], categories: [insurance] }
    const seen = observations(needData, month, { without: rareIds(needData, month) })
    const usual = usualMonth(seen.list, seen.missing)
    return { seen, usual, need: needed(usual, needData, month, 0.2, seen.periodsUncleaned) }
  }

  it('обычный месяц и нужный доход — без старых итогов', () => {
    const { seen, usual, need } = shown(all)
    expect(usual).toMatchObject({ monthly: 6094800, months: 3, periods: 1 })
    expect(need).toMatchObject({ amount: 7743500, uncleanedPeriods: 1 })
    expect(seen.dropped).toEqual({ count: 4, last: '2025-10-30' })
    expect(usual && droppedWords(usual, seen.dropped)).toBe(
      'итоги прежней таблицы старше 12 месяцев (4) в расчёт не идут',
    )
  })

  it('рост — по тому же правилу', () => {
    const growth = growthOf(observations(data(all), '2026-12', { count: GROWTH_MONTHS }).list)
    expect(growth).toMatchObject({ early: 5739600, late: 6450000, delta: 710400, earlyCount: 2, lateCount: 2 })
    expect(growthOf(observations(data([...old, ...months]), '2026-12', { count: GROWTH_MONTHS }).list)).toBeNull()
  })

  it('граница — первый день месяца, что был 12 месяцев назад; начаться итог мог и раньше', () => {
    const ends = (to: string) => observations(data([total(3000000, '2025-11-01', to)]), '2026-12')
    expect(ends('2025-11-30').list).toEqual([])
    expect(ends('2025-11-30').dropped).toEqual({ count: 1, last: '2025-11-30' })
    expect(ends('2025-12-01').list.map((each) => each.monthly)).toEqual([
      perMonth(3000000, { from: '2025-11-01', to: '2025-12-01' }),
    ])
    expect(ends('2025-12-01').dropped).toEqual({ count: 0, last: null })
  })

  it('остались одни старые — числа нет, причина названа, нужного дохода нет', () => {
    const { seen, usual, need } = shown(old)
    expect(usual).toBeNull()
    expect(need).toBeNull()
    expect(noUsualWords(seen.missing, seen.dropped)).toContain(
      'Считать не по чему: за прошлые 6 месяцев записей нет, а последний итог прежней таблицы ' +
        'кончился 30.10.2025 — раньше чем за 12 месяцев',
    )
  })

  it('отсчёт — от месяца на экране: в декабре 2025-го старые идут', () => {
    const { seen, usual } = shown(all, '2025-12')
    expect(usual).toMatchObject({ months: 0, periods: 4 })
    expect(seen.dropped.count).toBe(0)
  })

  it('старый итог без курса курса не просит, а свежая трата без курса — причина прежняя', () => {
    const inDollars = (each: Entry): Entry => ({ ...each, money: { ...each.money, currency: 'USD' } })
    expect(shown(old.map(inDollars)).seen.missing).toEqual([])

    const { seen, usual } = shown([...old, ...months.map(inDollars)])
    expect(usual).toBeNull()
    expect(noUsualWords(seen.missing, seen.dropped)).toBe(
      'Считать не по чему: у прошлых записей нет курса к валюте итогов.',
    )
  })

  it('наблюдений хватает — об отброшенных не говорится', () => {
    const six = ['06', '07', '08', '09', '10', '11'].map((month) =>
      entry({ kind: 'expense', amount: 1000000, date: `2026-${month}-10` }),
    )
    const words = (entries: Entry[]) => {
      const { seen, usual } = shown([...old, ...entries])
      return usual && droppedWords(usual, seen.dropped)
    }
    expect(words(six)).toBeNull()
    expect(words(six.slice(1))).toContain('(4)')
  })

  it('итоги с одними датами — один отброшенный, как и одно наблюдение', () => {
    expect(observations(data([...old, ...old]), '2026-12').dropped.count).toBe(4)
  })
})

describe('отмеченный «не учитываю» — не наблюдение (Р-109)', () => {
  const spent = (month: string, amount: number, categoryId = 'food') =>
    entry({ kind: 'expense', amount, date: `2026-${month}-10`, categoryId })
  const total = (amount: number, from: string, to: string) => entry({ kind: 'expense', amount, period: { from, to } })
  // Декабрь смотрит на июнь — ноябрь; в мае — запись за окном: взамен её брать нельзя.
  const list = [
    spent('05', 9000000),
    ...['06', '07', '08', '09'].map((month) => spent(month, 3000000)),
    spent('10', 60000),
    spent('11', 30000),
    spent('12', 4000000),
  ]
  const withOff = (entries: Entry[], ...months: string[]): MonthData => ({
    ...data(entries),
    off: new Map(months.map((month) => [month, 'выписок не будет'])),
  })
  const usualOf = (from: MonthData) => usualMonth(observations(from, '2026-12').list)

  it('обычный месяц — по четырём из шести, окно в прошлое не тянется, отмеченные названы', () => {
    const seen = observations(withOff(list, '2026-10', '2026-11'), '2026-12')
    expect(usualMonth(seen.list)).toMatchObject({ monthly: 3000000, months: 4, periods: 0 })
    expect(seen.off).toEqual(['2026-10', '2026-11'])
    expect(usualOf(data(list))).toMatchObject({ months: 6, monthly: 2015000 })
  })

  it('нужный доход — от того же обычного месяца', () => {
    const from = { ...withOff(list, '2026-10', '2026-11'), recurring: [], categories: [] }
    expect(needed(usualOf(from), from, '2026-12', null)).toMatchObject({ amount: 3000000, months: 4 })
  })

  it('отмечено всё окно — обычного месяца нет, и сказано почему', () => {
    const seen = observations(withOff(list, '2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11'), '2026-12')
    expect(usualMonth(seen.list)).toBeNull()
    expect(noUsualWords(seen.missing, seen.dropped, seen.off)).toBe(
      'Считать не по чему: за прошлые 6 месяцев учитываемых записей нет (не учитываются: июнь 2026 — ноябрь 2026).',
    )
  })

  it('трата без курса в отмеченном месяце курса не просит', () => {
    const dollars = { ...spent('11', 5000), money: { amount: 5000, currency: 'USD' } }
    expect(observations(data([...list, dollars]), '2026-12').missing).toHaveLength(1)
    expect(observations(withOff([...list, dollars], '2026-11'), '2026-12').missing).toEqual([])
  })

  it('«вышло за обычное» — без отмеченных; не хватило трёх — молчит и называет их', () => {
    expect(overUsual(data(list), '2026-12').over[0]).toMatchObject({ usual: 2015000, months: 6 })
    const report = overUsual(withOff(list, '2026-10', '2026-11'), '2026-12')
    expect(report.over).toMatchObject([{ now: 4000000, usual: 3000000, delta: 1000000, months: 4, seen: 4 }])
    expect(report.off).toEqual(['2026-10', '2026-11'])
    const few = overUsual(withOff(list, '2026-08', '2026-09', '2026-10', '2026-11'), '2026-12')
    expect(few).toMatchObject({ months: 2, over: [], off: ['2026-08', '2026-09', '2026-10', '2026-11'] })
  })

  it('рост — и в целом, и по категориям — без отмеченных', () => {
    const growth = (from: MonthData) => growthOf(observations(from, '2026-12', { count: GROWTH_MONTHS }).list)
    const year = [...['03', '04', '05', '06'].map((month) => spent(month, 1000000)), ...['07', '08', '09'].map((month) => spent(month, 2000000)), spent('10', 2000000), spent('11', 10000)]
    expect(growth(withOff(year, '2026-11'))).toMatchObject({ early: 1000000, late: 2000000, earlyCount: 4, lateCount: 4 })
    expect(growthByCategory(withOff(year, '2026-11'), '2026-12')).toMatchObject({
      months: 8,
      rows: [{ categoryId: 'food', early: 1000000, late: 2000000 }],
    })
    expect(growthByCategory(data(year), '2026-12').rows[0]?.late).toBe(1502500)
  })

  it('итог за квартал: отмечен один месяц — идёт как раньше, все три — нет', () => {
    const quarter = total(9000000, '2026-07-01', '2026-09-30')
    const plain = observations(data([quarter]), '2026-12').list
    expect(plain).toHaveLength(1)
    expect(observations(withOff([quarter], '2026-08'), '2026-12').list).toEqual(plain)
    const gone = observations(withOff([quarter], '2026-07', '2026-08', '2026-09'), '2026-12', { count: GROWTH_MONTHS })
    expect(gone.list).toEqual([])
    expect(gone.off).toEqual(['2026-07', '2026-08', '2026-09'])
  })

  it('владеет он по большинству дней: край в соседнем месяце отметки не ждёт (Р-20)', () => {
    const august = total(3000000, '2026-08-01', '2026-09-02')
    expect(observations(withOff([august], '2026-08'), '2026-12').list).toEqual([])
    expect(observations(withOff([august], '2026-09'), '2026-12').list).toHaveLength(1)
  })

  it('короткий итог внутри отмеченного месяца не идёт; через границу с учитываемым — идёт', () => {
    expect(observations(withOff([total(500000, '2026-11-03', '2026-11-09')], '2026-11'), '2026-12').list).toEqual([])
    expect(observations(withOff([total(500000, '2026-10-28', '2026-11-04')], '2026-11'), '2026-12').list).toHaveLength(1)
  })

  it('взамен неучтённого итога старший не берётся, а месяц за окном операций назван', () => {
    const months = ['01', '02', '03', '04', '05', '06', '07']
    const table = months.map((month) => total(1000000, `2026-${month}-01`, `2026-${month}-28`))
    const seen = observations(withOff(table, '2026-03'), '2026-12')
    expect(seen.list.map((each) => each.end)).toEqual(['2026-02-28', '2026-04-28', '2026-05-28', '2026-06-28', '2026-07-28'])
    expect(seen.off).toEqual(['2026-03'])
  })

  it('столбик отмеченного месяца помечен, и сумма его прежняя', () => {
    const bars = monthlyExpenses(withOff(list, '2026-11', '2026-04'), '2026-12', 9)
    expect(bars.filter((each) => each.off)).toEqual([
      { month: '2026-04', amount: 0, off: true },
      { month: '2026-11', amount: 30000, off: true },
    ])
    expect(bars.map((each) => barTitle(each, String)).slice(-2)).toEqual([
      'ноябрь 2026: 30000 — месяц не учитывается',
      'декабрь 2026: 4000000',
    ])
  })

  it('без отметок — и с отметкой вне окна — числа те же', () => {
    const all = (from: MonthData) => [
      observations(from, '2026-12'),
      overUsual(from, '2026-12'),
      growthByCategory(from, '2026-12'),
      monthlyExpenses(from, '2026-12', 12),
    ]
    expect(all(withOff(list))).toEqual(all(data(list)))
    expect(all(withOff(list, '2025-10'))).toEqual(all(data(list)))
  })

  it('отчёт самого месяца от отметки не меняется: записанное видно', () => {
    expect(monthReport(withOff(list, '2026-11'), '2026-11')).toEqual(monthReport(data(list), '2026-11'))
  })
})

describe('вышло за обычное (Р-07)', () => {
  it('месяц, которым владеет период, прошлым месяцем не считается: категорий у периода нет', () => {
    const covered = [
      entry({ kind: 'expense', amount: 10000000, period: { from: '2026-08-02', to: '2026-09-01' } }),
      entry({ kind: 'expense', amount: 5600000, date: '2026-08-18', categoryId: 'tech' }),
      entry({ kind: 'expense', amount: 300000, date: '2026-09-05', categoryId: 'food' }),
    ]
    expect(overUsual(data(covered), '2026-09').months).toBe(0)
  })

  // Три прошлых месяца — порог `OVER_USUAL_MIN`. «Еда» и «Транспорт» есть
  // во всех трёх, «Техника» — только в одном: разовая трата.
  const list = [
    entry({ kind: 'expense', amount: 100000, date: '2026-06-10', categoryId: 'food' }),
    entry({ kind: 'expense', amount: 100000, date: '2026-07-10', categoryId: 'food' }),
    entry({ kind: 'expense', amount: 100000, date: '2026-08-10', categoryId: 'food' }),
    entry({ kind: 'expense', amount: 50000, date: '2026-06-11', categoryId: 'ride' }),
    entry({ kind: 'expense', amount: 50000, date: '2026-07-11', categoryId: 'ride' }),
    entry({ kind: 'expense', amount: 50000, date: '2026-08-11', categoryId: 'ride' }),
    entry({ kind: 'expense', amount: 5625000, date: '2026-06-20', categoryId: 'tech' }),
    entry({ kind: 'expense', amount: 400000, date: '2026-09-10', categoryId: 'food' }),
    entry({ kind: 'expense', amount: 50000, date: '2026-09-11', categoryId: 'ride' }),
  ]

  it('наибольшее отклонение — первым, и оно знает своё основание', () => {
    const report = overUsual(data(list), '2026-09')
    expect(report.over[0]?.categoryId).toBe('food')
    expect(report.over[0]?.now).toBe(400000)
    expect(report.over[0]?.usual).toBe(100000)
    expect(report.over[0]?.delta).toBe(300000)
    expect(report.over[0]?.months).toBe(3)
    expect(report.over[0]?.seen).toBe(3)
  })

  it('категория, совпавшая с обычной, в список не идёт', () => {
    expect(overUsual(data(list), '2026-09').over.some((each) => each.categoryId === 'ride')).toBe(false)
  })

  // Разовая трата, размазанная по прошлым месяцам, даёт верную арифметику
  // без смысла: «обычно 18 750» — о трате, которой обычно нет вовсе (Р-21).
  it('категория, встречавшаяся реже половины месяцев, отклонением не становится', () => {
    const report = overUsual(data(list), '2026-09')
    expect(report.over.some((each) => each.categoryId === 'tech')).toBe(false)
    expect(report.rare).toBe(1)
  })

  it('появившееся впервые не прячется, но и «обычно 0» не выдумывает', () => {
    const fresh = [...list, entry({ kind: 'expense', amount: 2000000, date: '2026-09-12', categoryId: 'vet' })]
    const report = overUsual(data(fresh), '2026-09')
    expect(report.fresh).toEqual([{ categoryId: 'vet', now: 2000000 }])
    expect(report.over.some((each) => each.categoryId === 'vet')).toBe(false)
  })

  it('прошлых месяцев меньше порога — блок молчит и называет, сколько их', () => {
    expect(OVER_USUAL_MIN).toBe(3)
    const thin = list.filter((each) => !each.date?.startsWith('2026-06'))
    const report = overUsual(data(thin), '2026-09')
    expect(report.months).toBe(2)
    expect(report.over).toEqual([])
    expect(report.fresh).toEqual([])
  })

  it('прошлого нет — сравнивать не с чем', () => {
    const only = list.filter((each) => each.date?.startsWith('2026-09'))
    expect(overUsual(data(only), '2026-09').months).toBe(0)
  })

  it('расход без категории не прячется', () => {
    const noCategory = [
      entry({ kind: 'expense', amount: 100000, date: '2026-06-10' }),
      entry({ kind: 'expense', amount: 100000, date: '2026-07-10' }),
      entry({ kind: 'expense', amount: 100000, date: '2026-08-10' }),
      entry({ kind: 'expense', amount: 900000, date: '2026-09-10' }),
    ]
    const report = overUsual(data(noCategory), '2026-09')
    expect(report.over[0]?.categoryId).toBeNull()
    expect(report.over[0]?.delta).toBe(800000)
  })
})

describe('норма сбережений читается (Р-23)', () => {
  function report(income: number, expense: number) {
    return monthReport(
      data([
        entry({ kind: 'income', amount: income, date: '2026-09-05' }),
        entry({ kind: 'expense', amount: expense, date: '2026-09-10' }),
      ]),
      '2026-09',
    )
  }

  it('обычный месяц называется долей дохода', () => {
    expect(savingsRate(report(10000000, 8000000))).toEqual({ kind: 'share', share: 0.2 })
  })

  it('расход больше дохода, но в пределах — всё ещё доля', () => {
    expect(SAVINGS_TIMES_LIMIT).toBe(2)
    expect(savingsRate(report(10000000, 20000000))).toEqual({ kind: 'share', share: -1 })
  })

  // «−1016% дохода» — число честное и нечитаемое: доля от неполного дохода
  // говорит о данных, а не о человеке.
  it('расход больше дохода в разы — кратность и сумма вместо сотен процентов', () => {
    const rate = savingsRate(report(1000000, 11000000))
    expect(rate.kind).toBe('times')
    if (rate.kind !== 'times') throw new Error('ожидалась кратность')
    expect(Math.round(rate.times)).toBe(11)
    expect(rate.short).toBe(10000000)
  })

  it('дохода нет — доли нет, и это не ноль', () => {
    const none = monthReport(data([entry({ kind: 'expense', amount: 500000, date: '2026-09-10' })]), '2026-09')
    expect(savingsRate(none)).toEqual({ kind: 'none' })
  })
})

describe('«Отложено» предварительно (Р-62)', () => {
  const blue: Account = {
    id: 'a1',
    updatedAt: AT,
    name: 'Синий банк',
    currency: 'RUB',
    kind: 'savings',
    loadedThrough: '2026-10-10',
    order: 0,
  }
  const yellow: Account = { ...blue, id: 'a2', name: 'Жёлтый банк', loadedThrough: '2026-10-03', pausedSince: '2026-10-03' }

  it('месяц кончился и записан целиком — число окончательное', () => {
    expect(provisional(monthShare('2026-09', '2026-10-12', '2026-10-10'), null, [])).toEqual([])
  })

  it('месяц ещё идёт — предварительно, даже если всё загружено', () => {
    expect(provisional(monthShare('2026-10', '2026-10-12', '2026-10-12'), null, [])).toEqual(['месяц ещё идёт'])
  })

  it('выписки отстали — названы день и счёт', () => {
    const recorded = { day: '2026-10-10', account: blue }
    const reasons = provisional(monthShare('2026-10', '2026-10-12', '2026-10-10'), recorded, [])
    expect(reasons).toContain('записи доведены по 10.10.2026 — по счёту «Синий банк»')
  })

  // Остальные счета дошли до конца сентября, а счёта на паузе в нём не хватает.
  it('счёт на паузе делает предварительным и кончившийся месяц', () => {
    const reasons = provisional(monthShare('2026-09', '2026-10-12', '2026-10-10'), null, [{ ...yellow, pausedSince: '2026-09-20' }])
    expect(reasons).toEqual(['без счёта «Жёлтый банк» — он на паузе с 20.09.2026'])
  })

  it('месяц не начался — так и сказано', () => {
    expect(provisional(monthShare('2026-11', '2026-10-12'), null, [])).toEqual(['месяц ещё не начался'])
  })
})

describe('месяц, который ещё идёт (Р-22, Р-24)', () => {
  it('прошедший месяц считается полным: сравнивать его можно целиком', () => {
    expect(monthShare('2026-08', '2026-09-22')).toBeNull()
  })

  it('текущий месяц знает, сколько его дней прошло', () => {
    expect(monthShare('2026-09', '2026-09-22')).toEqual({ passed: 22, elapsed: 22, total: 30, going: true })
  })

  // Тридцатого сентября прошли все тридцать дней, считая сегодняшний, но
  // месяц ещё идёт: экран говорил «Месяц кончился» (Журнал 01.10.2026).
  it('в последний день месяц ещё идёт, хотя прошли все его дни', () => {
    expect(monthShare('2026-09', '2026-09-30')).toEqual({ passed: 30, elapsed: 30, total: 30, going: true })
    expect(monthShare('2026-09', '2026-09-30', '2026-09-10')).toEqual({
      passed: 10,
      elapsed: 30,
      total: 30,
      going: true,
    })
  })

  it('кончившийся месяц с неполными записями — уже не идёт', () => {
    expect(monthShare('2026-09', '2026-10-01', '2026-09-10')).toEqual({
      passed: 10,
      elapsed: 30,
      total: 30,
      going: false,
    })
  })

  it('месяц, который ещё не начался, прожитых дней не имеет', () => {
    expect(monthShare('2026-10', '2026-09-22')).toEqual({ passed: 0, elapsed: 0, total: 31, going: false })
  })

  // Календарь говорит «прошло 22», выписки доведены до 18-го. Считать надо
  // по записанному: иначе четыре дня, которых в базе нет, идут днями
  // без трат и занижают расход (Р-24).
  it('записанный срок отличается от прожитого, и оба числа известны', () => {
    expect(monthShare('2026-09', '2026-09-22', '2026-09-18')).toEqual({
      passed: 18,
      elapsed: 22,
      total: 30,
      going: true,
    })
  })

  it('записи доведены дальше этого месяца — месяц записан целиком', () => {
    expect(monthShare('2026-09', '2026-09-22', '2026-10-05')).toEqual({
      passed: 22,
      elapsed: 22,
      total: 30,
      going: true,
    })
  })

  it('записей за месяц нет вовсе — записано ноль дней, а не все', () => {
    expect(monthShare('2026-09', '2026-09-22', '2026-07-30')).toEqual({
      passed: 0,
      elapsed: 22,
      total: 30,
      going: true,
    })
  })

  // Прошедший месяц, у которого записи обрываются на середине, полным
  // не считается: сравнивать его с обычным целиком нельзя.
  it('прошедший месяц с оборванными записями остаётся неполным', () => {
    expect(monthShare('2026-08', '2026-09-22', '2026-08-18')).toEqual({
      passed: 18,
      elapsed: 31,
      total: 31,
      going: false,
    })
  })

  // Первая версия Р-24 резала только обычное и давала «за 1 день месяца —
  // 44 090 ₽» при расходе за весь месяц: стороны мерили разные сроки.
  it('расход для сравнения берётся за тот же срок, что и урезанное обычное', () => {
    const list = [
      entry({ kind: 'expense', amount: 100000, date: '2026-09-05', categoryId: 'food' }),
      entry({ kind: 'expense', amount: 500000, date: '2026-09-20', categoryId: 'food' }),
    ]
    const report = monthReport(data(list), '2026-09', '2026-09-22', '2026-09-10')
    expect(report.usualExpense.amount).toBe(600000)
    expect(report.spanExpense.amount).toBe(100000)
  })

  it('месяц записан целиком — сравнивается он же весь', () => {
    const list = [entry({ kind: 'expense', amount: 100000, date: '2026-09-05', categoryId: 'food' })]
    const report = monthReport(data(list), '2026-09', '2026-09-22', '2026-09-22')
    expect(report.spanExpense.amount).toBe(report.usualExpense.amount)
  })

  it('по категориям этот месяц тоже берётся за записанный срок', () => {
    const list = [
      entry({ kind: 'expense', amount: 100000, date: '2026-06-10', categoryId: 'food' }),
      entry({ kind: 'expense', amount: 100000, date: '2026-07-10', categoryId: 'food' }),
      entry({ kind: 'expense', amount: 100000, date: '2026-08-10', categoryId: 'food' }),
      entry({ kind: 'expense', amount: 900000, date: '2026-09-20', categoryId: 'food' }),
    ]
    const report = overUsual(data(list), '2026-09', { today: '2026-09-22', through: '2026-09-10' })
    expect(report.over[0]?.now).toBe(0)
  })

  it('итог периода урезается до записанного срока, а не достраивается до месяца', () => {
    expect(toDate(3000000, { passed: 15, elapsed: 22, total: 30, going: true })).toBe(1500000)
    expect(toDate(3000000, null)).toBe(3000000)
  })

  // Двадцатого числа любая категория «ниже обычного», и список отклонений
  // говорит о календаре, а не о тратах.
  it('отклонение по категории считается от обычного к этому дню', () => {
    const list = ['06', '07', '08'].flatMap((month) => [
      entry({ kind: 'expense', amount: 1000000, date: `2026-${month}-10`, categoryId: 'food' }),
      entry({ kind: 'expense', amount: 2000000, date: `2026-${month}-20`, categoryId: 'food' }),
    ])
    list.push(entry({ kind: 'expense', amount: 1000000, date: '2026-09-05', categoryId: 'food' }))
    const whole = overUsual(data(list), '2026-09')
    expect(whole.over[0]?.usual).toBe(3000000)
    expect(whole.over[0]?.delta).toBe(-2000000)

    // К пятнадцатому обычно потрачен миллион — не половина трёх, — и такая же
    // трата отклонением не считается вовсе.
    const half = overUsual(data(list), '2026-09', { today: '2026-09-15' })
    expect(half.running).toEqual({ passed: 15, elapsed: 15, total: 30, going: true })
    expect(half.over).toEqual([])
  })

  it('отчёт месяца говорит, идёт ли месяц, только когда его спросили о дне', () => {
    const list = [entry({ kind: 'expense', amount: 100000, date: '2026-09-05' })]
    expect(monthReport(data(list), '2026-09').running).toBeNull()
    expect(monthReport(data(list), '2026-09', '2026-09-22').running).toEqual({
      passed: 22,
      elapsed: 22,
      total: 30,
      going: true,
    })
  })
})

describe('обычно к этому дню — по датам прошлых месяцев (Р-76)', () => {
  const RENT = 3500000
  /** Один и тот же платёж в этот день каждого из месяцев. */
  const monthly = (months: string[], day: string, amount: number, categoryId = 'home') =>
    months.map((month) => entry({ kind: 'expense', amount, date: `${month}-${day}`, categoryId }))
  const PAST = ['2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08']
  const period = (amount: number, from: string, to: string) => entry({ kind: 'expense', amount, period: { from, to } })
  const show = (amount: number) => String(amount)

  /** «Обычно» так, как его берёт экран: отчёт месяца и наблюдения с его сроком. */
  function onDay(entries: Entry[], month: string, today: string, through?: string) {
    const report = monthReport(data(entries), month, today, through)
    const seen = observations(data(entries), month, { running: report.running })
    const usual = usualMonth(seen.list, seen.missing)
    return { report, usual, against: usual && againstUsual(report, usual) }
  }

  it('квартплата второго числа: первого её не ждут, со второго она вся', () => {
    const list = monthly(PAST, '02', RENT)
    const usual = (today: string) => onDay(list, '2026-09', today).usual
    expect(usual('2026-09-01')?.span).toBe(0)
    for (const day of ['02', '05', '30']) expect(usual(`2026-09-${day}`)?.span).toBe(RENT)
    // Сам обычный месяц от дня не зависит.
    expect(usual('2026-09-01')?.monthly).toBe(RENT)
  })

  it('заплатил как всегда — «ровно как обычно», а не «больше на 29 166,67»', () => {
    const { against } = onDay([...monthly(PAST, '02', RENT), ...monthly(['2026-09'], '02', RENT)], '2026-09', '2026-09-05')
    expect(against).toEqual({ now: RENT, usual: RENT, delta: 0 })
    expect(deltaWords(0, show)).toBe('ровно как обычно')
    expect(deltaWords(0, show, 'обычного')).toBe('ровно как обычно')
    expect(deltaWords(5, show)).toBe('больше на 5')
    expect(deltaWords(-5, show, 'обычного')).toBe('меньше обычного на 5')
  })

  it('платёж 28-го двадцатого числа не ждут', () => {
    const list = [...monthly(PAST, '28', RENT), ...monthly([...PAST, '2026-09'], '10', 100000, 'food')]
    expect(onDay(list, '2026-09', '2026-09-20').against).toEqual({ now: 100000, usual: 100000, delta: 0 })
    expect(onDay(list, '2026-09', '2026-09-28').against?.usual).toBe(RENT + 100000)
  })

  // Февраль кончается 28-го, а плата в январе бывает и 31-го.
  it('последний день месяца — прошлые целиком, и число равно обычному месяцу', () => {
    const list = [...monthly(['2025-12', '2026-01'], '31', RENT), ...monthly(['2026-02'], '10', 100000)]
    expect(onDay(list, '2026-02', '2026-02-27').usual?.span).toBe(0)
    const last = onDay(list, '2026-02', '2026-02-28')
    expect(last.report.running?.passed).toBe(28)
    expect(last.usual?.span).toBe(RENT)
    expect(last.usual?.span).toBe(last.usual?.monthly)
  })

  it('прошлый месяц короче этого дня берётся весь', () => {
    const list = [...monthly(['2026-02'], '28', RENT), ...monthly(['2026-01'], '31', RENT)]
    // К тридцатому марта: февральский платёж вошёл, январский 31-го — ещё нет.
    expect(onDay(list, '2026-03', '2026-03-30').usual?.span).toBe(RENT / 2)
  })

  it('прошедший месяц с неполной выпиской сравнивается к её последнему дню', () => {
    const list = [...monthly(PAST, '18', RENT), ...monthly(PAST, '19', 700000), ...monthly(['2026-09'], '18', RENT)]
    expect(onDay(list, '2026-09', '2026-10-05', '2026-09-18').against).toEqual({ now: RENT, usual: RENT, delta: 0 })
  })

  it('одни итоги периодов — доля по дням, как раньше', () => {
    const { usual } = onDay([period(3000000, '2026-07-01', '2026-07-30')], '2026-09', '2026-09-15')
    expect(usual?.monthly).toBe(3044000)
    expect(usual?.span).toBe(1522000)
    if (!usual) throw new Error('ожидался обычный месяц')
    expect(spanBasis(usual)).toBe('по дням — у 1 периода')
  })

  it('месяцы — по датам, периоды — по дням, и в основании сказано и то и другое', () => {
    const list = [...monthly(['2026-08'], '02', 1000000), ...monthly(['2026-08'], '20', 500000), period(3000000, '2026-06-01', '2026-06-30')]
    const { usual } = onDay(list, '2026-09', '2026-09-15')
    expect(usual?.monthly).toBe((1500000 + 3044000) / 2)
    expect(usual?.span).toBe((1000000 + 1522000) / 2)
    if (!usual) throw new Error('ожидался обычный месяц')
    expect(spanBasis(usual)).toBe('по датам прошлых месяцев и по дням — у 1 периода')
    expect(spanBasis({ ...usual, periods: 0 })).toBe('по датам прошлых месяцев')
  })

  it('округление одно — в конце, а не у каждого наблюдения', () => {
    // Треть копейки у каждого из трёх: по отдельности они округлились бы до нуля.
    const thirds: Observation[] = [1, 1, 1].map((amount) => ({
      kind: 'period',
      label: '',
      end: '2026-07-30',
      monthly: amount,
      span: toDate(amount, { passed: 10, elapsed: 10, total: 30, going: true }),
    }))
    expect(usualMonth([...thirds, { kind: 'month', label: '2026-08', end: '2026-08-31', monthly: 1, span: 1 }])?.span).toBe(1)
  })

  it('редкая регулярная не возвращается и к этому дню', () => {
    const osago = { ...entry({ kind: 'expense', amount: 1200000, date: '2026-08-03', categoryId: 'car' }), recurringId: 'r-osago' }
    const running = monthShare('2026-09', '2026-09-05')
    const seen = observations(data([...monthly(PAST, '02', RENT), osago]), '2026-09', { without: new Set(['r-osago']), running })
    expect(usualMonth(seen.list)?.span).toBe(RENT)
  })

  it('записанных дней нет — сравнивать нечего', () => {
    const list = [...monthly(PAST, '02', RENT), ...monthly(['2026-09'], '02', RENT)]
    expect(onDay(list, '2026-09', '2026-09-05', '2026-08-31').against).toBeNull()
  })

  describe('по категориям', () => {
    const past = [...monthly(PAST, '02', RENT), ...monthly(PAST, '28', 200000, 'phone'), ...monthly(['2026-08'], '03', 900000, 'tech')]

    it('квартплата в срок отклонением не становится', () => {
      const list = [...past, ...monthly(['2026-09'], '02', RENT)]
      expect(overUsual(data(list), '2026-09', { today: '2026-09-05' }).over).toEqual([])
    })

    it('к этому дню обычно ничего, а трата уже есть — «обычно 0», а не «новое»', () => {
      const list = [...past, ...monthly(['2026-09'], '02', RENT), ...monthly(['2026-09'], '04', 200000, 'phone')]
      const report = overUsual(data(list), '2026-09', { today: '2026-09-05' })
      expect(report.over).toEqual([{ categoryId: 'phone', now: 200000, usual: 0, delta: 200000, months: 6, seen: 6 }])
      expect(report.fresh).toEqual([])
      expect(spanWords(0, report.running)).toBe(' к этому дню')
      expect(spanWords(RENT, report.running)).toBe(' за такой же срок')
      expect(spanWords(RENT, null)).toBe('')
    })

    it('порог «реже половины месяцев» — по целым месяцам', () => {
      const report = overUsual(data([...past, ...monthly(['2026-09'], '02', RENT)]), '2026-09', { today: '2026-09-01' })
      expect(report.rare).toBe(1)
    })

    it('последний день — обычное по категории целиком', () => {
      const report = overUsual(data(past), '2026-09', { today: '2026-09-30' })
      expect(report.over.map((each) => [each.categoryId, each.usual])).toEqual([['home', RENT], ['phone', 200000]])
    })
  })
})

describe('рост обычного месяца (Р-28)', () => {
  function seen(monthly: number[]): Observation[] {
    return monthly.map((amount, at) => ({
      kind: 'month' as const,
      label: `2026-${String(at + 1).padStart(2, '0')}`,
      end: `2026-${String(at + 1).padStart(2, '0')}-28`,
      monthly: amount,
      span: amount,
    }))
  }

  it('поздняя половина против ранней, обе названы числом', () => {
    const growth = growthOf(seen([100000, 100000, 120000, 120000]))
    expect(growth?.early).toBe(100000)
    expect(growth?.late).toBe(120000)
    expect(growth?.delta).toBe(20000)
    expect(growth?.share).toBeCloseTo(0.2)
    expect(growth?.earlyCount).toBe(2)
    expect(growth?.lateCount).toBe(2)
  })

  it('наблюдений меньше порога — роста нет, а не ноль', () => {
    expect(GROWTH_MIN).toBe(4)
    expect(growthOf(seen([100000, 100000, 120000]))).toBeNull()
  })

  // Среднее наблюдение попало бы в одну из половин и перекосило обе.
  it('при нечётном числе среднее выбрасывается, и это названо', () => {
    const growth = growthOf(seen([100000, 100000, 999999, 120000, 120000]))
    expect(growth?.early).toBe(100000)
    expect(growth?.late).toBe(120000)
    expect(growth?.dropped).toBe(1)
  })

  it('стало дешевле — рост отрицательный, а не спрятан', () => {
    const growth = growthOf(seen([200000, 200000, 100000, 100000]))
    expect(growth?.delta).toBe(-100000)
    expect(growth?.share).toBeCloseTo(-0.5)
  })

  it('ранняя половина нулевая — доли нет, делить не на что', () => {
    const growth = growthOf(seen([0, 0, 100000, 100000]))
    expect(growth?.share).toBeNull()
    expect(growth?.delta).toBe(100000)
  })

  // Наблюдения приходят вперемешку: месяцы отдельно, периоды отдельно.
  it('наблюдения выстраиваются по дате конца, а не по порядку в списке', () => {
    const mixed: Observation[] = [
      { kind: 'period', label: 'поздний', end: '2026-08-31', monthly: 120000, span: 120000 },
      { kind: 'month', label: '2026-01', end: '2026-01-31', monthly: 100000, span: 100000 },
      { kind: 'period', label: 'ранний', end: '2026-02-28', monthly: 100000, span: 100000 },
      { kind: 'month', label: '2026-07', end: '2026-07-31', monthly: 120000, span: 120000 },
    ]
    const growth = growthOf(mixed)
    expect(growth?.early).toBe(100000)
    expect(growth?.late).toBe(120000)
  })

  it('половины называются месяцами, а не числом наблюдений', () => {
    const growth = growthOf(seen([100000, 100000, 120000, 120000]))
    expect(growth?.earlyLabel).toContain('январь')
    expect(growth?.lateLabel).toContain('апрель')
  })
})

describe('рост по категориям (Р-28)', () => {
  /** Четыре месяца: еда дорожает, транспорт дешевеет. */
  const list = [
    entry({ kind: 'expense', amount: 100000, date: '2026-05-10', categoryId: 'food' }),
    entry({ kind: 'expense', amount: 100000, date: '2026-06-10', categoryId: 'food' }),
    entry({ kind: 'expense', amount: 150000, date: '2026-07-10', categoryId: 'food' }),
    entry({ kind: 'expense', amount: 150000, date: '2026-08-10', categoryId: 'food' }),
    entry({ kind: 'expense', amount: 80000, date: '2026-05-11', categoryId: 'ride' }),
    entry({ kind: 'expense', amount: 80000, date: '2026-06-11', categoryId: 'ride' }),
    entry({ kind: 'expense', amount: 40000, date: '2026-07-11', categoryId: 'ride' }),
    entry({ kind: 'expense', amount: 40000, date: '2026-08-11', categoryId: 'ride' }),
  ]

  it('подорожавшее и подешевевшее считаются обе стороны', () => {
    const { rows, months } = growthByCategory(data(list), '2026-09')
    expect(months).toBe(4)
    const food = rows.find((each) => each.categoryId === 'food')
    const ride = rows.find((each) => each.categoryId === 'ride')
    expect(food?.early).toBe(100000)
    expect(food?.late).toBe(150000)
    expect(food?.share).toBeCloseTo(0.5)
    expect(ride?.delta).toBe(-40000)
  })

  // «Появилась» и «подорожала» — разные вещи, и деление на ноль второй
  // из них не заменяет.
  it('категория, которой нет в одной из половин, в рост не идёт', () => {
    const fresh = [...list, entry({ kind: 'expense', amount: 500000, date: '2026-08-12', categoryId: 'vet' })]
    const { rows } = growthByCategory(data(fresh), '2026-09')
    expect(rows.some((each) => each.categoryId === 'vet')).toBe(false)
  })

  // Обратный случай: была раньше, пропала теперь. Делить нечего,
  // и «перестал тратить» — не «подешевело».
  it('категория, пропавшая в поздней половине, в рост не идёт', () => {
    const gone = [...list, entry({ kind: 'expense', amount: 500000, date: '2026-05-12', categoryId: 'gym' })]
    const { rows } = growthByCategory(data(gone), '2026-09')
    expect(rows.some((each) => each.categoryId === 'gym')).toBe(false)
  })

  it('месяцев меньше порога — строк нет, и число месяцев названо', () => {
    const thin = list.filter((each) => !each.date?.startsWith('2026-05'))
    const { rows, months } = growthByCategory(data(thin), '2026-09')
    expect(rows).toEqual([])
    expect(months).toBe(3)
  })

  // Итоги прежней таблицы по категориям не разложены, и месяц, которым
  // владеет период, своих чисел не имеет (Р-20).
  it('месяц, которым владеет период, месяцем для роста не считается', () => {
    const covered = [
      ...list,
      entry({ kind: 'expense', amount: 900000, period: { from: '2026-08-01', to: '2026-09-01' } }),
    ]
    expect(growthByCategory(data(covered), '2026-09').months).toBe(3)
  })

  it('платежи по редким шаблонам в рост по категориям не идут', () => {
    const withRare = [
      ...list,
      entry({ kind: 'expense', amount: 1200000, date: '2026-08-15', categoryId: 'food', recurringId: 'r1' }),
    ]
    const { rows } = growthByCategory(data(withRare), '2026-09', { without: new Set(['r1']) })
    expect(rows.find((each) => each.categoryId === 'food')?.late).toBe(150000)
  })
})

describe('столбики по месяцам', () => {
  it('идут от старых к новым и считают весь расход месяца', () => {
    const list = [
      entry({ kind: 'expense', amount: 100000, date: '2026-08-10' }),
      entry({ kind: 'expense', amount: 200000, date: '2026-09-10' }),
    ]
    expect(monthlyExpenses(data(list), '2026-09', 3)).toEqual([
      { month: '2026-07', amount: 0 },
      { month: '2026-08', amount: 100000 },
      { month: '2026-09', amount: 200000 },
    ])
  })
})

describe('период владеет месяцем по большинству дней (Р-20)', () => {
  const edge = [
    // Последний период прежней таблицы кончается первым сентября:
    // в сентябрь он заходит одним днём из тридцати.
    entry({ kind: 'expense', amount: 4155900, period: { from: '2026-08-01', to: '2026-09-01' } }),
    entry({ kind: 'expense', amount: 4409016, date: '2026-09-10', categoryId: 'food' }),
    entry({ kind: 'income', amount: 395200, date: '2026-09-02' }),
  ]

  it('край периода месяц не забирает: отложенное считается', () => {
    const report = monthReport(data(edge), '2026-09')
    expect(report.savedProblem).toBeNull()
    expect(report.saved).toBe(395200 - 4409016)
  })

  it('и сколько дней всё-таки задето — названо числом', () => {
    const report = monthReport(data(edge), '2026-09')
    expect(report.coveredDays).toBe(1)
    expect(report.monthDays).toBe(30)
  })

  it('август тот же период забирает целиком', () => {
    const report = monthReport(data(edge), '2026-08')
    expect(report.coveredDays).toBe(31)
    expect(report.savedProblem).toBe('covered')
  })

  it('ровно половина месяца — ещё не большинство', () => {
    const half = [entry({ kind: 'expense', amount: 100, period: { from: '2026-09-01', to: '2026-09-15' } })]
    expect(monthReport(data(half), '2026-09').coveredDays).toBe(15)
    expect(monthReport(data(half), '2026-09').savedProblem).not.toBe('covered')
  })

  it('на день больше половины — уже большинство', () => {
    const most = [entry({ kind: 'expense', amount: 100, period: { from: '2026-09-01', to: '2026-09-16' } })]
    expect(monthReport(data(most), '2026-09').savedProblem).toBe('covered')
  })

  it('два периода, задевающие одни и те же дни, дважды их не считают', () => {
    const both = [
      entry({ kind: 'expense', amount: 100, period: { from: '2026-09-01', to: '2026-09-10' } }),
      entry({ kind: 'expense', amount: 200, period: { from: '2026-09-01', to: '2026-09-10' }, special: true }),
    ]
    expect(monthReport(data(both), '2026-09').coveredDays).toBe(10)
  })

  it('итог по доходу расход месяца не прячет', () => {
    const income = [entry({ kind: 'income', amount: 100, period: { from: '2026-09-01', to: '2026-09-30' } })]
    expect(monthReport(data(income), '2026-09').coveredDays).toBe(0)
  })
})

describe('дни месяца под итогами периодов (Р-20)', () => {
  const total = (from: string, to: string) => entry({ kind: 'expense', amount: 100, period: { from, to } })
  /** Все три ответа о накрытых днях разом: они обязаны сходиться. */
  const covered = (month: string, ...totals: Entry[]) => ({
    days: daysCoveredBy(totals, month),
    spans: coveredSpans(totals, month),
    owns: ownsMonth(totals, month),
  })

  it.each([
    ['внутри месяца', '2026-09-05', '2026-09-08', 4, '2026-09-05', '2026-09-08', false],
    ['один день', '2026-09-05', '2026-09-05', 1, '2026-09-05', '2026-09-05', false],
    ['ровно месяц', '2026-09-01', '2026-09-30', 30, '2026-09-01', '2026-09-30', true],
    ['заходит с начала', '2026-08-20', '2026-09-03', 3, '2026-09-01', '2026-09-03', false],
    ['заходит с конца', '2026-09-11', '2026-10-05', 20, '2026-09-11', '2026-09-30', true],
    ['накрывает целиком', '2026-07-15', '2026-11-15', 30, '2026-09-01', '2026-09-30', true],
  ])('период %s', (_, from, to, days, first, last, owns) => {
    expect(covered('2026-09', total(from, to))).toEqual({ days, spans: [{ from: first, to: last }], owns })
  })

  it.each([
    ['давно до', '2026-05-01', '2026-06-30'],
    ['сильно после', '2026-11-01', '2026-12-31'],
    ['встык до', '2026-08-01', '2026-08-31'],
    ['встык после', '2026-10-01', '2026-10-31'],
  ])('период мимо месяца, %s — дней нет', (_, from, to) => {
    expect(covered('2026-09', total(from, to))).toEqual({ days: 0, spans: [], owns: false })
  })

  it('два периода внахлёст — объединение, порознь — два отрезка', () => {
    expect(covered('2026-09', total('2026-09-08', '2026-09-20'), total('2026-08-25', '2026-09-10'))).toEqual({
      days: 20,
      spans: [{ from: '2026-09-01', to: '2026-09-20' }],
      owns: true,
    })
    expect(covered('2026-09', total('2026-09-29', '2026-10-10'), total('2026-08-25', '2026-09-02'))).toEqual({
      days: 4,
      spans: [
        { from: '2026-09-01', to: '2026-09-02' },
        { from: '2026-09-29', to: '2026-09-30' },
      ],
      owns: false,
    })
  })

  it('февраль високосного года — двадцать девять дней, обычного — двадцать восемь', () => {
    const long = total('2027-12-01', '2028-04-30')
    expect(covered('2028-02', long)).toEqual({ days: 29, spans: [{ from: '2028-02-01', to: '2028-02-29' }], owns: true })
    expect(daysCoveredBy([total('2025-12-01', '2026-04-30')], '2026-02')).toBe(28)
  })

  it.each(['0202-12-01', '1026-12-01'])('опечатка в годе, с %s, — тот же ответ, что с 2020 года', (from) => {
    for (const month of ['2026-08', '2026-09', '2026-10']) {
      expect(covered(month, total(from, '2026-09-20'))).toEqual(covered(month, total('2020-12-01', '2026-09-20')))
    }
    expect(covered('2026-09', total(from, '2026-09-20')).days).toBe(20)
  })
})
