import { describe, expect, it } from 'vitest'
import type {
  Currency,
  Entry,
  Person,
  Receipt,
  Room,
  RoomEvent,
  RoomSpend,
  RoomTransfer,
  SpecialPeriod,
} from '../app/model.ts'
import { removed, setClosed } from '../modules/debts/records.ts'
import type { DebtsData } from '../modules/debts/summary.ts'
import { monthReport, monthSpecials, overUsual } from '../modules/ledger/month.ts'
import { monthBasket } from '../modules/receipts/basket.ts'
import { friendShares, friendSum, hintsOfMonth, hintToWrite, transferHints } from './friend-shares.ts'
import { monthData } from './month-data.ts'
import { RECEIPT_DAYS } from './receipt-links.ts'
import { ownLines } from './receipt-split.ts'

/** Люди, комнаты и суммы выдуманы: код публичный (CLAUDE.md, «Личные данные»). */
const AT = '2026-10-20T10:00:00.000Z'
const RUB: Currency = { id: 'c1', updatedAt: AT, code: 'RUB', name: 'Рубль', decimals: 2, order: 0 }
const USD: Currency = { id: 'c2', updatedAt: AT, code: 'USD', name: 'Доллар', decimals: 2, order: 1 }

const ANYA = 'person-anya'
const BORYA = 'person-borya'
const VERA = 'person-vera'
const ALL = [ANYA, BORYA, VERA]

const people: Person[] = [
  { id: ANYA, updatedAt: AT, name: 'Аня', self: true },
  { id: BORYA, updatedAt: AT, name: 'Боря' },
  { id: VERA, updatedAt: AT, name: 'Вера' },
]
const room: Room = { id: 'room-1', updatedAt: AT, name: 'Лето', currency: 'RUB', personIds: ALL }
const event: RoomEvent = { id: 'event-1', updatedAt: AT, roomId: room.id, name: 'Корт', date: '2026-09-12', personIds: ALL }

/** Ужин на троих за 3 000: заплатил Боря, доля Ани — 1 000. */
const dinner: RoomSpend = {
  id: 'spend-1',
  updatedAt: AT,
  eventId: event.id,
  date: '2026-09-12',
  title: 'Ужин',
  payerId: BORYA,
  amount: 300000,
  split: ALL.map((personId) => ({ personId })),
}
const transfer: RoomTransfer = {
  id: 'tr-1',
  updatedAt: AT,
  roomId: room.id,
  date: '2026-10-05',
  fromId: ANYA,
  toId: BORYA,
  amount: 100000,
}

const debts = (over: Partial<DebtsData> = {}): DebtsData => ({
  people,
  rooms: [room],
  roomEvents: [event],
  roomSpends: [dinner],
  roomTransfers: [transfer],
  loans: [],
  repayments: [],
  ...over,
})

/** Перевод Боре в октябре: 1 000. */
const sent = (over: Partial<Entry> = {}): Entry => ({
  id: 'e-sent',
  updatedAt: AT,
  kind: 'expense',
  accountId: 'acc',
  money: { amount: 100000, currency: 'RUB' },
  date: '2026-10-05',
  ...over,
})

type Given = { debts?: DebtsData; receipts?: Receipt[]; specials?: SpecialPeriod[] }

const data = (entries: Entry[], given: Given = {}) =>
  monthData({
    entries,
    currencies: [RUB, USD],
    rates: [],
    base: 'RUB',
    debts: given.debts ?? debts(),
    receipts: given.receipts ?? [],
    specials: given.specials ?? [],
    notes: [],
  })

/** Расход сентября и октября — в рублях, как в таблице задачи. */
const both = (entries: Entry[], given: Given = {}) =>
  ['2026-09', '2026-10'].map((month) => monthReport(data(entries, given), month).expense.amount / 100)

