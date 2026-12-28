import { describe, expect, it } from 'vitest'
import {
  SYNCED_STORES,
  type Account,
  type Category,
  type Currency,
  type Entry,
  type Note,
  type Person,
  type Rate,
  type Receipt,
  type Room,
  type RoomEvent,
  type RoomSpend,
  type StoreRecord,
} from '../app/model.ts'
import { monthReport, savingsRate } from '../modules/ledger/month.ts'
import { planImport } from '../registry.ts'
import type { StoreData } from '../shared/core/db.ts'
import { broughtBy, offMonthsBrought, type Brought } from './brought.ts'
import { monthData } from './month-data.ts'

/** Счета, люди, получатели и суммы выдуманы (CLAUDE.md, «Личные данные»). */
const AT = '2026-12-03T10:00:00.000Z'
const TODAY = '2026-12-03'

const RUB: Currency = { id: 'c1', updatedAt: AT, code: 'RUB', name: 'Рубль', decimals: 2, order: 0 }
const USD: Currency = { id: 'c2', updatedAt: AT, code: 'USD', name: 'Доллар', decimals: 2, order: 1 }
const BANK: Account = {
  id: 'bank',
  updatedAt: AT,
  name: 'Синий банк',
  currency: 'RUB',
  kind: 'savings',
  order: 0,
  loadedThrough: '2026-12-03',
}
const category = (id: string, name: string, side: Category['side'] = 'expense'): Category => ({ id, updatedAt: AT, name, side, order: 0 })

const ME: Person = { id: 'me', updatedAt: AT, name: 'Я', self: true }
const ANYA: Person = { id: 'anya', updatedAt: AT, name: 'Аня' }
const ROOM: Room = { id: 'room', updatedAt: AT, name: 'Лето', currency: 'RUB', personIds: ['me', 'anya'] }
const EVENT: RoomEvent = { id: 'event', updatedAt: AT, roomId: 'room', name: 'Встречи', date: '2026-11-10', personIds: ROOM.personIds }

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
const spend = (major: number, date: string, over: Partial<Entry> = {}) => entry('expense', major, date, over)
const receipt = (id: string, major: number, date: string, over: Partial<Receipt> = {}): Receipt => ({
  id,
  updatedAt: AT,
  date,
  shop: 'Ромашка',
  accountId: BANK.id,
  total: { amount: major * 100, currency: 'RUB' },
  lines: [],
  ext: id,
  ...over,
})

type Base = StoreData<StoreRecord>

function base(over: Partial<Base> = {}): Base {
  const data = {} as Record<string, unknown[]>
  for (const store of SYNCED_STORES) data[store] = []
  return {
    ...(data as unknown as Base),
    currencies: [RUB, USD],
    accounts: [BANK],
    categories: [category('food', 'Еда'), category('fun', 'Кафе'), category('pay', 'Зарплата', 'income')],
    ...over,
  }
}

/** Загрузка: что было в базе, что записано ею, остальное — база после. */
function load(was: Entry[], came: Entry[], over: Partial<Base> = {}, today = TODAY): Brought | null {
  return broughtBy({ before: was, written: came, after: base({ entries: [...was, ...came], ...over }), today })
}

/** То же, но блок обязан быть. */
function loaded(...args: Parameters<typeof load>): Brought {
  const brought = load(...args)
  if (!brought) throw new Error('блока нет')
  return brought
}

