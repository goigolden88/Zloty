import { describe, expect, it } from 'vitest'
import type {
  Account,
  Balance,
  Currency,
  Entry,
  Note,
  Person,
  Rate,
  Receipt,
  Room,
  RoomEvent,
  RoomSpend,
  RoomTransfer,
} from '../app/model.ts'
import { removed } from '../modules/debts/records.ts'
import type { DebtsData } from '../modules/debts/summary.ts'
import { monthReport } from '../modules/ledger/month.ts'
import { demo } from '../screens/demo.ts'
import { monthsOf } from '../shared/core/dates.ts'
import { monthData } from './month-data.ts'
import { runMonths, yearChoices, yearReport, YEAR_CATEGORIES, type YearData, type YearReport } from './year.ts'

/** Счета, люди и суммы выдуманы (CLAUDE.md, «Личные данные»). */
const AT = '2026-12-24T10:00:00.000Z'
const TODAY = '2026-12-24'

const RUB: Currency = { id: 'c1', updatedAt: AT, code: 'RUB', name: 'Рубль', decimals: 2, order: 0 }
const USD: Currency = { id: 'c2', updatedAt: AT, code: 'USD', name: 'Доллар', decimals: 2, order: 1 }
const BANK: Account = {
  id: 'bank',
  updatedAt: AT,
  name: 'Синий банк',
  currency: 'RUB',
  kind: 'savings',
  order: 0,
  loadedThrough: '2026-12-18',
}
const DEPOSIT: Account = { id: 'deposit', updatedAt: AT, name: 'Вклад', currency: 'RUB', kind: 'savings', order: 1 }
const DOLLARS: Account = { id: 'usd', updatedAt: AT, name: 'Доллары', currency: 'USD', kind: 'savings', order: 2 }

const ME: Person = { id: 'me', updatedAt: AT, name: 'Я', self: true }
const ANYA: Person = { id: 'anya', updatedAt: AT, name: 'Аня' }
const BORYA: Person = { id: 'borya', updatedAt: AT, name: 'Боря' }
const ROOM: Room = { id: 'room', updatedAt: AT, name: 'Лето', currency: 'RUB', personIds: ['me', 'anya', 'borya'] }
const EVENT: RoomEvent = { id: 'event', updatedAt: AT, roomId: 'room', name: 'Встречи', date: '2026-02-10', personIds: ROOM.personIds }

let seq = 0
const entry = (kind: Entry['kind'], major: number, date: string, over: Partial<Entry> = {}): Entry => ({
  id: `e-${++seq}`,
  updatedAt: AT,
  kind,
  accountId: BANK.id,
  money: { amount: major * 100, currency: 'RUB' },
  date,
  ...over,
})
const total = (major: number, from: string, to: string, over: Partial<Entry> = {}): Entry => {
  const { date: _date, ...rest } = entry('expense', major, from)
  return { ...rest, period: { from, to }, ...over }
}
const spend = (id: string, payer: Person, major: number, date: string, who: Person[], over: Partial<RoomSpend> = {}): RoomSpend => ({
  id,
  updatedAt: AT,
  eventId: EVENT.id,
  date,
  title: id,
  payerId: payer.id,
  amount: major * 100,
  split: who.map((each) => ({ personId: each.id })),
  ...over,
})
const balance = (of: Account, date: string, major: number): Balance => ({
  id: `b-${++seq}`,
  updatedAt: AT,
  accountId: of.id,
  date,
  amount: major * 100,
})
const rate = (date: string, value: number): Rate => ({
  id: `r-${++seq}`,
  updatedAt: AT,
  date,
  from: 'USD',
  to: 'RUB',
  rate: value,
  source: 'manual',
})

const roomDebts = (roomSpends: RoomSpend[], over: Partial<DebtsData> = {}): DebtsData => ({
  people: [ME, ANYA, BORYA],
  rooms: [ROOM],
  roomEvents: [EVENT],
  roomSpends,
  roomTransfers: [],
  loans: [],
  repayments: [],
  ...over,
})