describe('платил другой — своя доля в расходе в день траты (Р-74)', () => {
  it('перевода нет — доля в месяце траты', () => {
    expect(both([])).toEqual([1000, 0])
    expect(monthReport(data([]), '2026-09').expense).toEqual({
      amount: 100000,
      entries: 0,
      friends: { amount: 100000, count: 1 },
      missing: [],
    })
  })

  it('перевод не связан — считается вторым расходом, пока его не связали', () => {
    expect(both([sent()])).toEqual([1000, 1000])
  })

  it('перевод связан с переводом комнаты — ноль, доля остаётся в месяце траты', () => {
    expect(both([sent({ refs: [transfer.id] })])).toEqual([1000, 0])
  })

  it('операция связана с самой тратой — считает она, второй раз доля не добавляется', () => {
    expect(both([sent({ refs: [dinner.id] })])).toEqual([0, 1000])
    expect(friendShares([sent({ refs: [dinner.id] })], debts(), [])).toEqual([])
  })

  it('я заплатил 3 000 и друг 3 000 на троих — в расходе 2 000', () => {
    const mine: RoomSpend = { ...dinner, id: 'spend-2', payerId: ANYA }
    const paid = sent({ id: 'e-paid', money: { amount: 300000, currency: 'RUB' }, date: '2026-09-13', refs: [mine.id] })
    expect(both([paid], { debts: debts({ roomSpends: [dinner, mine], roomTransfers: [] }) })).toEqual([2000, 0])
  })

  it('связь удалённой операции, дохода и перевода между своими счетами доли не отнимает', () => {
    for (const over of [{ deleted: true }, { kind: 'income' as const }, { kind: 'transfer' as const }]) {
      expect(friendShares([sent({ refs: [dinner.id], ...over })], debts(), [])).toHaveLength(1)
    }
  })

  it('удалили трату, событие или комнату — доли нет; закрытая комната считается', () => {
    expect(both([], { debts: debts({ roomSpends: [removed(dinner)] }) })).toEqual([0, 0])
    expect(both([], { debts: debts({ roomEvents: [removed(event)] }) })).toEqual([0, 0])
    expect(both([], { debts: debts({ rooms: [removed(room)] }) })).toEqual([0, 0])
    expect(both([], { debts: debts({ rooms: [setClosed(room, true)] }) })).toEqual([1000, 0])
  })

  it('доля ноль, меня в трате нет или нет пометки «это я» — добавлять нечего', () => {
    const none: RoomSpend = { ...dinner, split: [{ personId: ANYA, share: 0 }, { personId: BORYA }] }
    const without: RoomSpend = { ...dinner, split: [{ personId: BORYA }, { personId: VERA }] }
    expect(friendShares([], debts({ roomSpends: [none, without] }), [])).toEqual([])
    const noSelf = people.map(({ self: _self, ...rest }) => rest)
    expect(friendShares([], debts({ people: noSelf }), [])).toEqual([])
  })

  it('у валюты комнаты нет курса — доля названа среди «нет курса», а не нулём', () => {
    const report = monthReport(data([], { debts: debts({ rooms: [{ ...room, currency: 'USD' }] }) }), '2026-09')
    expect(report.expense).toEqual({
      amount: 0,
      entries: 0,
      missing: [{ currency: 'USD', date: '2026-09-12', count: 1 }],
    })
  })

  it('трата внутри особого периода — особая', () => {
    const trip: SpecialPeriod = { id: 'p1', updatedAt: AT, from: '2026-09-10', to: '2026-09-14', title: 'Поездка к морю' }
    const shown = data([], { specials: [trip] })
    const report = monthReport(shown, '2026-09')
    expect(report.specialExpense.amount).toBe(100000)
    expect(report.usualExpense.amount).toBe(0)
    expect(monthSpecials(shown, '2026-09').periods[0]?.sum.friends).toEqual({ amount: 100000, count: 1 })
  })

  it('в операции месяца доли не попадают: это расчёт, а не запись', () => {
    const entries = [sent()]
    expect(data(entries).entries).toBe(entries)
  })
})