describe('когда блок есть', () => {
  it('пришли только чеки, итог за период или операция, созданная чеком, — блока нет', () => {
    const { date: _date, ...rest } = spend(500, '2026-11-01')
    const total: Entry = { ...rest, period: { from: '2026-11-01', to: '2026-11-30' } }
    const byReceipt = spend(300, '2026-11-20', { note: 'Ромашка · по чеку' })
    expect(load([], [])).toBeNull()
    expect(load([], [total])).toBeNull()
    expect(load([], [byReceipt], { receipts: [receipt('r1', 300, '2026-11-20', { entryId: byReceipt.id })] })).toBeNull()
  })

  it('перевод — тоже операция', () => {
    expect(load([], [entry('transfer', 100, '2026-11-20')])).not.toBeNull()
  })

  it('записанное, но удалённое или не доехавшее до базы пришедшим не считается', () => {
    const gone = spend(100, '2026-11-20', { deleted: true })
    const lost = spend(100, '2026-11-20')
    expect(broughtBy({ before: [], written: [gone, lost], after: base({ entries: [gone] }), today: TODAY })).toBeNull()
  })

  it('та же выписка второй раз — блока нет', () => {
    const file = JSON.stringify({
      format: 'zloty-import',
      version: 1,
      entries: [{ kind: 'expense', account: 'Синий банк', amount: 120.5, date: '2026-11-18', category: 'Еда', bankText: 'РОМАШКА 120.50' }],
      checks: [{ account: 'Синий банк', from: '2026-11-18', to: '2026-11-18', income: 0, expense: 120.5 }],
    })
    let ids = 0
    const ctx = { newId: () => `id-${++ids}`, now: AT }
    const was = base()
    const first = planImport(file, was, ctx).writes.entries ?? []
    const after = base({ entries: first })
    expect(broughtBy({ before: was.entries, written: first, after, today: TODAY })?.month).toBe('2026-11')

    const second = planImport(file, after, ctx).writes.entries ?? []
    expect(broughtBy({ before: after.entries, written: second, after, today: TODAY })).toBeNull()
  })
})

describe('принесла записи неучтённого месяца — о каких спросить (Р-108)', () => {
  const off = (month: string, over: Partial<Note> = {}): Note => ({
    id: `off-${month}`,
    updatedAt: AT,
    about: 'month',
    date: `${month}-01`,
    text: 'выписок не будет',
    ...over,
  })
  const total = (from: string, to: string): Entry => {
    const { date: _date, ...rest } = spend(500, from)
    return { ...rest, period: { from, to } }
  }
  const ask = (came: Entry[], notes: Note[], was: Entry[] = []) =>
    offMonthsBrought({ written: came, after: base({ entries: [...was, ...came], notes }) })

  it('операция с датой в отмеченном месяце — он; другой месяц — нет', () => {
    expect(ask([spend(1, '2026-11-01')], [off('2026-11')])).toEqual(['2026-11'])
    expect(ask([entry('transfer', 1, '2026-11-30')], [off('2026-11')])).toEqual(['2026-11'])
    expect(ask([spend(1, '2026-10-31'), spend(1, '2026-12-01')], [off('2026-11')])).toEqual([])
  })

  it('отмеченных два — оба, по порядку, каждый раз по одному', () => {
    const came = [spend(1, '2026-12-02'), spend(1, '2026-11-15'), spend(1, '2026-11-16')]
    expect(ask(came, [off('2026-12'), off('2026-11'), off('2026-11', { id: 'phone' })])).toEqual(['2026-11', '2026-12'])
  })

  it('итог периода — только накрывший месяц целиком', () => {
    expect(ask([total('2026-11-01', '2026-11-30')], [off('2026-11')])).toEqual(['2026-11'])
    expect(ask([total('2026-10-15', '2026-12-31')], [off('2026-10'), off('2026-11'), off('2026-12')])).toEqual(['2026-11', '2026-12'])
    expect(ask([total('2026-11-02', '2026-11-30')], [off('2026-11')])).toEqual([])
  })

  it('ничего нового, операция по чеку, удалённое, прежние записи месяца — не спрашивает', () => {
    const was = [spend(1, '2026-11-15')]
    expect(ask([], [off('2026-11')], was)).toEqual([])
    expect(ask([spend(1, '2026-11-20', { note: 'Ромашка · по чеку' })], [off('2026-11')])).toEqual([])
    expect(ask([spend(1, '2026-11-20', { deleted: true })], [off('2026-11')])).toEqual([])
  })

  it('отметка снята — не спрашивает', () => {
    expect(ask([spend(1, '2026-11-15')], [off('2026-11', { deleted: true })])).toEqual([])
  })
})

