import { describe, expect, it } from 'vitest'
import type { Account, Balance, Currency, Entry, Loan, Person, Rate, Room, RoomEvent, RoomSpend } from '../app/model.ts'
import type { DebtsData } from '../modules/debts/summary.ts'
import { capitalChange, comparedDates, type CapitalChange, type ChangeRow } from './capital-change.ts'
import { capitalSeries, type FullData } from './capital.ts'

/** Счета, люди и суммы выдуманы (CLAUDE.md, «Личные данные»). */
const AT = '2026-12-20T10:00:00.000Z'
const WAS = '2026-11-30'
const NOW = '2026-12-20'

const currencies: Currency[] = [
  { id: 'c1', updatedAt: AT, code: 'RUB', name: 'Рубль', decimals: 2, order: 0 },
  { id: 'c2', updatedAt: AT, code: 'USD', name: 'Доллар', decimals: 2, order: 1 },
  { id: 'c3', updatedAt: AT, code: 'BTC', name: 'Биткойн', decimals: 8, order: 2 },
]

let seq = 0
const id = (prefix: string) => `${prefix}-${++seq}`

const account = (name: string, currency: string, over: Partial<Account> = {}): Account => ({
  id: name,
  updatedAt: AT,
  name,
  currency,
  kind: 'savings',
  order: ++seq,
  ...over,
})

const BANK = account('Банк', 'RUB')
const CASH = account('Наличные', 'RUB')
const DOLLARS = account('Доллары', 'USD')
const BROKER = account('Брокер', 'RUB', { kind: 'investment' })

const balance = (of: Account, date: string, amount: number, over: Partial<Balance> = {}): Balance => ({
  id: id('b'),
  updatedAt: AT,
  accountId: of.id,
  date,
  amount,
  ...over,
})

/** Снимок в двух точках разом. */
const both = (of: Account, was: number, now: number) => [balance(of, WAS, was), balance(of, NOW, now)]

const rate = (date: string, value: number, from = 'USD'): Rate => ({
  id: id('r'),
  updatedAt: AT,
  date,
  from,
  to: 'RUB',
  rate: value,
  source: 'manual',
})

const entry = (of: Account, kind: Entry['kind'], amount: number, over: Partial<Entry> = {}): Entry => ({
  id: id('e'),
  updatedAt: AT,
  kind,
  accountId: of.id,
  money: { amount, currency: of.currency },
  date: '2026-12-10',
  ...over,
})

const people: Person[] = [
  { id: 'me', updatedAt: AT, name: 'Я', self: true },
  { id: 'petya', updatedAt: AT, name: 'Петя' },
]
const noDebts: DebtsData = {
  people,
  rooms: [],
  roomEvents: [],
  roomSpends: [],
  roomTransfers: [],
  loans: [],
  repayments: [],
}

const lent = (amount: number, currency = 'RUB'): Loan => ({
  id: 'loan',
  updatedAt: AT,
  personId: 'petya',
  direction: 'lent',
  money: { amount, currency },
  date: '2026-12-10',
})

const RATES = [rate(WAS, 90), rate(NOW, 100)]

function make(over: Partial<FullData>, entries: Entry[] = []): CapitalChange {
  const data: FullData = {
    accounts: [BANK, CASH, DOLLARS, BROKER],
    balances: [],
    rates: RATES,
    currencies,
    base: 'RUB',
    debts: noDebts,
    ...over,
  }
  const change = capitalChange(data, entries, WAS, NOW)
  expect(sumOf(change)).toBe(change.change)
  return change
}

const sumOf = (change: CapitalChange) => change.rows.reduce((all, each) => all + each.amount, 0)

/** Строки коротко: «вид» или «вид:что» → сумма. */
function brief(change: CapitalChange): Record<string, number> {
  const name = (row: ChangeRow) =>
    row.kind === 'rate'
      ? `rate:${row.currency}`
      : row.kind === 'untracked' || row.kind === 'new'
        ? `${row.kind}:${row.account.name}`
        : row.kind
  return Object.fromEntries(change.rows.map((row) => [name(row), row.amount]))
}

