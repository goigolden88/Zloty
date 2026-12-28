import { describe, expect, it } from 'vitest'
import type { Account, Currency, Entry, Loan, Person, Receipt, Room, RoomEvent, RoomSpend, RoomTransfer } from '../app/model.ts'
import { removed, updateSpend } from '../modules/debts/records.ts'
import type { DebtsData } from '../modules/debts/summary.ts'
import { monthReport, type MonthData } from '../modules/ledger/month.ts'
import { entryLinks, ownShares as sharesFor } from './shares.ts'
import { debtsForReport as reportFor } from './debts-report.ts'
import { mergeEntries } from './entry-merge.ts'
import { monthData } from './month-data.ts'
import { linkReceipts, unlinkToWrite } from './receipt-links.ts'
import { unsplitToWrite } from './receipt-split.ts'

/** Без чеков: числа ручных связей от них не зависят — проверки прежние. */
const ownShares = (entries: Entry[], base: DebtsData) => sharesFor(entries, base, [])
const debtsForReport = (input: Omit<Parameters<typeof reportFor>[0], 'receipts'>) => reportFor({ ...input, receipts: [] })

/** Люди, комнаты и суммы выдуманы: код публичный (CLAUDE.md, «Личные данные»). */
const AT = '2026-09-20T10:00:00.000Z'
const RUB: Currency = { id: 'c1', updatedAt: AT, code: 'RUB', name: 'Рубль', decimals: 2, order: 0 }
const USD: Currency = { id: 'c2', updatedAt: AT, code: 'USD', name: 'Доллар', decimals: 2, order: 1 }

const ANYA = 'person-anya'
const BORYA = 'person-borya'
const VERA = 'person-vera'

const people: Person[] = [
  { id: ANYA, updatedAt: AT, name: 'Аня', self: true },
  { id: BORYA, updatedAt: AT, name: 'Боря' },
  { id: VERA, updatedAt: AT, name: 'Вера' },
]

const room: Room = { id: 'room-1', updatedAt: AT, name: 'Лето', currency: 'RUB', personIds: [ANYA, BORYA, VERA] }
const event: RoomEvent = {
  id: 'event-1',
  updatedAt: AT,
  roomId: 'room-1',
  name: 'Корт',
  date: '2026-09-12',
  personIds: [ANYA, BORYA, VERA],
}

/** Ужин на троих за 3 000: заплатила Аня, своя доля — 1 000. */
const spend: RoomSpend = {
  id: 'spend-1',
  updatedAt: AT,
  eventId: 'event-1',
  date: '2026-09-12',
  title: 'Ужин',
  payerId: ANYA,
  amount: 300000,
  split: [{ personId: ANYA }, { personId: BORYA }, { personId: VERA }],
}

const loan: Loan = {
  id: 'loan-1',
  updatedAt: AT,
  personId: BORYA,
  direction: 'lent',
  money: { amount: 500000, currency: 'RUB' },
  date: '2026-09-03',
}

function debts(over: Partial<DebtsData> = {}): DebtsData {
  return {
    people,
    rooms: [room],
    roomEvents: [event],
    roomSpends: [spend],
    roomTransfers: [],
    loans: [],
    repayments: [],
    ...over,
  }
}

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