type Given = {
  entries?: Entry[]
  accounts?: Account[]
  balances?: Balance[]
  rates?: Rate[]
  debts?: DebtsData
  receipts?: Receipt[]
  notes?: Note[]
}

function given({ entries = [], accounts = [BANK, DEPOSIT, DOLLARS], balances = [], rates = [], debts = roomDebts([]), receipts = [], notes = [] }: Given): YearData {
  const data = monthData({ entries, currencies: [RUB, USD], rates, base: 'RUB', debts, receipts, specials: [], notes })
  return { data, accounts, balances, debts, receipts }
}

const yearOf = (over: Given, year = 2026, today = TODAY) => yearReport(given(over), year, today)
const runs = (list: YearReport['pending']) => list.map((each) => `${runMonths(each)}: ${each.text}`)

/** Пример задачи #142: сегодня 24.12.2026, выписки по 18.12. */
function example(): Given {
  const months: [string, number][] = [
    ['05', 69000],
    ['06', 64550],
    ['07', 72000],
    ['08', 70000],
    ['09', 68000],
    ['10', 71000],
    ['11', 66000],
    ['12', 45000],
  ]
  return {
    entries: [
      total(62000, '2026-01-05', '2026-02-14'),
      total(22000, '2026-02-15', '2026-02-28'),
      entry('expense', 50000, '2026-04-10', { categoryId: 'food' }),
      ...months.flatMap(([month, spent]) => [
        entry('income', 100000, `2026-${month}-05`, { categoryId: 'salary' }),
        entry('expense', spent, `2026-${month}-10`, { categoryId: 'food' }),
      ]),
      entry('expense', 40000, '2026-08-15', { categoryId: 'trip', special: true }),
      entry('expense', 3000, '2026-05-20', { categoryId: 'cafe', refs: ['Ужин'] }),
      entry('expense', 900, '2026-06-20', { categoryId: 'taxi', refs: ['Такси'] }),
    ],
    debts: roomDebts([
      spend('Кино', ANYA, 2000, '2026-02-10', [ME, ANYA]),
      spend('Ужин', ME, 3000, '2026-05-20', [ME, ANYA, BORYA]),
      spend('Такси', ME, 900, '2026-06-20', [ME, ANYA]),
    ]),
  }
}

describe('«Год в деньгах»: пример задачи', () => {
  const input = given(example())
  const report = yearReport(input, 2026, TODAY)

  it('отложено — по восьми месяцам, остальные названы с причиной', () => {
    const { saved } = report
    expect(saved.amount).toBe(23300000)
    expect(saved.rate).toEqual({ kind: 'share', share: 0.29125 })
    expect(saved.months).toBe(8)
    expect(saved.income.amount).toBe(80000000)
    expect(saved.expense.amount).toBe(56700000)
    expect(runs(saved.skipped)).toEqual([
      'январь — февраль: расход записан итогом за период',
      'март: записей нет',
      'апрель: доход не внесён',
    ])
    expect(saved.partly).toEqual([])
  })

  it('декабрь записан не до конца — словами «Месяца»', () => {
    expect(report.going).toBe(true)
    expect(runs(report.pending)).toEqual([
      'декабрь: месяц ещё идёт; записи доведены по 18.12.2026 — по счёту «Синий банк»',
    ])
  })

  it('потрачено — все месяцы вместе с долей у друга; итоги прежней таблицы — отдельно', () => {
    expect(report.spent.amount).toBe(61800000)
    expect(report.spent.entries).toBe(12)
    expect(report.spent.friends).toEqual({ amount: 100000, count: 1 })
    expect(report.special.amount).toBe(4000000)
    expect(report.totals.expense).toMatchObject({ count: 2, from: '2026-01-05', to: '2026-02-28', noRate: [] })
    expect(report.totals.expense?.sum.amount).toBe(8400000)
    expect(report.totals.income).toBeNull()
    expect(report.totals.crossing).toEqual([])
  })

  it('самый дорогой — август; февраль с одной долей — не месяц расхода', () => {
    expect(report.dearest?.report.month).toBe('2026-08')
    expect(report.dearest?.report.expense.amount).toBe(11000000)
    expect(report.dearest?.report.specialExpense.amount).toBe(4000000)
    expect(report.dearest?.soFar).toBe(false)
  })

  it('кто за кого платил: чужие доли — по людям, «всего» — сумма строк', () => {
    expect(report.people).toEqual({
      kind: 'sides',
      paid: {
        total: 245000,
        people: [
          { personId: 'anya', amount: 145000 },
          { personId: 'borya', amount: 100000 },
        ],
        noRate: [],
      },
      unlinked: 0,
      covered: { total: 100000, people: [{ personId: 'anya', amount: 100000 }], noRate: [] },
    })
  })

  it('каждый месяц — ровно `monthReport` с теми же аргументами', () => {
    expect(report.months).toEqual(monthsOf(2026).map((month) => monthReport(input.data, month, TODAY, '2026-12-18')))
  })

  it('3 января открыт прошлый год, и числа в нём те же', () => {
    expect(yearChoices(input, '2027-01-03')).toEqual({ years: [2026], open: 2026 })
    expect(yearChoices(input, '2027-02-01')).toEqual({ years: [2026, 2027], open: 2027 })
    const later = yearReport(input, 2026, '2027-01-03')
    expect(later.going).toBe(false)
    expect(later.saved.amount).toBe(23300000)
    expect(later.spent.amount).toBe(61800000)
    expect(runs(later.pending)).toEqual(['декабрь: записи доведены по 18.12.2026 — по счёту «Синий банк»'])
  })
})