describe('курс и остаток', () => {
  it('изменился только курс: прошлый остаток × разница курсов, и больше ничего', () => {
    const change = make({ balances: both(DOLLARS, 100000, 100000) })
    expect(brief(change)).toEqual({ 'rate:USD': 1000000 })
    expect(change.rows[0]).toMatchObject({ balance: 100000, was: 90, now: 100 })
    expect(change.change).toBe(10000000 - 9000000)
  })

  it('изменился только остаток, записей нет — «Счета без записей», курс молчит', () => {
    const change = make({ balances: both(DOLLARS, 100000, 120000), rates: [rate(WAS, 90), rate(NOW, 90)] })
    expect(brief(change)).toEqual({ 'untracked:Доллары': 1800000 })
  })

  it('и курс, и остаток: курс — на прошлый остаток, прибавка — по новому курсу', () => {
    const change = make({ balances: both(DOLLARS, 100000, 120000) })
    expect(brief(change)).toEqual({ 'rate:USD': 1000000, 'untracked:Доллары': 2000000 })
  })

  it('два счёта в одной валюте — одна строка курса с общим остатком', () => {
    const second = account('Доллары дома', 'USD')
    const change = make({
      accounts: [DOLLARS, second],
      balances: [...both(DOLLARS, 100000, 100000), ...both(second, 50000, 50000)],
    })
    expect(change.rows).toHaveLength(1)
    expect(change.rows[0]).toMatchObject({ kind: 'rate', amount: 1500000, balance: 150000 })
  })

  it('отложенный платёж — часть остатка с минусом: при том же курсе строки курса нет', () => {
    // 33,33 $ и −11,11 $ по 90,35: порознь и вместе округляются по-разному.
    const parts = (date: string) => [
      balance(DOLLARS, date, 3333, { part: 'счёт' }),
      balance(DOLLARS, date, -1111, { part: 'кредитка' }),
    ]
    const change = make({ balances: [...parts(WAS), ...parts(NOW)], rates: [rate(WAS, 90.35), rate(NOW, 90.35)] })
    expect(change.rows).toEqual([])
    expect(change.change).toBe(0)
  })
})

describe('свои деньги и переводы', () => {
  it('доходы минус расходы, сошлось — не объяснять нечего; записи дня прошлого снимка не входят', () => {
    const change = make({ balances: both(BANK, 1000000, 1300000) }, [
      entry(BANK, 'income', 500000),
      entry(BANK, 'expense', 200000, { date: NOW }),
      entry(BANK, 'expense', 77700, { date: WAS }),
      entry(BANK, 'expense', 88800, { date: '2026-12-21' }),
      entry(BANK, 'expense', 99900, { deleted: true }),
    ])
    expect(change.rows).toEqual([{ kind: 'own', amount: 300000, came: 500000, left: 200000, count: 2 }])
  })

  it('прошло мимо записей — в «Не объяснено», а «Свои деньги» — по записям', () => {
    const change = make({ balances: both(CASH, 1000000, 600000) }, [entry(CASH, 'expense', 350000)])
    expect(brief(change)).toEqual({ own: -350000, unexplained: -50000 })
  })

  it('записи валютного счёта — по новому курсу', () => {
    const change = make({ balances: both(DOLLARS, 100000, 90000) }, [entry(DOLLARS, 'expense', 10000)])
    expect(brief(change)).toEqual({ 'rate:USD': 1000000, own: -1000000 })
  })

  it('перевод между своими счетами — ноль в сумме, и строк у него нет', () => {
    const moved = entry(BANK, 'transfer', 300000, { toAccountId: CASH.id })
    const change = make({ balances: [...both(BANK, 1000000, 700000), ...both(CASH, 100000, 400000)] }, [moved])
    expect(change.rows).toEqual([])
    expect(change.change).toBe(0)
  })

  it('перевод рядом с тратами: в «Свои деньги» он не идёт и ничего не оставляет', () => {
    const change = make({ balances: [...both(BANK, 1000000, 650000), ...both(CASH, 100000, 380000)] }, [
      entry(BANK, 'transfer', 300000, { toAccountId: CASH.id }),
      entry(BANK, 'expense', 50000),
      entry(CASH, 'expense', 20000),
    ])
    expect(brief(change)).toEqual({ own: -70000 })
  })

  it('пополнение вложений переводом — не рост и не пропажа: в строке счёта только рост', () => {
    const change = make({ balances: [...both(BANK, 1000000, 500000), ...both(BROKER, 2000000, 2530000)] }, [
      entry(BANK, 'transfer', 500000, { toAccountId: BROKER.id }),
    ])
    expect(change.rows).toEqual([{ kind: 'untracked', amount: 30000, account: BROKER, moved: 500000 }])
  })

  it('обмен рублей на валюту с потерей на курсе — потеря в «Не объяснено»', () => {
    // 10 000 ₽ → 95 $, по 100 — это 9 500 ₽.
    const exchange = entry(BANK, 'transfer', 1000000, {
      toAccountId: DOLLARS.id,
      toMoney: { amount: 9500, currency: 'USD' },
    })
    const balances = [...both(BANK, 5000000, 4000000), ...both(DOLLARS, 0, 9500)]
    expect(brief(make({ balances }, [exchange]))).toEqual({ unexplained: -50000 })

    // «Сколько пришло» не указано — потеря та же, а счёт назван.
    const { toMoney: _, ...bare } = exchange
    const change = make({ balances }, [bare])
    expect(brief(change)).toEqual({ unexplained: -50000 })
    expect(change.unknown).toEqual([DOLLARS])
  })

  it('итог за период: внутри срока — свои деньги, через дату снимка — не вошёл и назван', () => {
    const total = (from: string, to: string) => entry(CASH, 'expense', 40000, { date: undefined, period: { from, to } })
    const balances = both(CASH, 100000, 60000)
    expect(brief(make({ balances }, [total('2026-12-01', '2026-12-15')]))).toEqual({ own: -40000 })
    const change = make({ balances }, [total('2026-11-15', '2026-12-15')])
    expect(brief(change)).toEqual({ unexplained: -40000 })
    expect(change.crossing).toEqual([CASH])
  })
})