describe('месяц блока', () => {
  it('выписка через границу месяцев — последний закончившийся', () => {
    expect(loaded([], [spend(1, '2026-12-02'), spend(1, '2026-10-28'), spend(1, '2026-11-15')]).month).toBe('2026-11')
  })

  it('только текущий месяц — он', () => {
    expect(loaded([], [spend(1, '2026-12-01'), spend(1, '2026-12-02')]).month).toBe('2026-12')
  })
})

describe('отложено', () => {
  it('то же число и та же доля, что у «Месяца», вместе с прежними операциями', () => {
    const was = [entry('income', 1000, '2026-11-05'), spend(200, '2026-11-06')]
    const came = [spend(300, '2026-11-20')]
    const { saved } = loaded(was, came)
    const data = monthData({
      entries: [...was, ...came],
      currencies: [RUB, USD],
      rates: [],
      base: 'RUB',
      debts: base(),
      receipts: [],
      specials: [],
      notes: [],
    })
    const month = monthReport(data, '2026-11', TODAY, BANK.loadedThrough)
    expect(saved.report).toEqual(month)
    expect(saved.report.saved).toBe(50000)
    expect(savingsRate(saved.report)).toEqual({ kind: 'share', share: 0.5 })
    expect(saved.report.expense.entries).toBe(2)
    expect(saved.problem).toBeNull()
    expect(saved.pending).toEqual([])
  })

  it('записи доведены не до конца месяца — предварительно, с причиной', () => {
    const accounts = [{ ...BANK, loadedThrough: '2026-11-20' }]
    const { saved } = loaded([entry('income', 1000, '2026-11-05')], [spend(300, '2026-11-20')], { accounts })
    expect(saved.pending).toEqual(['записи доведены по 20.11.2026 — по счёту «Синий банк»'])
  })

  it('доход не внесён — причина, а не ноль', () => {
    const { saved } = loaded([], [spend(300, '2026-11-20')])
    expect(saved.report.saved).toBeNull()
    expect(saved.problem).toBe('доход не внесён')
  })

  it('расход записан итогом за период — причина', () => {
    const { date: _date, ...rest } = spend(5000, '2026-11-01', { accountId: 'old' })
    const total: Entry = { ...rest, period: { from: '2026-11-01', to: '2026-11-30' } }
    const { saved } = loaded([total], [entry('income', 1000, '2026-11-20')])
    expect(saved.report.saved).toBeNull()
    expect(saved.problem).toContain('итогом за период')
  })
})

describe('самая крупная трата', () => {
  const roomSpend: RoomSpend = {
    id: 'dinner',
    updatedAt: AT,
    eventId: EVENT.id,
    date: '2026-11-10',
    title: 'Ужин',
    payerId: ME.id,
    amount: 600000,
    split: [
      { personId: 'me', share: 100000 },
      { personId: 'anya', share: 500000 },
    ],
  }
  const debts = { people: [ME, ANYA], rooms: [ROOM], roomEvents: [EVENT], roomSpends: [roomSpend] }

  it('сравнивается своя доля, а не вся сумма', () => {
    const shared = spend(6000, '2026-11-10', { refs: ['dinner'] })
    const own = spend(1500, '2026-11-12')
    expect(loaded([], [shared, own], debts).largest?.spend?.entry.id).toBe(own.id)

    const alone = loaded([], [shared], debts).largest?.spend
    expect(alone?.money).toEqual({ amount: 100000, currency: 'RUB' })
  })

  it('возврат долга на большую сумму не побеждает, а один он — не трата', () => {
    const loans = [{ id: 'loan', updatedAt: AT, personId: 'anya', direction: 'borrowed' as const, money: { amount: 900000, currency: 'RUB' }, date: '2026-10-01' }]
    const back = spend(9000, '2026-11-10', { refs: ['loan'], bankText: 'Анна П.' })
    const own = spend(100, '2026-11-12', { bankText: 'Ромашка' })
    const was = [spend(1, '2026-10-01', { bankText: 'Василёк' })]
    const brought = loaded(was, [back, own], { ...debts, loans })
    expect(brought.largest?.spend?.entry.id).toBe(own.id)
    expect(brought.place).toMatchObject({ name: 'Ромашка', others: 0 })
    expect(loaded(was, [back], { ...debts, loans })).toMatchObject({ largest: null, place: null })
  })

  it('в валюте записи, сравнение — в валюте итогов; без курса — названы числом', () => {
    const rates: Rate[] = [{ id: 'r', updatedAt: AT, date: '2026-11-10', from: 'USD', to: 'RUB', rate: 90, source: 'manual' }]
    const dollars = spend(20, '2026-11-12', { money: { amount: 2000, currency: 'USD' } })
    const early = spend(500, '2026-11-01', { money: { amount: 50000, currency: 'USD' } })
    const own = spend(1500, '2026-11-12')
    expect(loaded([], [own, dollars, early], { rates }).largest).toMatchObject({
      spend: { entry: { id: dollars.id }, money: { amount: 2000, currency: 'USD' } },
      noRate: 1,
    })
    expect(loaded([], [early], { rates }).largest).toEqual({ spend: null, noRate: 1 })
  })

  it('трат не пришло — строки нет', () => {
    expect(loaded([], [entry('income', 1000, '2026-11-05')]).largest).toBeNull()
  })
})