describe('месяцы «не учитываю» — вне года (Р-109)', () => {
  const off = (...months: string[]): Note[] =>
    months.map((month) => ({ id: `off-${month}`, updatedAt: AT, about: 'month', date: `2026-${month}-01`, text: 'выписок не будет' }))
  const balances = [balance(BANK, '2026-01-01', 1000), balance(BANK, '2026-12-20', 5000)]
  const base = { ...example(), balances }
  const plain = yearOf(base)

  it('отложено, потрачено, категории — без ноября и декабря; записанное в них — рядом', () => {
    const report = yearOf({ ...base, notes: off('11', '12') })
    // Было 23 300 000: минус 34 000 ₽ ноября и 55 000 ₽ декабря.
    expect(report.saved).toMatchObject({ amount: 14400000, months: 6, income: { amount: 60000000 } })
    expect(report.saved.rate).toEqual({ kind: 'share', share: 0.24 })
    expect(report.spent.amount).toBe(plain.spent.amount - 6600000 - 4500000)
    expect(report.special.amount).toBe(4000000)
    const food = (each: YearReport) => each.categories.top.find((one) => one.categoryId === 'food')?.sum.amount
    expect(food(report)).toBe((food(plain) ?? 0) - 11100000)
    expect(report.off).toMatchObject({ months: ['2026-11', '2026-12'], income: { amount: 20000000, entries: 2 }, expense: { amount: 11100000, entries: 2 }, noRate: [] })
    // Ни «Записано не до конца», ни «Не вошли» их не называют.
    expect(report.pending).toEqual([])
    expect(runs(report.saved.skipped)).toEqual(runs(plain.saved.skipped))
    expect(report.months.some((each) => each.month >= '2026-11')).toBe(false)
  })

  it('самый дорогой месяц отмечен — следующий за ним', () => {
    expect(yearOf({ ...base, notes: off('08') }).dearest?.report.month).toBe('2026-07')
  })

  it('капитал, люди и итоги прежней таблицы — те же; итог отмеченного месяца тоже показан', () => {
    const report = yearOf({ ...base, notes: off('01', '02', '05', '06') })
    expect(report.capital).toEqual(plain.capital)
    expect(report.people).toEqual(plain.people)
    expect(report.totals).toEqual(plain.totals)
    expect(runs(report.saved.skipped)).toEqual(['март: записей нет', 'апрель: доход не внесён'])
  })

  it('отмечены все месяцы — не посчитано, а не ноль; снял отметки — всё вернулось', () => {
    const all = off(...Array.from({ length: 12 }, (_, at) => String(at + 1).padStart(2, '0')))
    const report = yearOf({ ...base, notes: all })
    expect(report.months).toEqual([])
    expect(report.saved).toMatchObject({ amount: null, months: 0, skipped: [], rate: { kind: 'none' } })
    expect(report.spent.entries).toBe(0)
    expect(report.dearest).toBeNull()
    expect(report.off?.expense.amount).toBe(plain.spent.amount)
    expect(yearOf({ ...base, notes: all.map((each) => ({ ...each, deleted: true })) })).toEqual(plain)
    expect(plain.off).toBeNull()
  })

  it('записанное без курса названо, перевод другу из отмеченного месяца — не подсказка', () => {
    const usd = entry('expense', 20, '2026-11-05', { accountId: DOLLARS.id, money: { amount: 2000, currency: 'USD' } })
    const report = yearOf({ entries: [usd, entry('expense', 10, '2026-10-05')], notes: off('11') })
    expect(report.off?.noRate).toEqual([{ currency: 'USD', count: 1, amount: 2000 }])
    expect(report.noRate.expense).toEqual([])

    const debts = roomDebts([spend('Кино', ANYA, 2000, '2026-11-21', [ME, ANYA])], {
      roomTransfers: [{ id: 'tr', updatedAt: AT, roomId: ROOM.id, date: '2026-11-25', fromId: ME.id, toId: ANYA.id, amount: 100000 }],
    })
    const sent = [entry('expense', 1000, '2026-11-25')]
    expect(yearOf({ entries: sent, debts }).hints).toBe(1)
    expect(yearOf({ entries: sent, debts, notes: off('11') }).hints).toBe(0)
  })

  it('отмечен месяц без записей — назван, записанного нет; другой год о нём молчит', () => {
    const notes = off('03')
    expect(yearOf({ ...base, notes }).off).toMatchObject({ months: ['2026-03'], income: { entries: 0 }, expense: { entries: 0 } })
    expect(yearOf({ ...base, notes }, 2025).off).toBeNull()
  })
})