describe('операция, похожая на перевод другу (Р-75)', () => {
  /** Подсказки одной строкой: перевод ← операции, и есть ли кнопка. */
  const pairs = (entries: Entry[], base = debts(), receipts: Receipt[] = []) =>
    transferHints(entries, base, receipts).map((each) => ({
      transfer: each.transfer.id,
      entries: each.entries.map((entry) => entry.id),
      only: each.only?.id ?? null,
    }))
  const one = [{ transfer: transfer.id, entries: ['e-sent'], only: 'e-sent' }]

  it('та же сумма, валюта и день с допуском — пара найдена', () => {
    expect(pairs([sent()])).toEqual(one)
    // Перевод 05.10, допуск — RECEIPT_DAYS в обе стороны.
    expect(RECEIPT_DAYS).toBe(2)
    expect(pairs([sent({ date: '2026-10-07' })])).toEqual(one)
    expect(pairs([sent({ date: '2026-10-03' })])).toEqual(one)
  })

  it('закрытая комната — тоже: рассчитались, а операция не связана', () => {
    expect(pairs([sent()], debts({ rooms: [setClosed(room, true)] }))).toEqual(one)
  })

  it('другая сумма, валюта, день дальше допуска, не расход, итог периода, удалённая — не найдена', () => {
    const { date: _date, ...period } = sent({ period: { from: '2026-10-01', to: '2026-10-31' } })
    for (const entry of [
      sent({ money: { amount: 100001, currency: 'RUB' } }),
      sent({ money: { amount: 100000, currency: 'USD' } }),
      sent({ date: '2026-10-08' }),
      sent({ date: '2026-10-09' }),
      sent({ date: '2026-10-02' }),
      sent({ kind: 'income' }),
      sent({ kind: 'transfer' }),
      sent({ deleted: true }),
      period,
    ]) {
      expect(pairs([entry])).toEqual([])
    }
  })

  it('перевод мне, чужой, удалённый или в удалённой комнате — не найдена', () => {
    for (const over of [{ fromId: BORYA, toId: ANYA }, { fromId: VERA }, { deleted: true as const }]) {
      expect(pairs([sent()], debts({ roomTransfers: [{ ...transfer, ...over }] }))).toEqual([])
    }
    expect(pairs([sent()], debts({ rooms: [removed(room)] }))).toEqual([])
  })

  it('связано уже одно из двух — не найдена', () => {
    expect(pairs([sent({ refs: ['loan-1'] })])).toEqual([])
    expect(pairs([sent(), sent({ id: 'e-other', date: '2026-11-20', refs: [transfer.id] })])).toEqual([])
    // Связь удалённой операции перевод не занимает.
    expect(pairs([sent(), sent({ id: 'e-other', refs: [transfer.id], deleted: true })])).toEqual(one)
  })

  it('операция с чеком — покупка, а не перевод', () => {
    const receipt: Receipt = {
      id: 'r-1',
      updatedAt: AT,
      date: '2026-10-05',
      shop: 'Лавка «Ромашка»',
      accountId: 'acc',
      total: { amount: 100000, currency: 'RUB' },
      lines: [{ text: 'МЯЧИ', qty: 1, unit: 'pcs', sum: 100000 }],
      entryId: 'e-sent',
      ext: 'x2',
    }
    expect(pairs([sent()], debts(), [receipt])).toEqual([])
    expect(pairs([sent()], debts(), [removed(receipt)])).toEqual(one)
  })

  it('в комнате нет доли, посчитанной расходом, или пометки «это я» — показывать нечего', () => {
    expect(pairs([sent()], debts({ roomSpends: [{ ...dinner, payerId: ANYA }] }))).toEqual([])
    expect(pairs([sent()], debts({ people: people.map(({ self: _self, ...rest }) => rest) }))).toEqual([])
    // Доля есть, но в другой комнате: этот перевод её не возвращает.
    const other: Room = { ...room, id: 'room-2', name: 'Зима' }
    expect(pairs([sent()], debts({ rooms: [room, other], roomTransfers: [{ ...transfer, roomId: other.id }] }))).toEqual([])
  })

  it('две подходящие операции — строка есть, кнопки нет', () => {
    const [hint] = transferHints([sent(), sent({ id: 'e-two', date: '2026-10-06' })], debts(), [])
    expect(hint?.entries).toHaveLength(2)
    expect(hint?.only).toBeNull()
  })

  it('два перевода на одну операцию — кнопки нет ни у одного; связали один — второй ждёт свою', () => {
    const second: RoomTransfer = { ...transfer, id: 'tr-2', toId: VERA }
    const base = debts({ roomTransfers: [transfer, second] })
    expect(transferHints([sent()], base, []).map((each) => [each.transfers, each.only])).toEqual([[2, null], [2, null]])
    const linked = [sent({ refs: [transfer.id] }), sent({ id: 'e-two' })]
    expect(pairs(linked, base)).toEqual([{ transfer: 'tr-2', entries: ['e-two'], only: 'e-two' }])
  })

  it('показана в месяце операции, а не перевода', () => {
    const base = debts({ roomTransfers: [{ ...transfer, date: '2026-09-30' }] })
    const hints = transferHints([sent({ date: '2026-10-01' })], base, [])
    expect(hintsOfMonth(hints, '2026-10')).toHaveLength(1)
    expect(hintsOfMonth(hints, '2026-09')).toEqual([])
  })

  it('«Связать» — операция получает связь, расход меньше на перевод, строки нет', () => {
    const made = hintToWrite('e-sent', transfer.id, { entries: [sent({ note: 'Боре' })], debts: debts(), receipts: [] }, 'сейчас')
    expect(made).toEqual({ entry: sent({ note: 'Боре', refs: [transfer.id], updatedAt: 'сейчас' }) })
    if (!('entry' in made)) return
    expect(both([sent()])).toEqual([1000, 1000])
    expect(both([made.entry])).toEqual([1000, 0])
    expect(pairs([made.entry])).toEqual([])
  })

  it('пока строка висела, записи изменились — не пишется, и сказано почему', () => {
    const write = (entries: Entry[], base = debts()) =>
      hintToWrite('e-sent', transfer.id, { entries, debts: base, receipts: [] }, 'сейчас')
    expect(write([])).toEqual({ problem: 'операции больше нет' })
    expect(write([sent({ deleted: true })])).toEqual({ problem: 'операции больше нет' })
    expect(write([sent({ refs: ['loan-1'] })])).toEqual({ problem: 'операция уже связана' })
    const changed = { problem: 'записи изменились — проверьте связь в «Операциях»' }
    expect(write([sent()], debts({ roomTransfers: [] }))).toEqual(changed)
    expect(write([sent(), sent({ id: 'e-other', refs: [transfer.id] })])).toEqual(changed)
    expect(write([sent({ money: { amount: 5, currency: 'RUB' } })])).toEqual(changed)
  })
})