describe('долги', () => {
  it('новый долг без операции — строка «Долги», деньги ушли мимо записей', () => {
    const change = make({ balances: both(CASH, 500000, 400000), debts: { ...noDebts, loans: [lent(100000)] } })
    expect(change.rows).toEqual([
      { kind: 'debts', amount: 100000, owedToMe: 100000, owedByMe: 0 },
      { kind: 'untracked', amount: -100000, account: CASH, moved: 0 },
    ])
    expect(change.change).toBe(0)
  })

  it('дал в долг с операцией — «Свои деньги» и «Долги» дают ноль', () => {
    const change = make({ balances: both(CASH, 500000, 400000), debts: { ...noDebts, loans: [lent(100000)] } }, [
      entry(CASH, 'expense', 100000, { refs: ['loan'] }),
    ])
    expect(brief(change)).toEqual({ own: -100000, debts: 100000 })
  })

  it('взял в долг — «Долги» с минусом', () => {
    const loan: Loan = { ...lent(100000), direction: 'borrowed' }
    const change = make({ balances: both(CASH, 500000, 600000), debts: { ...noDebts, loans: [loan] } }, [
      entry(CASH, 'income', 100000, { refs: ['loan'] }),
    ])
    expect(change.rows).toEqual([
      { kind: 'own', amount: 100000, came: 100000, left: 0, count: 1 },
      { kind: 'debts', amount: -100000, owedToMe: 0, owedByMe: 100000 },
    ])
  })

  it('трата за компанию с долей: ушла вся сумма, чужая половина — в «Долгах»', () => {
    const room: Room = { id: 'room', updatedAt: AT, name: 'Дача', currency: 'RUB', personIds: ['me', 'petya'] }
    const event: RoomEvent = {
      id: 'event',
      updatedAt: AT,
      roomId: 'room',
      name: 'Ужин',
      date: '2026-12-10',
      personIds: ['me', 'petya'],
    }
    const spend: RoomSpend = {
      id: 'spend',
      updatedAt: AT,
      eventId: 'event',
      date: '2026-12-10',
      title: 'Ужин',
      payerId: 'me',
      amount: 60000,
      split: [{ personId: 'me' }, { personId: 'petya' }],
    }
    const change = make(
      {
        balances: both(CASH, 500000, 440000),
        debts: { ...noDebts, rooms: [room], roomEvents: [event], roomSpends: [spend] },
      },
      [entry(CASH, 'expense', 60000, { refs: ['spend'] })],
    )
    expect(brief(change)).toEqual({ own: -60000, debts: 30000 })
    expect(change.change).toBe(-30000)
  })

  it('долгу не хватило курса — валюта и дата названы', () => {
    const change = make({
      balances: both(CASH, 500000, 500000),
      debts: { ...noDebts, loans: [lent(1000, 'BTC')] },
    })
    expect(change.rows).toEqual([])
    expect(change.unpricedDebts).toEqual([{ currency: 'BTC', date: NOW }])
    expect(change.unpriced).toEqual([])
  })
})