describe('новое место', () => {
  const was = [spend(100, '2026-10-01', { bankText: 'РОМАШКА 100.00 RUB' })]

  it('получатель, которого не было: сколько раз, на сколько и сколько ещё', () => {
    const came = [
      spend(700, '2026-11-01', { bankText: 'Ромашка 700' }),
      spend(300, '2026-11-02', { bankText: 'Василёк 300' }),
      spend(200, '2026-11-03', { bankText: 'ВАСИЛЁК 200.00' }),
      spend(400, '2026-11-04', { bankText: 'Лютик' }),
      spend(900, '2026-11-05'),
    ]
    expect(loaded(was, came).place).toEqual({ name: 'Василёк', count: 2, amount: 50000, noRate: 0, others: 1 })
  })

  it('все знакомые — строки нет; удалённая операция знакомства не даёт', () => {
    const came = [spend(700, '2026-11-01', { bankText: 'Ромашка 700' })]
    expect(loaded(was, came).place).toBeNull()
    const gone = spend(1, '2026-10-02', { bankText: 'Лютик', deleted: true })
    expect(loaded([...was, gone], [spend(5, '2026-11-01', { bankText: 'Лютик' })]).place?.name).toBe('Лютик')
  })

  it('первая выписка вся новая — строки нет', () => {
    expect(loaded([spend(5, '2026-10-01')], [spend(700, '2026-11-01', { bankText: 'Ромашка' })]).place).toBeNull()
  })

  it('новый отправитель дохода и перевод — не место', () => {
    const came = [
      entry('income', 1000, '2026-11-01', { bankText: 'ООО Лютик' }),
      entry('transfer', 1000, '2026-11-01', { bankText: 'Копилка' }),
    ]
    expect(loaded(was, came).place).toBeNull()
  })

  it('без курса — имя и сколько раз, после посчитанных', () => {
    const dollars = spend(1, '2026-11-01', { money: { amount: 99900, currency: 'USD' }, bankText: 'Shop Lily' })
    expect(loaded(was, [dollars]).place).toEqual({ name: 'Shop Lily', count: 1, amount: null, noRate: 1, others: 0 })
    expect(loaded(was, [dollars, spend(5, '2026-11-02', { bankText: 'Лютик' })]).place).toMatchObject({ name: 'Лютик', others: 1 })
  })
})

describe('выросло', () => {
  const past = ['08', '09', '10'].flatMap((month) => [
    spend(1000, `2026-${month}-10`, { categoryId: 'food' }),
    spend(500, `2026-${month}-11`, { categoryId: 'fun' }),
  ])

  it('первая категория, где стало больше обычного, — даже если сильнее изменилась другая', () => {
    const came = [spend(100, '2026-11-10', { categoryId: 'food' }), spend(800, '2026-11-11', { categoryId: 'fun' })]
    expect(loaded(past, came).grown?.row).toMatchObject({ categoryId: 'fun', now: 80000, usual: 50000, months: 3 })
  })

  it('больше обычного нет или прошлых месяцев мало — строки нет', () => {
    const less = [spend(100, '2026-11-10', { categoryId: 'food' })]
    expect(loaded(past, less).grown).toBeNull()
    expect(loaded(past.slice(2), [spend(9000, '2026-11-10', { categoryId: 'food' })]).grown).toBeNull()
  })
})