describe('доля связанной операции (Р-31)', () => {
  it('операция без связи не трогается вовсе', () => {
    const plain = entry({ kind: 'expense', amount: 300000, date: '2026-09-12' })
    expect(ownShares([plain], debts()).amounts.size).toBe(0)
  })

  it('связана с тратой комнаты — в поток идёт своя доля, а не сумма банка', () => {
    const paid = entry({ kind: 'expense', amount: 300000, date: '2026-09-12', refs: ['spend-1'] })
    expect(ownShares([paid], debts()).amounts.get(paid.id)).toEqual({ amount: 100000, currency: 'RUB' })
  })

  it('платил не я — моей доли нет, и в поток не идёт ничего', () => {
    const his: RoomSpend = { ...spend, payerId: BORYA, split: [{ personId: BORYA }, { personId: VERA }] }
    const paid = entry({ kind: 'expense', amount: 300000, date: '2026-09-12', refs: ['spend-1'] })
    expect(ownShares([paid], debts({ roomSpends: [his] })).amounts.get(paid.id)).toEqual({
      amount: 0,
      currency: 'RUB',
    })
  })

  it('связей несколько — доли складываются', () => {
    const second: RoomSpend = { ...spend, id: 'spend-2', amount: 60000 }
    const paid = entry({ kind: 'expense', amount: 360000, date: '2026-09-12', refs: ['spend-1', 'spend-2'] })
    expect(ownShares([paid], debts({ roomSpends: [spend, second] })).amounts.get(paid.id)).toEqual({
      amount: 120000,
      currency: 'RUB',
    })
  })

  it('разовый долг, возврат и перевод комнаты — доля ноль: долги не поток (Р-05)', () => {
    const repayment = { id: 'rep-1', updatedAt: AT, loanId: 'loan-1', money: { amount: 200000, currency: 'RUB' }, date: '2026-09-20' }
    const transfer: RoomTransfer = {
      id: 'tr-1',
      updatedAt: AT,
      roomId: 'room-1',
      date: '2026-09-20',
      fromId: BORYA,
      toId: ANYA,
      amount: 100000,
    }
    const gave = entry({ kind: 'expense', amount: 500000, date: '2026-09-03', refs: ['loan-1'] })
    const back = entry({ kind: 'income', amount: 200000, date: '2026-09-20', refs: ['rep-1'] })
    const moved = entry({ kind: 'income', amount: 100000, date: '2026-09-20', refs: ['tr-1'] })

    const shares = ownShares([gave, back, moved], debts({ loans: [loan], repayments: [repayment], roomTransfers: [transfer] }))
    expect(shares.amounts.get(gave.id)?.amount).toBe(0)
    expect(shares.amounts.get(back.id)?.amount).toBe(0)
    expect(shares.amounts.get(moved.id)?.amount).toBe(0)
  })

  it('связь ведёт в никуда — операция считается целиком и называется', () => {
    const paid = entry({ kind: 'expense', amount: 300000, date: '2026-09-12', refs: ['spend-нет'] })
    const shares = ownShares([paid], debts())
    expect(shares.amounts.size).toBe(0)
    expect(shares.broken.map((each) => each.id)).toEqual([paid.id])
  })

  it('связи в разных валютах не складываются — операция считается целиком и называется', () => {
    const other: Room = { ...room, id: 'room-2', currency: 'USD' }
    const otherEvent: RoomEvent = { ...event, id: 'event-2', roomId: 'room-2' }
    const otherSpend: RoomSpend = { ...spend, id: 'spend-2', eventId: 'event-2' }
    const paid = entry({ kind: 'expense', amount: 300000, date: '2026-09-12', refs: ['spend-1', 'spend-2'] })

    const shares = ownShares(
      [paid],
      debts({ rooms: [room, other], roomEvents: [event, otherEvent], roomSpends: [spend, otherSpend] }),
    )
    expect(shares.amounts.size).toBe(0)
    expect(shares.mixed.map((each) => each.id)).toEqual([paid.id])
  })

  it('пометки «это я» нет — доли не считаются, и об этом сказано', () => {
    const paid = entry({ kind: 'expense', amount: 300000, date: '2026-09-12', refs: ['spend-1'] })
    const shares = ownShares([paid], debts({ people: people.map(({ self: _self, ...rest }) => rest) }))
    expect(shares.noSelf).toBe(true)
    expect(shares.amounts.size).toBe(0)
  })

  it('удалённая операция долей не получает', () => {
    const gone = entry({ kind: 'expense', amount: 300000, date: '2026-09-12', refs: ['spend-1'], deleted: true })
    expect(ownShares([gone], debts()).amounts.size).toBe(0)
  })
})