describe('счета, которые есть не в обеих точках', () => {
  it('новый счёт — весь остаток строкой, без курса и «без записей»', () => {
    const change = make({ balances: [...both(BANK, 100000, 100000), balance(DOLLARS, NOW, 5000)] })
    expect(change.rows).toEqual([{ kind: 'new', amount: 500000, account: DOLLARS, moved: 0 }])
  })

  it('на новый счёт перевели — сказано, сколько: обратная сторона в «Не объяснено»', () => {
    const change = make({ balances: [...both(BANK, 1000000, 700000), balance(CASH, NOW, 320000)] }, [
      entry(BANK, 'transfer', 300000, { toAccountId: CASH.id }),
    ])
    expect(change.rows).toEqual([
      { kind: 'new', amount: 320000, account: CASH, moved: 300000 },
      { kind: 'unexplained', amount: -300000 },
    ])
  })

  it('закрытый счёт: ноль и архив — курс на прошлый остаток и ушедшее по записям', () => {
    const closed = { ...DOLLARS, archived: true }
    const change = make({ accounts: [closed], balances: both(closed, 10000, 0) }, [entry(closed, 'expense', 10000)])
    expect(brief(change)).toEqual({ 'rate:USD': 100000, own: -1000000 })
    expect(change.change).toBe(-900000)
  })

  it('счёт истории в раскладку не идёт', () => {
    const old = { ...CASH, ledgerOnly: true }
    const change = make({ accounts: [BANK, old], balances: [...both(BANK, 1000, 1000), ...both(old, 0, 5000)] }, [
      entry(old, 'income', 5000),
    ])
    expect(change.rows).toEqual([])
  })
})

describe('чего не хватило', () => {
  const others = both(BANK, 1000000, 1000000)

  it('курса нет на обе даты — счёта в итоге нет, он назван', () => {
    const change = make({ balances: [...others, ...both(DOLLARS, 100000, 120000)], rates: [] })
    expect(change.rows).toEqual([])
    expect(change.unpriced).toEqual([{ account: DOLLARS, dates: [WAS, NOW], amount: 0 }])
  })

  it('курс есть только на одну дату — по строкам не разложен, скачок итога назван и сидит в «Не объяснено»', () => {
    const change = make({ balances: [...others, ...both(DOLLARS, 100000, 120000)], rates: [rate(NOW, 100)] })
    expect(brief(change)).toEqual({ unexplained: 12000000 })
    expect(change.unpriced).toEqual([{ account: DOLLARS, dates: [WAS], amount: 12000000 }])
  })

  it('счёт обнулён, а курса на свежую дату нет — тоже назван', () => {
    const change = make({ balances: [...others, ...both(DOLLARS, 1000, 0)], rates: [rate('2026-11-01', 90)] })
    expect(change.unpriced).toEqual([{ account: DOLLARS, dates: [NOW], amount: -90000 }])
    expect(brief(change)).toEqual({ unexplained: -90000 })
  })

  it('старый снимок: записи после него не входят, их число сказано; курс считается', () => {
    const change = make({ balances: [...others, balance(DOLLARS, WAS, 100000)] }, [
      entry(DOLLARS, 'expense', 3000),
      entry(DOLLARS, 'expense', 4000, { date: '2026-12-21' }),
    ])
    expect(brief(change)).toEqual({ 'rate:USD': 1000000 })
    expect(change.stale).toEqual([{ account: DOLLARS, date: WAS, entries: 1 }])
  })

  it('прошлый снимок старше первой точки — записи с его дня, и он назван', () => {
    const change = make(
      { balances: [...others, balance(CASH, '2026-11-01', 100000), balance(CASH, NOW, 60000)] },
      [entry(CASH, 'expense', 40000, { date: '2026-11-15' })],
    )
    expect(brief(change)).toEqual({ own: -40000 })
    expect(change.since).toEqual([{ account: CASH, date: '2026-11-01' }])
  })
})