describe('какой год показать', () => {
  it('январь без прошлого года — открыт нынешний', () => {
    expect(yearChoices(given({ entries: [entry('expense', 10, '2027-01-02')] }), '2027-01-03')).toEqual({ years: [2027], open: 2027 })
  })

  it('пустая база: нынешний год, чисел нет — причины вместо нулей', () => {
    expect(yearChoices(given({}), TODAY)).toEqual({ years: [2026], open: 2026 })
    const report = yearOf({})
    expect(report.saved.amount).toBeNull()
    expect(runs(report.saved.skipped)).toEqual(['январь — декабрь: записей нет'])
    expect(report.pending).toEqual([])
    expect(report.spent).toEqual({ amount: 0, entries: 0, missing: [] })
    expect(report.totals).toEqual({ expense: null, income: null, crossing: [] })
    expect(report.dearest).toBeNull()
    expect(report.categories).toEqual({ top: [], none: null, rest: null })
    expect(report.capital).toEqual({ kind: 'none', date: null })
    expect(report.people).toBeNull()
  })

  it('год без записей и снимков стрелки пропускают; снимок заводит год и без записей', () => {
    const input = given({ entries: [entry('expense', 10, '2023-05-02'), entry('expense', 10, TODAY)], balances: [balance(BANK, '2025-06-30', 1)] })
    expect(yearChoices(input, TODAY).years).toEqual([2023, 2025, 2026])
    expect(yearChoices(input, '2026-01-10').open).toBe(2025)
  })

  it('год с опечаткой, 0202, открывается, и в нём — его записи: операция, итог, снимки', () => {
    const input = {
      entries: [entry('expense', 10, '0202-12-01'), total(500, '0202-01-01', '0202-03-31')],
      balances: [balance(BANK, '0202-02-01', 1), balance(BANK, '0202-12-01', 2)],
    }
    const report = yearReport(given(input), 202, TODAY)
    expect(report.spent.amount).toBe(1000)
    expect(report.totals.expense).toMatchObject({ count: 1, from: '0202-01-01', to: '0202-03-31' })
    expect(report.totals.crossing).toEqual([])
    expect(report.capital.kind).toBe('change')
  })

  it('удалённая запись и записи будущих лет года не заводят', () => {
    const input = given({ entries: [entry('expense', 10, '2024-05-02', { deleted: true }), entry('expense', 10, '2028-05-02')] })
    expect(yearChoices(input, TODAY).years).toEqual([2026])
  })
})