describe('сравнение без неучтённых месяцев (Р-109)', () => {
  const off = (month: string): Note => ({ id: `off-${month}`, updatedAt: AT, about: 'month', date: `${month}-01`, text: '' })
  const past = [
    ...['06', '07', '08', '09'].map((month) => spend(500, `2026-${month}-10`, { categoryId: 'fun' })),
    spend(10, '2026-10-10', { categoryId: 'fun' }),
  ]
  const came = () => [spend(450, '2026-11-11', { categoryId: 'fun' })]

  it('отмечен прошлый месяц — в «обычно» его нет', () => {
    expect(loaded(past, came()).grown).toMatchObject({ row: { usual: 40200, months: 5 }, off: [] })
    // Без октября обычное — 500, и 450 — уже не больше.
    expect(loaded(past, came(), { notes: [off('2026-10')] }).grown).toBeNull()
    const more = [spend(900, '2026-11-11', { categoryId: 'fun' })]
    expect(loaded(past, more, { notes: [off('2026-10')] }).grown).toMatchObject({ row: { usual: 50000, months: 4 }, off: ['2026-10'] })
  })

  it('загружено в сам отмеченный месяц — сравнения нет, остальное на месте', () => {
    const brought = loaded(past, came(), { notes: [off('2026-11')] })
    expect(brought.grown).toBeNull()
    expect(brought.largest?.spend?.money.amount).toBe(45000)
  })
})

describe('чеки нашли операцию', () => {
  it('связанный с пришедшей считается; связанный раньше, удалённый и операция «по чеку» — нет', () => {
    const old = spend(100, '2026-10-20')
    const came = spend(300, '2026-11-20')
    const gone = spend(400, '2026-11-21')
    const byReceipt = spend(50, '2026-11-22', { note: 'Ромашка · по чеку' })
    const receipts = [
      receipt('old', 100, '2026-10-20', { entryId: old.id }),
      receipt('now', 300, '2026-11-20', { entryId: came.id }),
      receipt('gone', 400, '2026-11-21', { entryId: gone.id, deleted: true }),
      receipt('made', 50, '2026-11-22', { entryId: byReceipt.id }),
      receipt('waits', 60, '2026-11-22'),
    ]
    expect(loaded([old], [came, gone, byReceipt], { receipts }).receipts).toBe(1)
    expect(loaded([old], [came], { receipts: receipts.slice(0, 1) }).receipts).toBe(0)
  })
})

describe('большая выписка', () => {
  it('пять тысяч операций, все с новыми получателями и чеками, — не квадратичный проход', () => {
    const letters = 'абвгдежзик'
    const nameOf = (at: number) => `Лавка ${[...String(at).padStart(4, '0')].map((each) => letters[Number(each)]).join('')}`
    const size = 5000
    const was = Array.from({ length: size }, (_, at) => spend(1, '2026-10-10', { bankText: `Старая ${nameOf(at)}` }))
    const came = Array.from({ length: size }, (_, at) => spend(at + 1, '2026-11-10', { bankText: nameOf(at) }))
    const receipts = came.map((each, at) => receipt(`r-${at}`, at + 1, '2026-11-10', { entryId: each.id }))

    // Обращения к полю считаются, а не секунды: машина проверки бывает занята.
    let reads = 0
    const counted = came.map((each) =>
      Object.defineProperty({ ...each }, 'id', { enumerable: true, get: () => ((reads += 1), each.id) }),
    )
    const brought = loaded(was, counted, { receipts })
    expect(brought.place?.others).toBe(size - 1)
    expect(brought.receipts).toBe(size)
    expect(reads).toBeLessThan(size * 50)
  })
})