describe('одна трата — одна доля, сколько бы операций её ни оплатило (Р-72)', () => {
  const pay = (amount: number, over: Partial<Entry> = {}) =>
    entry({ kind: 'expense', amount, date: '2026-09-12', refs: ['spend-1'], ...over })
  const parts = (entries: Entry[], base = debts()) => {
    const { amounts } = ownShares(entries, base)
    return entries.map((each) => amounts.get(each.id)?.amount)
  }

  it('ужин 3 000 с карты и наличными, доля 1 000 — в расходе 1 000, а не 2 000', () => {
    const entries = [pay(200000), pay(100000)]
    const shares = ownShares(entries, debts()).amounts
    const data: MonthData = { entries, currencies: [RUB], rates: [], base: 'RUB', shares }
    expect(monthReport(data, '2026-09').expense.amount).toBe(100000)
  })

  it('доля делится по суммам, остаток копеек — самой крупной', () => {
    expect(parts([pay(10000), pay(290000)])).toEqual([3333, 96667])
  })

  it('валюты разные — поровну, и вместе всё равно ровно доля', () => {
    const odd: RoomSpend = { ...spend, amount: 300003 }
    const both = [pay(290000), pay(5000, { money: { amount: 5000, currency: 'USD' } })]
    const [one = 0, two = 0] = parts(both, debts({ roomSpends: [odd] }))
    expect(one + two).toBe(100001)
    expect(Math.abs(one - two)).toBe(1)
  })

  it('порядок записей на делёж не влияет: два устройства считают одинаково', () => {
    const odd: RoomSpend = { ...spend, amount: 300003 }
    const [a, b] = [pay(150000), pay(150000)]
    const base = debts({ roomSpends: [odd] })
    expect(parts([a, b], base)).toEqual(parts([b, a], base).reverse())
  })

  it('доход, удалённая и посчитанная целиком операции доли не отнимают', () => {
    const back = pay(100000, { kind: 'income' })
    const gone = pay(300000, { deleted: true })
    const lost = pay(300000, { refs: ['spend-1', 'нет'] })
    expect(parts([pay(300000), back, gone, lost])).toEqual([100000, 100000, undefined, undefined])
  })

  it('у операции две траты — делится только та, которую оплатили вдвоём', () => {
    const second: RoomSpend = { ...spend, id: 'spend-2', amount: 60000 }
    const both = pay(100000, { refs: ['spend-1', 'spend-2'] })
    expect(parts([both, pay(100000)], debts({ roomSpends: [spend, second] }))).toEqual([70000, 50000])
  })

  it('одна часть связана руками, другая — разделённым чеком: доля всё равно одна', () => {
    const card = entry({ kind: 'expense', amount: 200000, date: '2026-09-12' })
    const receipt: Receipt = {
      id: 'spend-1',
      updatedAt: AT,
      date: '2026-09-12',
      shop: 'Кафе «Ромашка»',
      accountId: 'acc',
      total: { amount: 300000, currency: 'RUB' },
      lines: [{ text: 'УЖИН', qty: 1, unit: 'pcs', sum: 300000 }],
      entryId: card.id,
      ext: 'x1',
    }
    const { amounts } = sharesFor([card, pay(100000)], debts(), [receipt])
    expect([...amounts.values()].map((each) => each.amount).sort()).toEqual([33333, 66667])
  })
})

describe('расход месяца берёт долю, а не сумму', () => {
  const paid = entry({ kind: 'expense', amount: 300000, date: '2026-09-12', refs: ['spend-1'], categoryId: 'food' })

  it('без долей расход равен сумме банка', () => {
    const data: MonthData = { entries: [paid], currencies: [RUB], rates: [], base: 'RUB' }
    expect(monthReport(data, '2026-09').expense.amount).toBe(300000)
  })

  it('с долями — только своя тысяча', () => {
    const data: MonthData = {
      entries: [paid],
      currencies: [RUB],
      rates: [],
      base: 'RUB',
      shares: ownShares([paid], debts()).amounts,
    }
    expect(monthReport(data, '2026-09').expense.amount).toBe(100000)
    // Операция из счёта не пропала: она посчитана, просто своей долей.
    expect(monthReport(data, '2026-09').expense.entries).toBe(1)
  })
})