describe('расход года', () => {
  const sumOfRows = ({ top, none, rest }: YearReport['categories']) =>
    top.reduce((all, each) => all + each.sum.amount, 0) + (none?.amount ?? 0) + (rest?.sum.amount ?? 0)

  it('категории складываются в «Потрачено» — с особыми, без категории и «остальным»', () => {
    const report = yearOf({
      entries: [
        ...Array.from({ length: YEAR_CATEGORIES + 2 }, (_, at) => entry('expense', 100 + at, `2026-0${at + 1}-03`, { categoryId: `c${at}` })),
        entry('expense', 7000, '2026-08-03', { categoryId: 'c0', special: true }),
        entry('expense', 33.33, '2026-08-04'),
      ],
    })
    expect(report.categories.top.map((each) => each.categoryId)).toEqual(['c0', 'c6', 'c5', 'c4', 'c3'])
    expect(report.categories.top[0]?.sum).toMatchObject({ amount: 710000, entries: 2 })
    expect(report.categories.none?.amount).toBe(3333)
    expect(report.categories.rest).toMatchObject({ count: 2, sum: { amount: 20300 } })
    expect(sumOfRows(report.categories)).toBe(report.spent.amount)
  })

  it('на демо — тоже, и каждый месяц равен экрану', () => {
    const all = demo('2026-12-15')
    const data = monthData({ ...all, base: 'RUB', debts: all })
    const report = yearReport({ data, accounts: all.accounts, balances: all.balances, debts: all, receipts: all.receipts }, 2026, '2026-12-15')
    expect(report.spent.amount).toBeGreaterThan(0)
    expect(sumOfRows(report.categories)).toBe(report.spent.amount)
    expect(report.months.reduce((sum, each) => sum + each.expense.amount, 0)).toBe(report.spent.amount)
    if (report.people?.kind !== 'sides') throw new Error('в демо есть траты комнат')
    expect(report.people.covered.total).toBe(report.spent.friends?.amount)
  })

  it('операция без курса — месяц свой, а сумма названа в своей валюте', () => {
    const usd = (kind: Entry['kind'], major: number, date: string) =>
      entry(kind, major, date, { accountId: DOLLARS.id, money: { amount: major * 100, currency: 'USD' } })
    const report = yearOf({
      entries: [usd('expense', 20, '2026-03-05'), usd('expense', 5, '2026-03-06'), entry('expense', 100, '2026-04-05'), usd('income', 50, '2026-04-06')],
    })
    expect(report.noRate).toEqual({
      income: [{ currency: 'USD', count: 1, amount: 5000 }],
      expense: [{ currency: 'USD', count: 2, amount: 2500 }],
      friends: [],
    })
    // Март — месяц со своими операциями, хоть посчитать их и нечем: сравнивать есть с чем.
    expect(report.dearest?.report.month).toBe('2026-04')
    expect(runs(report.saved.skipped)).toEqual([
      'январь — февраль: записей нет',
      'март: доход не внесён',
      'апрель: доход не посчитан: нет курса',
      'май — декабрь: записей нет',
    ])
  })

  it('самый дорогой месяц записан не до конца — «пока»; один такой месяц — сравнивать не с чем', () => {
    const december = entry('expense', 900, '2026-12-03')
    expect(yearOf({ entries: [december] }).dearest).toBeNull()
    expect(yearOf({ entries: [december, entry('expense', 500, '2026-11-03')] }).dearest).toMatchObject({
      soFar: true,
      report: { month: '2026-12' },
    })
  })

  it('счёт на паузе назван у всех месяцев, где его не хватает, одной строкой', () => {
    const paused: Account = { ...DEPOSIT, loadedThrough: '2026-10-05', pausedSince: '2026-10-05' }
    const report = yearOf({
      accounts: [{ ...BANK, loadedThrough: TODAY }, paused],
      entries: ['09', '10', '11'].map((month) => entry('expense', 10, `2026-${month}-03`)),
    })
    expect(runs(report.pending)).toEqual(['октябрь — ноябрь: без счёта «Вклад» — он на паузе с 05.10.2026'])
  })
})