describe('какие точки сравниваются', () => {
  const dates = ['2026-10-01', '2026-11-01', '2026-12-01', '2026-12-20']

  it('от последнего снимка не позже начала периода — до самого свежего', () => {
    expect(comparedDates(dates, '2026-11-20')).toEqual({ from: '2026-11-01', to: '2026-12-20' })
    expect(comparedDates(dates, '2026-12-01')).toEqual({ from: '2026-12-01', to: '2026-12-20' })
  })

  it('такого нет или он и есть свежий — два последних', () => {
    expect(comparedDates(dates, '2026-09-01')).toEqual({ from: '2026-12-01', to: '2026-12-20' })
    expect(comparedDates(dates, '2026-12-24')).toEqual({ from: '2026-12-01', to: '2026-12-20' })
  })

  it('ни одного и один снимок — сравнивать не с чем', () => {
    expect(comparedDates([], '2026-12-01')).toBeNull()
    expect(comparedDates(['2026-12-20'], '2026-12-01')).toBeNull()
  })
})

/** Свой счётчик вместо `Math.random`: упавший набор повторяется. */
function random(seed: number): (below: number) => number {
  let state = seed
  return (below) => {
    state = (state * 1103515245 + 12345) % 2147483648
    return Math.floor((state / 2147483648) * below)
  }
}

describe('сумма строк равна изменению капитала', () => {
  it('на перемешанных данных в трёх валютах — до копейки, для любой пары точек', () => {
    let compared = 0
    const kinds = new Set<string>()
    for (let seed = 1; seed <= 150; seed++) {
      const next = random(seed)
      const codes = ['RUB', 'USD', 'BTC']
      const points = ['2026-10-31', '2026-11-15', WAS, '2026-12-10', NOW]
      const accounts = Array.from({ length: 6 }, (_, n) =>
        account(`Счёт ${seed}-${n}`, codes[n % 3] ?? 'RUB', {
          kind: n > 3 ? 'investment' : 'savings',
          ...(next(6) === 0 ? { archived: true } : {}),
        }),
      )
      const day = () => `2026-${next(2) === 0 ? '11' : '12'}-${String(1 + next(20)).padStart(2, '0')}`
      const amountIn = (code: string) => next(code === 'BTC' ? 50000000 : 9000000)

      const balances = accounts.flatMap((of) =>
        points
          .filter(() => next(4) > 0)
          .flatMap((date) => [
            balance(of, date, next(5) === 0 ? 0 : amountIn(of.currency), { part: 'счёт' }),
            ...(next(3) === 0 ? [balance(of, date, -amountIn(of.currency), { part: 'кредитка' })] : []),
          ]),
      )
      const entries = Array.from({ length: 25 }, () => {
        const of = accounts[next(5)] as Account
        const kind = (['income', 'expense', 'transfer'] as const)[next(3)] ?? 'expense'
        if (kind !== 'transfer') return entry(of, kind, 1 + amountIn(of.currency), { date: day() })
        const target = accounts[next(6)] as Account
        return entry(of, kind, 1 + amountIn(of.currency), {
          date: day(),
          toAccountId: target.id,
          ...(next(2) === 0 ? { toMoney: { amount: 1 + amountIn(target.currency), currency: target.currency } } : {}),
        })
      })
      const data: FullData = {
        accounts,
        balances,
        rates: points.flatMap((date) => [
          ...(next(5) > 0 ? [rate(date, 80 + next(3000) / 97)] : []),
          ...(next(5) > 0 ? [rate(date, 7000000 + next(900000) / 7, 'BTC')] : []),
        ]),
        currencies,
        base: 'RUB',
        debts: { ...noDebts, loans: [{ ...lent(1 + next(500000), codes[next(3)]), date: day() }] },
      }

      const series = capitalSeries(data)
      for (const [index, from] of series.entries()) {
        for (const to of series.slice(index + 1)) {
          const change = capitalChange(data, entries, from.date, to.date)
          expect(sumOf(change), `набор ${seed}, ${from.date} → ${to.date}`).toBe(to.net - from.net)
          expect(change.rows.every((each) => each.amount !== 0)).toBe(true)
          for (const row of change.rows) kinds.add(row.kind)
          compared += 1
        }
      }
    }
    expect(compared).toBeGreaterThan(500)
    expect([...kinds].sort()).toEqual(['debts', 'new', 'own', 'rate', 'unexplained', 'untracked'])
  })
})