describe('числа долгов для отчёта месяца (Р-31)', () => {
  const paid = entry({ kind: 'expense', amount: 300000, date: '2026-09-12', refs: ['spend-1'], categoryId: 'food' })
  const data: MonthData = {
    entries: [paid],
    currencies: [RUB, USD],
    rates: [],
    base: 'RUB',
    shares: ownShares([paid], debts()).amounts,
  }

  it('называет, сколько не вошло в расход и по скольким операциям', () => {
    const out = debtsForReport({ month: '2026-09', entries: [paid], debts: debts(), data })
    expect(out.cut).toEqual({ amount: 200000, entries: 1 })
  })

  it('чужие доли других месяцев сюда не входят: их нет и в расходе этого месяца', () => {
    // Трата своя: одну на двоих операции теперь делят (Р-72).
    const other: RoomSpend = { ...spend, id: 'spend-2', date: '2026-08-12' }
    const before = entry({ kind: 'expense', amount: 300000, date: '2026-08-12', refs: ['spend-2'] })
    const base = debts({ roomSpends: [spend, other] })
    const out = debtsForReport({ month: '2026-09', entries: [before, paid], debts: base, data })
    expect(out.cut).toEqual({ amount: 200000, entries: 1 })
  })

  it('возврат — не чужая доля: за компанию 2 000 по одной, а 1 000 пришло своей строкой', () => {
    const back: RoomTransfer = {
      id: 'tr-1',
      updatedAt: AT,
      roomId: 'room-1',
      date: '2026-09-20',
      fromId: BORYA,
      toId: ANYA,
      amount: 100000,
    }
    const returned = entry({ kind: 'income', amount: 100000, date: '2026-09-20', refs: ['tr-1'] })
    const entries = [paid, returned]
    const base = debts({ roomTransfers: [back] })
    const out = debtsForReport({ month: '2026-09', entries, debts: base, data })
    expect(out.cut).toEqual({ amount: 200000, entries: 1 })
    expect(out.moved.came).toEqual({ amount: 100000, entries: 1, missing: [] })
    expect(out.moved.went).toEqual({ amount: 0, entries: 0, missing: [] })

    // Он же — не доход: другого прихода нет, и доход не внесён.
    const report = monthReport({ ...data, entries, shares: ownShares(entries, base).amounts }, '2026-09')
    expect(report.savedProblem).toBe('no-income')
    expect(report.income.entries).toBe(0)
  })

  it('дал в долг — ушло, и тоже не за компанию; без курса — названо', () => {
    const gave = entry({ kind: 'expense', amount: 500000, date: '2026-09-03', refs: ['loan-1'] })
    const dollars: Entry = { ...gave, id: 'в-долларах', money: { amount: 5000, currency: 'USD' } }
    const out = debtsForReport({ month: '2026-09', entries: [gave, dollars], debts: debts({ loans: [loan] }), data })
    expect(out.cut).toEqual({ amount: 0, entries: 0 })
    expect(out.moved.went).toEqual({
      amount: 500000,
      entries: 1,
      missing: [{ currency: 'USD', date: '2026-09-03', count: 1 }],
    })
  })

  it('долг и чужая доля без курса — названы; своя трата целиком курса не просит', () => {
    const dollars: Room = { ...room, currency: 'USD' }
    const card = entry({ kind: 'expense', amount: 0, date: '2026-09-12', refs: ['spend-1'] })
    const abroad: Entry = { ...card, money: { amount: 300000, currency: 'USD' } }
    const shared = debtsForReport({ month: '2026-09', entries: [abroad], debts: debts({ rooms: [dollars] }), data })
    expect(shared.cut).toEqual({ amount: 0, entries: 0 })
    expect(shared.owedToMe).toBe(0)
    expect(shared.missing).toEqual([
      { currency: 'USD', date: '2026-09-12', count: 1 },
      { currency: 'USD', date: '2026-09-30', count: 1 },
    ])

    const mine: RoomSpend = { ...spend, split: [{ personId: ANYA }] }
    const alone = debts({ rooms: [dollars], roomSpends: [mine] })
    expect(debtsForReport({ month: '2026-09', entries: [abroad], debts: alone, data }).missing).toEqual([])
  })

  it('трату оплатили на стыке месяцев — каждый месяц вычитает свою часть доли', () => {
    const august = entry({ kind: 'expense', amount: 150000, date: '2026-08-31', refs: ['spend-1'] })
    const september = entry({ kind: 'expense', amount: 150000, date: '2026-09-01', refs: ['spend-1'] })
    const entries = [august, september]
    const shown = { ...data, entries, shares: ownShares(entries, debts()).amounts }
    for (const month of ['2026-08', '2026-09']) {
      expect(debtsForReport({ month, entries, debts: debts(), data: shown }).cut).toEqual({ amount: 100000, entries: 1 })
      expect(monthReport(shown, month).expense.amount).toBe(50000)
    }
  })

  it('связь в никуда и «нет пометки» — только про операции этого месяца', () => {
    const lost = entry({ kind: 'expense', amount: 300000, date: '2026-08-12', refs: ['нет'] })
    const plain = entry({ kind: 'expense', amount: 300000, date: '2026-09-12' })
    expect(debtsForReport({ month: '2026-09', entries: [lost, plain], debts: debts(), data }).broken).toBe(0)
    expect(debtsForReport({ month: '2026-08', entries: [lost, plain], debts: debts(), data }).broken).toBe(1)
    const noSelf = debts({ people: people.map(({ self: _self, ...rest }) => rest) })
    expect(debtsForReport({ month: '2026-09', entries: [lost, plain], debts: noSelf, data }).noSelf).toBe(false)
    expect(debtsForReport({ month: '2026-08', entries: [lost, plain], debts: noSelf, data }).noSelf).toBe(true)
  })

  it('долг на конец месяца считает то, что уже случилось', () => {
    const out = debtsForReport({ month: '2026-09', entries: [paid], debts: debts({ loans: [loan] }), data })
    // 2 000 по комнате (Боря и Вера по 1 000) и 5 000 разовым долгом.
    expect(out.owedToMe).toBe(700000)
    expect(out.owedByMe).toBe(0)
  })

  it('и не считает того, что случится позже', () => {
    const later: Loan = { ...loan, id: 'loan-2', date: '2026-10-05' }
    const out = debtsForReport({ month: '2026-09', entries: [paid], debts: debts({ loans: [later] }), data })
    expect(out.owedToMe).toBe(200000)
  })

  it('перевод внутри месяца долг закрывает', () => {
    const back: RoomTransfer = {
      id: 'tr-1',
      updatedAt: AT,
      roomId: 'room-1',
      date: '2026-09-20',
      fromId: BORYA,
      toId: ANYA,
      amount: 100000,
    }
    const out = debtsForReport({ month: '2026-09', entries: [paid], debts: debts({ roomTransfers: [back] }), data })
    expect(out.owedToMe).toBe(100000)
  })

  it('долгов нет — всё по нулям, и отчёт о них промолчит', () => {
    const plain = entry({ kind: 'expense', amount: 300000, date: '2026-09-12' })
    const clean: MonthData = { entries: [plain], currencies: [RUB], rates: [], base: 'RUB' }
    const out = debtsForReport({
      month: '2026-09',
      entries: [plain],
      debts: debts({ rooms: [], roomEvents: [], roomSpends: [] }),
      data: clean,
    })
    expect(out).toMatchObject({ cut: { amount: 0, entries: 0 }, owedToMe: 0, owedByMe: 0, broken: 0, mixed: 0 })
  })
})