describe('итоги за период', () => {
  it('итог через границу года назван датами и суммой и никуда не прибавлен', () => {
    const crossing = total(31000, '2025-12-15', '2026-01-14')
    const input = { entries: [crossing, total(500, '2026-03-01', '2026-03-10', { kind: 'income' }), entry('expense', 10, '2026-06-01')] }
    const report = yearOf(input)
    expect(report.totals.crossing).toEqual([
      { id: crossing.id, kind: 'expense', money: { amount: 3100000, currency: 'RUB' }, from: '2025-12-15', to: '2026-01-14' },
    ])
    expect(report.totals.expense).toBeNull()
    expect(report.totals.income?.sum.amount).toBe(50000)
    expect(report.spent.amount).toBe(1000)
    expect(yearChoices(given(input), TODAY).years).toEqual([2025, 2026])
    expect(yearOf(input, 2025).totals.crossing).toHaveLength(1)
  })

  it('край итога в месяце операций — число дней названо у «Отложено»', () => {
    const report = yearOf({
      entries: [total(1000, '2026-02-01', '2026-03-02'), entry('income', 900, '2026-03-05'), entry('expense', 300, '2026-03-06')],
    })
    expect(report.saved.amount).toBe(60000)
    expect(report.saved.partly).toEqual([{ month: '2026-03', days: 2, of: 31 }])
  })
})

describe('кто за кого платил', () => {
  const dinner = spend('Ужин', ME, 3000, '2026-05-20', [ME, ANYA, BORYA])
  const cinema = spend('Кино', ANYA, 2000, '2026-05-21', [ME, ANYA])
  const receipt: Receipt = {
    id: 'Чек',
    updatedAt: AT,
    date: '2026-05-22',
    shop: 'Кафе',
    accountId: BANK.id,
    total: { amount: 120000, currency: 'RUB' },
    lines: [],
    entryId: 'paid',
    ext: 'x',
  }
  const sides = (over: Given) => {
    const { people } = yearOf(over)
    if (people?.kind !== 'sides') throw new Error('раздела нет')
    return people
  }

  it('разделённый чек: операция — своей долей, трата с ней связана', () => {
    const over = {
      entries: [entry('expense', 1200, '2026-05-22', { id: 'paid' })],
      receipts: [receipt],
      debts: roomDebts([spend('Чек', ME, 1200, '2026-05-22', [ME, ANYA])]),
    }
    expect(yearOf(over).spent.amount).toBe(60000)
    expect(sides(over)).toMatchObject({ unlinked: 0, paid: { total: 60000 } })
  })

  it('своя трата без связанной операции названа числом', () => {
    expect(sides({ entries: [entry('expense', 3000, '2026-05-20')], debts: roomDebts([dinner]) })).toMatchObject({
      unlinked: 1,
      paid: { total: 200000 },
      covered: { total: 0, people: [] },
    })
  })

  it('трату друга оплатила и своя операция — второй раз не считается', () => {
    const over = { entries: [entry('expense', 1000, '2026-06-01', { refs: ['Кино'] })], debts: roomDebts([cinema, dinner]) }
    expect(yearOf(over).spent).toMatchObject({ amount: 100000, entries: 1 })
    expect(sides(over).covered.people).toEqual([])
  })

  it('закрытая комната считается, удалённая — нет', () => {
    const closed = roomDebts([dinner, cinema], { rooms: [{ ...ROOM, closed: true }] })
    expect(sides({ debts: closed })).toMatchObject({ paid: { total: 200000 }, covered: { total: 100000 } })
    expect(yearOf({ debts: roomDebts([dinner, cinema], { rooms: [removed(ROOM)] }) }).people).toBeNull()
  })

  it('пометки «это я» нет — сказано; трат этого года нет — раздела нет', () => {
    const nobody = roomDebts([dinner], { people: [ANYA, BORYA] })
    expect(yearOf({ debts: nobody }).people).toEqual({ kind: 'no-self' })
    expect(yearOf({ debts: nobody }, 2025).people).toBeNull()
  })

  it('комната в валюте без курса — доли названы, а не посчитаны нулём', () => {
    const abroad = roomDebts([dinner], { rooms: [{ ...ROOM, currency: 'USD' }] })
    expect(sides({ debts: abroad }).paid).toEqual({ total: 0, people: [], noRate: [{ currency: 'USD', count: 2, amount: 200000 }] })
    const priced = sides({ debts: abroad, rates: [rate('2026-05-20', 90)] }).paid
    expect(priced.total).toBe(18000000)
  })

  it('несвязанный перевод другу — числом', () => {
    const transfer: RoomTransfer = {
      id: 'tr',
      updatedAt: AT,
      roomId: ROOM.id,
      date: '2026-05-25',
      fromId: ME.id,
      toId: ANYA.id,
      amount: 100000,
    }
    const sent = entry('expense', 1000, '2026-05-25')
    const debts = roomDebts([cinema], { roomTransfers: [transfer] })
    expect(yearOf({ entries: [sent], debts }).hints).toBe(1)
    expect(yearOf({ entries: [{ ...sent, refs: ['tr'] }], debts }).hints).toBe(0)
  })
})