describe('что уйдёт из расхода вместе с тратой друга (Р-75)', () => {
  it('сумма своих долей названных трат; своей или уже связанной траты в ней нет', () => {
    const second: RoomSpend = { ...dinner, id: 'spend-2', amount: 60000 }
    const mine: RoomSpend = { ...dinner, id: 'spend-3', payerId: ANYA }
    const base = debts({ roomSpends: [dinner, second, mine] })
    expect(friendSum([dinner.id, second.id, mine.id], [], base, [])).toEqual({ count: 2, amount: 120000 })
    expect(friendSum([dinner.id], [], base, [])).toEqual({ count: 1, amount: 100000 })
    expect(friendSum([mine.id], [], base, [])).toBeNull()
    expect(friendSum([dinner.id], [sent({ refs: [dinner.id] })], base, [])).toBeNull()
  })
})

describe('чек друга (Р-74)', () => {
  const receipt: Receipt = {
    id: dinner.id,
    updatedAt: AT,
    date: '2026-09-12',
    shop: 'Кафе «Ромашка»',
    accountId: 'acc',
    total: { amount: 300000, currency: 'RUB' },
    categoryId: 'food',
    lines: [{ text: 'УЖИН', qty: 1, unit: 'pcs', sum: 300000 }],
    ext: 'x1',
  }

  it('категория — от чека; чек удалён или категории у него нет — «Без категории»', () => {
    const { categoryId: _categoryId, ...plain } = receipt
    expect(friendShares([], debts(), [receipt])[0]?.categoryId).toBe('food')
    expect(friendShares([], debts(), [removed(receipt)])[0]).not.toHaveProperty('categoryId')
    expect(friendShares([], debts(), [plain])[0]).not.toHaveProperty('categoryId')

    // Прошлые месяцы — со своими тратами «Кафе», эта категория в них не встречалась.
    const past = ['2026-06-10', '2026-07-10', '2026-08-10'].map((date) => sent({ id: date, date, categoryId: 'cafe' }))
    expect(overUsual(data(past, { receipts: [receipt] }), '2026-09').fresh).toEqual([{ categoryId: 'food', now: 100000 }])
  })

  it('операция чека всё же есть — считает она, один раз', () => {
    const paid = sent({ id: 'e-check', money: receipt.total, date: '2026-09-12' })
    const linked = { ...receipt, entryId: paid.id }
    expect(friendShares([paid], debts(), [linked])).toEqual([])
    expect(both([paid], { receipts: [linked] })).toEqual([1000, 0])
    // Операцию удалили — доля снова считается сама.
    expect(both([{ ...paid, deleted: true }], { receipts: [linked] })).toEqual([1000, 0])
  })

  it('«Корзина» берёт от него ту же долю, что и расход', () => {
    const ctx = { base: 'RUB', currencies: [RUB], rates: [] }
    const basket = monthBasket([receipt], '2026-09', ctx, ownLines([receipt], debts()))
    expect(basket).toMatchObject({ total: 100000, receipts: 1, shared: 1, notMine: 0 })
    expect(basket.total).toBe(monthReport(data([], { receipts: [receipt] }), '2026-09').expense.amount)
  })
})