/**
 * Связь выводится из чека при каждом расчёте и нигде не записана: что бы
 * ни случилось с чеком, операцией или тратой, доля верна сразу.
 */
describe('доля операции разделённого чека (Р-69)', () => {
  const paid = entry({ kind: 'expense', amount: 300000, date: '2026-09-12', categoryId: 'food' })
  const receipt: Receipt = {
    id: 'receipt-1',
    updatedAt: AT,
    date: '2026-09-12',
    shop: 'Кафе «Ромашка»',
    accountId: 'acc',
    total: { amount: 300000, currency: 'RUB' },
    lines: [{ text: 'УЖИН', qty: 1, unit: 'pcs', sum: 300000 }],
    entryId: paid.id,
    ext: 'x1',
  }
  /** Трата чека: `id` — чека, моя доля — 1 200 из 3 000. */
  const shared: RoomSpend = {
    ...spend,
    id: receipt.id,
    title: receipt.shop,
    split: [
      { personId: ANYA, share: 120000 },
      { personId: BORYA, share: 180000 },
    ],
  }
  const divided = (over: Partial<DebtsData> = {}) => debts({ roomSpends: [spend, shared], ...over })

  const month = (entries: Entry[], base: DebtsData, receipts: Receipt[]) =>
    monthData({ entries, currencies: [RUB], rates: [], base: 'RUB', debts: base, receipts, specials: [], notes: [] })
  const expense = (entries: Entry[], base: DebtsData, receipts: Receipt[]) =>
    monthReport(month(entries, base, receipts), '2026-09').expense.amount

  it('в расход идёт своя доля, а `refs` операции пусты', () => {
    expect(sharesFor([paid], divided(), [receipt]).amounts.get(paid.id)).toEqual({ amount: 120000, currency: 'RUB' })
    expect(expense([paid], divided(), [receipt])).toBe(120000)
    expect(paid.refs).toBeUndefined()
    expect(entryLinks(divided(), [receipt])(paid)).toEqual({ refs: ['receipt-1'], byReceipt: true })
  })

  it('«Месяц» и отчёт месяца сходятся: доля и чужое вместе — сумма банка', () => {
    const data = month([paid], divided(), [receipt])
    const { cut } = reportFor({ month: '2026-09', entries: [paid], debts: divided(), receipts: [receipt], data })
    expect(cut).toEqual({ amount: 180000, entries: 1 })
    expect(monthReport(data, '2026-09').expense.amount + cut.amount).toBe(paid.money.amount)
  })

  it('ручная связь главнее: чек к ней ничего не добавляет', () => {
    const byHand = { ...paid, refs: ['spend-1'] }
    expect(expense([byHand], divided(), [receipt])).toBe(100000)
    // Руками связана с тратой самого чека — это она же, один раз.
    expect(expense([{ ...paid, refs: ['receipt-1'] }], divided(), [receipt])).toBe(120000)
    // И ручная связь, ведущая в никуда, чеком не подменяется: о ней сказано.
    expect(sharesFor([{ ...paid, refs: ['нет'] }], divided(), [receipt]).broken).toHaveLength(1)
  })

  it('чек отвязан — операция целиком', () => {
    const made = unlinkToWrite(receipt, AT)
    if ('problem' in made) throw new Error(made.problem)
    expect(expense([paid], divided(), [made.receipt])).toBe(300000)
  })

  it('деление снято — операция целиком, и связью в никуда это не называется', () => {
    const made = unsplitToWrite(receipt, divided())
    if ('problem' in made) throw new Error(made.problem)
    const after = divided({ roomSpends: [spend, made.spend] })
    expect(expense([paid], after, [receipt])).toBe(300000)
    expect(sharesFor([paid], after, [receipt]).broken).toEqual([])
  })

  it('событие или комнату траты удалили — деления нет, операция целиком', () => {
    expect(expense([paid], divided({ roomEvents: [removed(event)] }), [receipt])).toBe(300000)
    expect(expense([paid], divided({ rooms: [removed(room)] }), [receipt])).toBe(300000)
  })

  it('чек ждал выписку и привязался при импорте — доля работает сама', () => {
    const { entryId: _entryId, ...waiting } = receipt
    const incoming: Entry = { ...paid, id: 'из-выписки', date: '2026-09-13', ext: 'acc:1' }
    const account: Account = { id: 'acc', updatedAt: AT, name: 'Банк', currency: 'RUB', kind: 'savings', order: 0 }
    const made = linkReceipts({
      fresh: [],
      receipts: [waiting],
      others: new Set(),
      repeated: new Set(),
      entries: [],
      incoming: [incoming],
      accounts: [account],
      currencies: [RUB],
      categories: [],
      newId: () => 'новая',
      now: AT,
    })
    expect(made.linked).toBe(1)
    expect(expense([incoming], divided(), made.receipts)).toBe(120000)
  })

  it('две операции слиты — чек перешёл на оставшуюся, и доля с ним', () => {
    const statement: Entry = { ...paid, id: 'из-выписки', date: '2026-09-13', ext: 'acc:1' }
    const plan = mergeEntries(paid, statement, [receipt], AT)
    if ('problem' in plan) throw new Error(plan.problem)
    expect(plan.keep.id).toBe('из-выписки')
    expect(plan.keep.refs).toBeUndefined()
    expect(expense([plan.keep, plan.gone], divided(), plan.receipts)).toBe(120000)
  })

  it('трату поправили в комнате — берётся её доля, а не отметки чека', () => {
    const edited = updateSpend(shared, {
      ...shared,
      split: [
        { personId: ANYA, share: 50000 },
        { personId: BORYA, share: 250000 },
      ],
    })
    expect(expense([paid], divided({ roomSpends: [edited] }), [receipt])).toBe(50000)
  })

  it('чек удалён — операция целиком', () => {
    expect(expense([paid], divided(), [{ ...receipt, deleted: true }])).toBe(300000)
  })

  it('чек есть, но не разделён — числа как без чеков', () => {
    expect(expense([paid], debts(), [receipt])).toBe(300000)
    expect(sharesFor([paid], debts(), [receipt])).toEqual(sharesFor([paid], debts(), []))
  })

  it('пометки «это я» нет — операция целиком, и об этом сказано', () => {
    const noSelf = divided({ people: people.map(({ self: _self, ...rest }) => rest) })
    expect(sharesFor([paid], noSelf, [receipt])).toMatchObject({ noSelf: true })
    expect(expense([paid], noSelf, [receipt])).toBe(300000)
  })
})