describe('капитал года', () => {
  const change = (over: Given, year = 2026, today = TODAY) => {
    const { capital } = yearOf(over, year, today)
    if (capital.kind !== 'change') throw new Error('сравнить не с чем')
    return capital
  }

  it('снимок 31.12 — начало года, 01.01 следующего — конец; новый счёт назван суммой', () => {
    const { change: found, share } = change({
      balances: [balance(BANK, '2025-12-31', 1000), balance(BANK, '2027-01-01', 1200), balance(DEPOSIT, '2026-06-01', 500)],
    }, 2026, '2027-01-03')
    expect([found.from.date, found.to.date]).toEqual(['2025-12-31', '2027-01-01'])
    expect([found.from.net, found.to.net, found.change, share]).toEqual([100000, 170000, 70000, 0.7])
    expect(found.rows.find((each) => each.kind === 'new')).toMatchObject({ amount: 50000, account: { name: 'Вклад' } })
    expect(found.stale.map((each) => [each.account.name, each.date])).toEqual([['Вклад', '2026-06-01']])
  })

  it('снимок 01.01 точнее, чем 31.12', () => {
    const { change: found } = change({
      balances: [balance(BANK, '2025-12-31', 900), balance(BANK, '2026-01-01', 1000), balance(BANK, '2026-11-30', 1100)],
    })
    expect([found.from.date, found.to.date]).toEqual(['2026-01-01', '2026-11-30'])
  })

  it('первый снимок в марте — с него и начало', () => {
    const { change: found } = change({ balances: [balance(BANK, '2026-03-10', 900), balance(BANK, '2026-11-30', 1100)] })
    expect(found.from.date).toBe('2026-03-10')
  })

  it('один снимок или один день на оба конца — сравнить не с чем', () => {
    expect(yearOf({ balances: [balance(BANK, '2026-03-10', 900)] }).capital).toEqual({ kind: 'none', date: '2026-03-10' })
    const old = [balance(BANK, '2025-03-10', 900), balance(BANK, '2025-05-10', 900)]
    expect(yearOf({ balances: old }).capital).toEqual({ kind: 'none', date: '2025-05-10' })
    expect(yearOf({ balances: old }, 2024).capital).toEqual({ kind: 'none', date: null })
  })

  it('без курса — названо у своей даты', () => {
    const { change: found } = change({
      balances: [balance(BANK, '2025-12-31', 1000), balance(DOLLARS, '2025-12-31', 10), balance(BANK, '2026-12-20', 1000)],
      rates: [rate('2026-12-20', 90)],
    })
    expect(found.from.missing).toEqual([{ currency: 'USD', date: '2025-12-31', count: 1 }])
    expect(found.to.missing).toEqual([])
  })
})
