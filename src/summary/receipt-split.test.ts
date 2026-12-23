import { describe, expect, it } from 'vitest'
import type { Account, Currency, Entry, Person, Receipt, ReceiptLine, Room, RoomEvent, RoomSpend } from '../app/model.ts'
import { roomBalances } from '../modules/debts/balance.ts'
import { removed, setClosed, updateSpend } from '../modules/debts/records.ts'
import { spendProblem } from '../modules/debts/split.ts'
import { spreadDiscount } from '../modules/receipts/basket.ts'
import { importReceipts } from '../modules/receipts/import.ts'
import { unlinkedReceipts, withoutGoneEntry } from './receipt-links.ts'
import {
  defaultRoomName,
  eventChoices,
  linkedByHand,
  marksOf,
  maxParts,
  ownLines,
  paidByOthers,
  payerProblem,
  receiptShares,
  roomChoices,
  splitExtra,
  splitOf,
  splitStart,
  splitToWrite,
  tapMark,
  unsplitToWrite,
  withMarks,
  type SplitDebts,
  type SplitDraft,
  type SplitWrites,
} from './receipt-split.ts'

/** Всё выдумано: кафе, люди, суммы (CLAUDE.md, «Личные данные»). */
const NOW = '2026-12-22T10:00:00.000Z'
const IDS = { room: 'room-new', event: 'event-new' }

const me: Person = { id: 'me', updatedAt: NOW, name: 'Я', self: true }
const borya: Person = { id: 'borya', updatedAt: NOW, name: 'Боря' }
const vera: Person = { id: 'vera', updatedAt: NOW, name: 'Вера' }
const ALL = ['me', 'borya', 'vera']

const line = (sum: number, over: Partial<ReceiptLine> = {}): ReceiptLine => ({
  text: 'БЛЮДО',
  qty: 1,
  unit: 'pcs',
  sum,
  ...over,
})

/** Итог по умолчанию — сумма строк за вычетом скидок. */
function receipt(lines: ReceiptLine[], total?: number, over: Partial<Receipt> = {}): Receipt {
  const sum = lines.reduce((all, each) => all + (each.discount ? -each.sum : each.sum), 0)
  return {
    id: 'r1',
    updatedAt: NOW,
    date: '2026-12-20',
    shop: 'Кафе «Ромашка»',
    accountId: 'bank',
    total: { amount: total ?? sum, currency: 'RUB' },
    lines,
    ext: 'x1',
    ...over,
  }
}

const shares = (from: Receipt, ids: readonly string[] = ALL, payer = 'me') =>
  Object.fromEntries(receiptShares(from, ids, payer))

const debts = (over: Partial<SplitDebts> = {}): SplitDebts => ({
  people: [me, borya, vera],
  rooms: [],
  roomEvents: [],
  roomSpends: [],
  ...over,
})

const draft = (from: Receipt, over: Partial<SplitDraft> = {}): SplitDraft => ({
  editing: false,
  personIds: ALL,
  payerId: 'me',
  marks: marksOf(from.lines, ALL),
  room: { name: 'Боря, Вера' },
  eventId: null,
  ...over,
})

/** Записать в «базу», как это делает экран: по `id`, поверх прежнего. */
function apply(base: SplitDebts, made: { room?: Room; event?: RoomEvent; spend: RoomSpend }): SplitDebts {
  const over = <T extends { id: string }>(list: readonly T[], next: T | undefined) =>
    next ? [...list.filter((each) => each.id !== next.id), next] : [...list]
  return {
    people: base.people,
    rooms: over(base.rooms, made.room),
    roomEvents: over(base.roomEvents, made.event),
    roomSpends: over(base.roomSpends, made.spend),
  }
}

function written(result: SplitWrites | { problem: string }): SplitWrites {
  if ('problem' in result) throw new Error(result.problem)
  return result
}

/** Разделённый чек: что записано и какой стала база. */
function divided(from: Receipt, base = debts(), over: Partial<SplitDraft> = {}) {
  const made = written(splitToWrite({ receipt: from, entry: undefined, debts: base }, draft(from, over), IDS, NOW))
  return { made, receipt: made.receipt, debts: apply(base, made) }
}

describe('доли по чеку', () => {
  it('несколько человек на строке — поровну, остальные за неё не платят', () => {
    const from = receipt([line(30000, { who: [{ personId: 'borya' }, { personId: 'vera' }] })])
    expect(shares(from)).toEqual({ me: 0, borya: 15000, vera: 15000 })
  })

  it('части: из трёх кружек две Боре и одна Вере', () => {
    const from = receipt([
      line(90000, { qty: 3, who: [{ personId: 'borya', parts: 2 }, { personId: 'vera' }] }),
    ])
    expect(shares(from)).toEqual({ me: 0, borya: 60000, vera: 30000 })
  })

  it('строка без отметок — на всех выбранных поровну', () => {
    const from = receipt([line(30000), line(6000, { who: [{ personId: 'me' }] })])
    expect(shares(from)).toEqual({ me: 16000, borya: 10000, vera: 10000 })
  })

  it('скидка на чек — по доле съеденного', () => {
    const from = receipt([
      line(30000, { who: [{ personId: 'me' }] }),
      line(10000, { who: [{ personId: 'borya' }] }),
      line(4000, { text: 'СКИДКА', discount: true }),
    ])
    expect(shares(from, ['me', 'borya'])).toEqual({ me: 27000, borya: 9000 })
    expect(splitExtra(from)).toBe(0)
  })

  it('итог больше строк — обслуживание по доле съеденного', () => {
    const from = receipt(
      [line(30000, { who: [{ personId: 'me' }] }), line(10000, { who: [{ personId: 'borya' }] })],
      44000,
    )
    expect(splitExtra(from)).toBe(4000)
    expect(shares(from, ['me', 'borya'])).toEqual({ me: 33000, borya: 11000 })
  })

  it('итог меньше строк — разница вычитается так же', () => {
    const from = receipt(
      [line(30000, { who: [{ personId: 'me' }] }), line(10000, { who: [{ personId: 'borya' }] })],
      36000,
    )
    expect(splitExtra(from)).toBe(-4000)
    expect(shares(from, ['me', 'borya'])).toEqual({ me: 27000, borya: 9000 })
  })

  it('копейки остатка — плательщику; его среди выбранных нет — первому (Р-32)', () => {
    const from = receipt([line(10000)])
    expect(shares(from)).toEqual({ me: 3334, borya: 3333, vera: 3333 })
    expect(shares(from, ALL, 'vera')).toEqual({ me: 3333, borya: 3333, vera: 3334 })
    expect(shares(receipt([line(10001)]), ['borya', 'vera'])).toEqual({ borya: 5001, vera: 5000 })
  })

  it('плательщик ничего не взял — его доля ровно ноль, остаток — первому из взявших (Р-71)', () => {
    const his = [{ personId: 'borya' }, { personId: 'vera' }]
    const from = receipt([line(10001, { who: his })])
    expect(shares(from)).toEqual({ me: 0, borya: 5001, vera: 5000 })
    // Плательщик взял — остаток ему, хоть он и не первый.
    expect(shares(from, ALL, 'vera')).toEqual({ me: 0, borya: 5000, vera: 5001 })
    // Чужой чек «Корзине» не свой: ни копейки, ни одной строки.
    const { receipt: marked, debts: base } = divided(from)
    expect(ownLines([marked], base).get('r1')).toEqual([])
  })

  it('копейка не набегает со строк: три трети строки — целое', () => {
    const from = receipt([line(100), line(100), line(100)])
    expect(shares(from)).toEqual({ me: 100, borya: 100, vera: 100 })
  })

  it('чек из одних скидок и скидка больше строк — итог всё равно разложен', () => {
    expect(shares(receipt([line(100, { discount: true })], 300))).toEqual({ me: 100, borya: 100, vera: 100 })
    const over = receipt(
      [line(100, { who: [{ personId: 'borya' }] }), line(300, { discount: true })],
      50,
    )
    expect(shares(over)).toEqual({ me: 0, borya: 50, vera: 0 })
  })

  it('перебор случайных чеков: сумма долей равна итогу, отрицательных нет', () => {
    let seed = 20261222
    const random = (max: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648
      return seed % max
    }
    for (let round = 0; round < 500; round++) {
      const people = Array.from({ length: 2 + random(5) }, (_, at) => `p${at}`)
      const lines = Array.from({ length: 1 + random(40) }, () => {
        const made = line(1 + random(99999), { qty: 1 + random(5) })
        for (let taps = random(8); taps > 0; taps--) {
          made.who = tapMark(made, made.who ?? [], people[random(people.length)] ?? 'p0')
        }
        return made
      })
      const sum = lines.reduce((all, each) => all + each.sum, 0)
      if (random(2)) lines.push(line(1 + random(sum), { discount: true }))
      const total = Math.max(1, sum + random(20001) - 10000)
      const made = [...receiptShares(receipt(lines, total), people, 'p0').values()]
      expect(made.reduce((all, each) => all + each, 0)).toBe(total)
      expect(made.every((each) => Number.isInteger(each) && each >= 0)).toBe(true)
    }
  })
})

describe('отметки', () => {
  it('обычная строка: тап отмечает, ещё тап — снимает', () => {
    const one = line(100)
    const marked = tapMark(one, [], 'borya')
    expect(marked).toEqual([{ personId: 'borya' }])
    expect(tapMark(one, marked, 'borya')).toEqual([])
  })

  it('штучная: каждый тап добавляет часть, после количества строки — ноль', () => {
    const three = line(300, { qty: 3 })
    let marks = tapMark(three, [], 'borya')
    marks = tapMark(three, marks, 'borya')
    expect(marks).toEqual([{ personId: 'borya', parts: 2 }])
    marks = tapMark(three, marks, 'borya')
    expect(marks).toEqual([{ personId: 'borya', parts: 3 }])
    expect(tapMark(three, marks, 'borya')).toEqual([])
  })

  it('весовая и дробная строка частей не имеет', () => {
    expect(maxParts({ qty: 2, unit: 'kg' })).toBe(1)
    expect(maxParts({ qty: 2.5, unit: 'pcs' })).toBe(1)
    expect(maxParts({ qty: 1, unit: 'pcs' })).toBe(1)
    expect(maxParts({ qty: 2, unit: 'pcs' })).toBe(2)
  })

  it('кого убрали из деления, того на строках нет; пустых полей не остаётся', () => {
    const lines = [line(100, { who: [{ personId: 'borya' }, { personId: 'vera' }] }), line(50, { who: [{ personId: 'vera' }] })]
    const kept = withMarks(lines, marksOf(lines, ['me', 'borya']))
    expect(kept[0]?.who).toEqual([{ personId: 'borya' }])
    expect(kept[1]).not.toHaveProperty('who')
  })

  it('повторная загрузка того же чека отметок не стирает: он пропускается', () => {
    const currency: Currency = { id: 'c', updatedAt: NOW, code: 'RUB', name: 'Рубль', decimals: 2, order: 0 }
    const account: Account = { id: 'bank', updatedAt: NOW, name: 'Синий банк', currency: 'RUB', kind: 'savings', order: 0 }
    const raw = [{ shop: 'Кафе «Ромашка»', date: '2026-12-20', account: 'Синий банк', total: 300, lines: [{ text: 'СУП', sum: 300 }] }]
    const base = { currencies: [currency], accounts: [account], categories: [], goodsCategories: [] }
    const ctx = { newId: () => 'r1', now: NOW, today: '2026-12-22' }
    const first = importReceipts(raw, { ...base, receipts: [] }, ctx).writes.receipts?.[0]
    if (!first) throw new Error('чек не разобран')
    const { receipt: marked } = divided({ ...first, lines: withMarks(first.lines, [[{ personId: 'borya' }]]) })
    expect(marked.lines[0]?.who).toEqual([{ personId: 'borya' }])
    const again = importReceipts(raw, { ...base, receipts: [marked] }, ctx)
    expect(again.writes.receipts).toEqual([])
    expect(again.skipped).toBe(1)
  })
})

describe('«Записать»: чек, комната, событие, трата', () => {
  const from = receipt([
    line(90000, { qty: 3, who: [{ personId: 'borya', parts: 2 }, { personId: 'vera' }] }),
    line(30000),
  ])

  it('новая комната: трата с id чека, доли суммами, плательщик — я', () => {
    const { made } = divided(from)
    expect(made.room).toMatchObject({ id: 'room-new', name: 'Боря, Вера', currency: 'RUB', personIds: ALL })
    expect(made.event).toMatchObject({ id: 'event-new', roomId: 'room-new', name: 'Кафе «Ромашка», 20.12.2026', date: '2026-12-20', personIds: ALL })
    expect(made.spend).toMatchObject({
      id: from.id,
      eventId: 'event-new',
      title: 'Кафе «Ромашка»',
      date: '2026-12-20',
      payerId: 'me',
      amount: 120000,
      split: [
        { personId: 'me', share: 10000 },
        { personId: 'borya', share: 70000 },
        { personId: 'vera', share: 40000 },
      ],
    })
    expect(spendProblem(made.spend)).toBeNull()
    expect(Object.fromEntries(roomBalances(ALL, [made.spend], []))).toEqual({ me: 110000, borya: -70000, vera: -40000 })
  })

  it('человек с нулём пишется: он был', () => {
    const { made } = divided(receipt([line(5000, { who: [{ personId: 'borya' }, { personId: 'vera' }] })]))
    expect(made.spend.split).toContainEqual({ personId: 'me', share: 0 })
  })

  it('прежняя комната и событие: кого нет — добавляется, кто был — остаётся', () => {
    const room: Room = { id: 'room-1', updatedAt: NOW, name: 'Поход', currency: 'RUB', personIds: ['me', 'anya'] }
    const event: RoomEvent = { id: 'event-1', updatedAt: NOW, roomId: 'room-1', name: 'Привал', date: '2026-12-19', personIds: ['me'] }
    const base = debts({ rooms: [room], roomEvents: [event] })
    const { made } = divided(from, base, { room: { id: 'room-1' }, eventId: 'event-1' })
    expect(made.room?.personIds).toEqual(['me', 'anya', 'borya', 'vera'])
    expect(made.event).toMatchObject({ id: 'event-1', name: 'Привал', personIds: ['me', 'borya', 'vera'] })
    expect(made.spend.eventId).toBe('event-1')

    const full = debts({ rooms: [{ ...room, personIds: ALL }], roomEvents: [{ ...event, personIds: ALL }] })
    const second = divided(from, full, { room: { id: 'room-1' }, eventId: 'event-1' }).made
    expect(second.room).toBeUndefined()
    expect(second.event).toBeUndefined()
  })

  it('плательщик — участник комнаты, даже если себя из деления убрал', () => {
    const { made } = divided(from, debts(), { personIds: ['borya', 'vera'] })
    expect(made.room?.personIds).toEqual(ALL)
    expect(made.spend.payerId).toBe('me')
    expect(made.spend.split.map((part) => part.personId)).toEqual(['borya', 'vera'])
  })

  it('второй тап и второй экран — «уже разделён»; повтор после сбоя пишет те же записи', () => {
    const { made, debts: base } = divided(from)
    expect(splitToWrite({ receipt: made.receipt, entry: undefined, debts: base }, draft(from), IDS, NOW)).toEqual({
      problem: 'чек уже разделён',
    })
    // Сбой до траты: комната и событие записаны, траты нет.
    const half = { ...base, roomSpends: [] }
    const again = written(splitToWrite({ receipt: made.receipt, entry: undefined, debts: half }, draft(from), IDS, NOW))
    expect(apply(half, again).rooms).toHaveLength(1)
    expect(apply(half, again).roomEvents).toHaveLength(1)
  })

  it('два устройства — одна трата: id один и тот же', () => {
    const one = written(splitToWrite({ receipt: from, entry: undefined, debts: debts() }, draft(from), IDS, NOW))
    const two = written(
      splitToWrite({ receipt: from, entry: undefined, debts: debts() }, draft(from), { room: 'r-2', event: 'e-2' }, NOW),
    )
    expect(two.spend.id).toBe(one.spend.id)
  })

  it('отказы: операция связана с долгами, один человек, нет «это я», закрытая комната, чужая валюта, имя занято', () => {
    const entry: Entry = { id: 'e1', updatedAt: NOW, kind: 'expense', accountId: 'bank', money: from.total, date: from.date, refs: ['loan-1'] }
    const room: Room = { id: 'room-1', updatedAt: NOW, name: 'Поход', currency: 'RUB', personIds: ALL }
    const attempt = (over: Partial<SplitDraft>, base = debts(), own?: Entry) =>
      splitToWrite({ receipt: from, entry: own, debts: base }, draft(from, over), IDS, NOW)
    expect(attempt({}, debts(), entry)).toEqual({ problem: 'операция чека уже связана с долгами' })
    expect(attempt({ personIds: ['me'] })).toEqual({ problem: 'делить не на кого: нужно хотя бы двое' })
    expect(attempt({}, debts({ people: [borya, vera] }))).toEqual({ problem: 'в «Долгах» никто не отмечен «это я»' })
    expect(attempt({ room: { id: 'room-1' } }, debts({ rooms: [setClosed(room, true)] }))).toEqual({ problem: 'комната закрыта' })
    expect(attempt({ room: { id: 'room-1' } }, debts({ rooms: [{ ...room, currency: 'USD' }] }))).toEqual({
      problem: 'у комнаты другая валюта, чем у чека',
    })
    expect(attempt({ room: { name: 'поход' } }, debts({ rooms: [room] }))).toEqual({ problem: 'Комната с таким названием уже есть' })
    expect(attempt({ room: { name: ' ' } })).toEqual({ problem: 'Без названия комнату не завести' })
  })

  it('связь операции с самой тратой чека делению не мешает', () => {
    const entry: Entry = { id: 'e1', updatedAt: NOW, kind: 'expense', accountId: 'bank', money: from.total, refs: ['r1'] }
    expect(linkedByHand(entry, 'r1')).toBe(false)
    expect(linkedByHand({ ...entry, refs: ['loan-1'] }, 'r1')).toBe(true)
    expect(linkedByHand(null, 'r1')).toBe(false)
  })
})

describe('правка и снятие', () => {
  const from = receipt([line(30000, { who: [{ personId: 'borya' }] }), line(30000)])

  it('своя доля — из траты; форма открывается с прежними людьми и отметками', () => {
    const { receipt: marked, debts: base } = divided(from)
    expect(splitOf(marked, base)).toMatchObject({ mine: 10000, changed: false, closed: null, room: { name: 'Боря, Вера' } })
    expect(splitStart(marked, base, 'me')).toEqual({
      personIds: ALL,
      payerId: 'me',
      marks: [[{ personId: 'borya' }], []],
      place: { roomId: 'room-new', eventId: 'event-new' },
    })
  })

  it('«Изменить деление» правит ту же трату, комната и событие прежние', () => {
    const { receipt: marked, debts: base } = divided(from)
    const next = written(
      splitToWrite(
        { receipt: marked, entry: undefined, debts: base },
        draft(marked, { editing: true, marks: [[{ personId: 'vera' }], []], room: { name: 'Другая' } }),
        { room: 'room-x', event: 'event-x' },
        NOW,
      ),
    )
    expect(next.room).toBeUndefined()
    expect(next.event).toBeUndefined()
    const after = apply(base, next)
    expect(after.roomSpends).toHaveLength(1)
    expect(after.roomSpends[0]).toMatchObject({ id: 'r1', eventId: 'event-new' })
    expect(after.roomSpends[0]?.split).toEqual([
      { personId: 'me', share: 10000 },
      { personId: 'borya', share: 10000 },
      { personId: 'vera', share: 40000 },
    ])
  })

  it('трату поправили руками — главная она: своя доля её, и сказано, что доли изменены', () => {
    const { receipt: marked, debts: base } = divided(from)
    const spend = base.roomSpends[0]
    if (!spend) throw new Error('траты нет')
    const by = (over: Partial<RoomSpend>) => ({ ...base, roomSpends: [updateSpend(spend, { ...spend, ...over })] })

    const hand = by({ split: [{ personId: 'me', share: 20000 }, { personId: 'borya', share: 40000 }] })
    expect(splitOf(marked, hand)).toMatchObject({ mine: 20000, changed: true })
    // Плательщик — не доли (Р-71): сменили его в комнате, отметки верны по-прежнему.
    expect(splitOf(marked, by({ payerId: 'borya' }))).toMatchObject({ changed: false, paidByOther: true })
    expect(splitOf(marked, by({ amount: 60001, split: [{ personId: 'me' }, { personId: 'borya' }] }))?.changed).toBe(true)

    // Название — не доли: предупреждать не о чем, и сохранение его не затирает.
    const renamed = by({ title: 'Ужин', date: '2026-12-21' })
    expect(splitOf(marked, renamed)?.changed).toBe(false)
    const next = written(
      splitToWrite({ receipt: marked, entry: undefined, debts: renamed }, draft(marked, { editing: true }), IDS, NOW),
    )
    expect(next.spend).toMatchObject({ title: 'Ужин', date: '2026-12-21' })
  })

  it('«Снять деление»: трата — надгробием, чек снова не разделён, отметки и люди помнятся', () => {
    const { receipt: marked, debts: base } = divided(from)
    const gone = unsplitToWrite(marked, base)
    if ('problem' in gone) throw new Error(gone.problem)
    expect(gone.spend).toMatchObject({ id: 'r1', deleted: true })
    const after = apply(base, gone)
    expect(splitOf(marked, after)).toBeNull()
    expect(after.rooms).toHaveLength(1)
    expect(unsplitToWrite(marked, after)).toEqual({ problem: 'чек уже не разделён' })
    expect(splitStart(marked, after, 'me')).toEqual({
      personIds: ALL,
      payerId: 'me',
      marks: [[{ personId: 'borya' }], []],
      place: { roomId: 'room-new', eventId: 'event-new' },
    })
  })

  it('повторное деление после снятия оживляет ту же трату', () => {
    const { receipt: marked, debts: base } = divided(from)
    const spend = base.roomSpends[0]
    if (!spend) throw new Error('траты нет')
    const after = { ...base, roomSpends: [removed(spend)] }
    const again = written(
      splitToWrite(
        { receipt: marked, entry: undefined, debts: after },
        draft(marked, { room: { id: 'room-new' }, eventId: 'event-new' }),
        IDS,
        NOW,
      ),
    )
    expect(again.spend.id).toBe('r1')
    expect(again.spend.deleted).toBeUndefined()
    const alive = apply(after, again)
    expect(alive.roomSpends).toHaveLength(1)
    expect(splitOf(marked, alive)).toMatchObject({ mine: 10000, changed: false })
  })

  it('удалили событие или комнату — чек не разделён; правка по старому экрану — отказ', () => {
    const { receipt: marked, debts: base } = divided(from)
    const event = base.roomEvents[0]
    const room = base.rooms[0]
    if (!event || !room) throw new Error('события нет')
    const noEvent = { ...base, roomEvents: [removed(event)] }
    expect(splitOf(marked, noEvent)).toBeNull()
    expect(splitOf(marked, { ...base, rooms: [removed(room)] })).toBeNull()
    expect(
      splitToWrite({ receipt: marked, entry: undefined, debts: noEvent }, draft(marked, { editing: true }), IDS, NOW),
    ).toEqual({ problem: 'трату удалили в комнате — чек снова не разделён' })
  })

  it('комната или событие закрыты — деление видно, но не правится и не снимается', () => {
    const { receipt: marked, debts: base } = divided(from)
    const closed = { ...base, rooms: base.rooms.map((each) => setClosed(each, true)) }
    expect(splitOf(marked, closed)).toMatchObject({ mine: 10000, closed: 'комната закрыта' })
    expect(
      splitToWrite({ receipt: marked, entry: undefined, debts: closed }, draft(marked, { editing: true }), IDS, NOW),
    ).toEqual({ problem: 'комната закрыта' })
    expect(unsplitToWrite(marked, closed)).toEqual({ problem: 'комната закрыта' })
    const ended = { ...base, roomEvents: base.roomEvents.map((each) => setClosed(each, true)) }
    expect(splitOf(marked, ended)?.closed).toBe('событие закрыто')
  })
})

describe('платил другой (Р-71)', () => {
  const from = receipt([line(30000, { who: [{ personId: 'borya' }] }), line(10000)])

  it('плательщик траты — он, остаток копеек ему; чек операции не ждёт, а в «Корзину» идёт своей долей (Р-74)', () => {
    const { made, receipt: marked, debts: base } = divided(from, debts(), { payerId: 'vera' })
    expect(made.spend.payerId).toBe('vera')
    expect(made.spend.split).toEqual([
      { personId: 'me', share: 3333 },
      { personId: 'borya', share: 33333 },
      { personId: 'vera', share: 3334 },
    ])
    expect(splitOf(marked, base)).toMatchObject({ mine: 3333, paidByOther: true, changed: false })
    expect([...paidByOthers(base)]).toEqual(['r1'])
    expect(unlinkedReceipts([marked], paidByOthers(base))).toEqual([])
    expect(ownLines([marked], base).get('r1')?.map((each) => each.net)).toEqual([3333])
    expect(splitStart(marked, base, 'me').payerId).toBe('vera')
  })

  it('сменил плательщика обратно на себя — та же трата, чек снова ждёт операцию', () => {
    const { receipt: marked, debts: base } = divided(from, debts(), { payerId: 'vera' })
    const next = written(
      splitToWrite({ receipt: marked, entry: undefined, debts: base }, draft(marked, { editing: true }), IDS, NOW),
    )
    const after = apply(base, next)
    expect(after.roomSpends).toHaveLength(1)
    expect(after.roomSpends[0]?.payerId).toBe('me')
    expect(paidByOthers(after).size).toBe(0)
    expect(unlinkedReceipts([next.receipt], paidByOthers(after))).toHaveLength(1)
  })

  it('снял деление — тоже ждёт, а плательщик помнится; появилась операция — платил я', () => {
    const { receipt: marked, debts: base } = divided(from, debts(), { payerId: 'vera' })
    const gone = unsplitToWrite(marked, base)
    if ('problem' in gone) throw new Error(gone.problem)
    const after = apply(base, gone)
    expect(paidByOthers(after).size).toBe(0)
    expect(splitStart(marked, after, 'me').payerId).toBe('vera')
    expect(splitStart({ ...marked, entryId: 'e1' }, after, 'me').payerId).toBe('me')
  })

  it('у чека есть операция — другой плательщик не записывается: сначала отвязать', () => {
    const paid = { ...from, entryId: 'e1' }
    const refused = splitToWrite({ receipt: paid, entry: undefined, debts: debts() }, draft(paid, { payerId: 'vera' }), IDS, NOW)
    expect(refused).toEqual({ problem: 'сначала отвяжите операцию — у чека она уже есть' })
    expect(payerProblem(paid, 'vera', 'me')).toContain('сначала отвяжите операцию')
    expect(payerProblem(paid, 'me', 'me')).toBeNull()
    expect(payerProblem(from, 'vera', 'me')).toBeNull()
    expect(payerProblem(undefined, 'vera', 'me')).toBeNull()
  })

  it('операция всё же есть (разошлись устройства) — доля в расходе, значит, и в «Корзине»', () => {
    const { receipt: marked, debts: base } = divided(from, debts(), { payerId: 'vera' })
    expect(ownLines([{ ...marked, entryId: 'e1' }], base).get('r1')).toHaveLength(1)
  })

  it('операцию чека удалили — друга можно выбрать без «Отвязать»; «Корзине» есть операция или нет, всё равно', () => {
    const gone: Entry = { id: 'e1', updatedAt: NOW, kind: 'expense', accountId: 'bank', money: from.total, date: from.date, deleted: true }
    const paid = { ...from, entryId: 'e1' }
    expect(payerProblem(withoutGoneEntry(paid, [gone]), 'vera', 'me')).toBeNull()
    expect(payerProblem(withoutGoneEntry(paid, []), 'vera', 'me')).toContain('сначала отвяжите операцию')

    const made = written(
      splitToWrite({ receipt: paid, entry: gone, debts: debts() }, draft(paid, { payerId: 'vera' }), IDS, NOW),
    )
    expect(made.spend.payerId).toBe('vera')
    expect(made.receipt.entryId).toBeUndefined()

    const base = apply(debts(), made)
    const lost = { ...made.receipt, entryId: 'e1' }
    expect(ownLines([withoutGoneEntry(lost, [gone])], base).get('r1')).toHaveLength(1)
    expect(ownLines([withoutGoneEntry(lost, [{ ...gone, deleted: false }])], base).get('r1')).toHaveLength(1)
  })

  it('платить может только отмеченный; себя можно не отмечать вовсе', () => {
    const attempt = splitToWrite(
      { receipt: from, entry: undefined, debts: debts() },
      draft(from, { personIds: ['me', 'borya'], payerId: 'vera' }),
      IDS,
      NOW,
    )
    expect(attempt).toEqual({ problem: 'того, кто платил, нет среди отмеченных' })
    const { made } = divided(from, debts(), { personIds: ['borya', 'vera'], payerId: 'borya' })
    expect(made.room?.personIds).toEqual(['borya', 'vera'])
  })

  it('удалили событие или комнату, нет «это я» — чек ждёт операцию, как обычный', () => {
    const { debts: base } = divided(from, debts(), { payerId: 'vera' })
    expect(paidByOthers({ ...base, rooms: base.rooms.map(removed) }).size).toBe(0)
    expect(paidByOthers({ ...base, roomEvents: base.roomEvents.map(removed) }).size).toBe(0)
    expect(paidByOthers({ ...base, people: [borya, vera] }).size).toBe(0)
    // Комнату закрыли — рассчитались: операции по чеку всё равно не будет.
    expect(paidByOthers({ ...base, rooms: base.rooms.map((each) => setClosed(each, true)) }).size).toBe(1)
  })
})

describe('своя доля строк — для «Корзины» (Р-70)', () => {
  const mine = [{ personId: 'me' }]
  const his = [{ personId: 'borya' }]

  /** Свои строки чека: название и сумма. */
  const own = (from: Receipt, base: SplitDebts) => ownLines([from], base).get(from.id)?.map((each) => [each.line.text, each.net])

  /** Моя доля в трате поправлена руками в комнате, остальное — Боре. */
  function byHand(from: Receipt, share: number) {
    const { receipt: marked, debts: base } = divided(from)
    const spend = base.roomSpends[0]
    if (!spend) throw new Error('траты нет')
    const split = [{ personId: 'me', share }, { personId: 'borya', share: spend.amount - share }]
    return { marked, base: { ...base, roomSpends: [updateSpend(spend, { ...spend, split })] } }
  }

  it('отметки — по частям, без отметок — поровну на всех, чужая строка не входит', () => {
    const from = receipt([
      line(90000, { text: 'ЛИМОНАД', qty: 3, who: [{ personId: 'me', parts: 2 }, { personId: 'borya' }] }),
      line(30000, { text: 'ПИЦЦА' }),
      line(20000, { text: 'ТОРТ', who: his }),
    ])
    const { receipt: marked, debts: base } = divided(from)
    expect(splitOf(marked, base)?.mine).toBe(70000)
    expect(own(marked, base)).toEqual([['ЛИМОНАД', 60000], ['ПИЦЦА', 10000]])
  })

  it('скидка на чек — по строкам, сумма своих строк равна своей доле', () => {
    const from = receipt([
      line(30000, { text: 'СУП', who: mine }),
      line(10000, { text: 'ТОРТ', who: his }),
      line(4000, { text: 'СКИДКА', discount: true }),
    ])
    const { receipt: marked, debts: base } = divided(from)
    expect(splitOf(marked, base)?.mine).toBe(27000)
    expect(own(marked, base)).toEqual([['СУП', 27000]])
  })

  it('трату поправили в комнате — свои строки пропорционально её доле, остаток — самой крупной', () => {
    const from = receipt([
      line(10000, { text: 'ЧАЙ', who: mine }),
      line(20000, { text: 'СУП', who: mine }),
      line(30000, { text: 'ТОРТ', who: his }),
    ])
    const { marked, base } = byHand(from, 20000)
    expect(own(marked, base)).toEqual([['ЧАЙ', 6666], ['СУП', 13334]])
    // Долю обнулили — своего в чеке нет, хоть отметки и остались.
    const none = byHand(from, 0)
    expect(own(none.marked, none.base)).toEqual([])
  })

  it('отметок «моё» нет, а доля есть — она на всех строках чека', () => {
    const from = receipt([line(10000, { text: 'ЧАЙ', who: his }), line(30000, { text: 'ТОРТ', who: his })])
    const { receipt: marked, debts: base } = divided(from)
    expect(own(marked, base)).toEqual([])
    const hand = byHand(from, 8000)
    expect(own(hand.marked, hand.base)).toEqual([['ЧАЙ', 2000], ['ТОРТ', 6000]])
  })

  it('строки не сходятся с итогом — из доли вычтена та же пропорция расхождения', () => {
    const lines = [line(30000, { text: 'СУП', who: mine }), line(10000, { text: 'ТОРТ', who: his })]
    const more = divided(receipt(lines, 44000))
    expect(splitOf(more.receipt, more.debts)?.mine).toBe(33000)
    expect(own(more.receipt, more.debts)).toEqual([['СУП', 30000]])
    const less = divided(receipt(lines, 36000))
    expect(own(less.receipt, less.debts)).toEqual([['СУП', 30000]])
  })

  it('весь чек мой — строки те же, что у целого чека', () => {
    const from = receipt([
      line(100, { text: 'ЧАЙ', who: mine }),
      line(101, { text: 'СУП', who: mine }),
      line(10, { text: 'СКИДКА', discount: true }),
    ])
    const { receipt: marked, debts: base } = divided(from)
    expect(ownLines([marked], base).get('r1')).toEqual(spreadDiscount(marked.lines))
  })

  it('нет «это я», деление снято, чек удалён — своих долей нет, чек целиком', () => {
    const { receipt: marked, debts: base } = divided(receipt([line(30000)]))
    expect(ownLines([marked], base).size).toBe(1)
    expect(ownLines([marked], { ...base, people: [{ id: 'me', updatedAt: NOW, name: 'Я' }, borya, vera] }).size).toBe(0)
    expect(ownLines([marked], { ...base, roomSpends: base.roomSpends.map(removed) }).size).toBe(0)
    expect(ownLines([removed(marked)], base).size).toBe(0)
  })

  it('перебор: сумма своих строк ровно равна своей доле, минусов нет', () => {
    let seed = 951222
    const random = (max: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648
      return seed % max
    }
    for (let round = 0; round < 300; round++) {
      const lines = Array.from({ length: 1 + random(20) }, () => {
        const made = line(1 + random(99999), { qty: 1 + random(4) })
        for (let taps = random(5); taps > 0; taps--) made.who = tapMark(made, made.who ?? [], ALL[random(3)] ?? 'me')
        return made
      })
      const sum = lines.reduce((all, each) => all + each.sum, 0)
      if (sum > 1 && random(2)) lines.push(line(1 + random(sum - 1), { discount: true }))
      const from = receipt(lines)
      const { marked, base } = random(2) ? byHand(from, random(from.total.amount + 1)) : { marked: from, base: divided(from).debts }
      const nets = ownLines([marked], base).get('r1')?.map((each) => each.net) ?? []
      expect(nets.reduce((all, each) => all + each, 0)).toBe(splitOf(marked, base)?.mine)
      expect(nets.every((each) => Number.isInteger(each) && each > 0)).toBe(true)
    }
  })
})

describe('куда положить', () => {
  const room = (id: string, over: Partial<Room> = {}): Room => ({ id, updatedAt: NOW, name: id, currency: 'RUB', personIds: ALL, ...over })

  it('открытые комнаты в валюте чека, сначала — где уже все', () => {
    const rooms = [
      room('9-part', { personIds: ['me', 'borya'] }),
      room('1-full'),
      room('2-full'),
      room('3-usd', { currency: 'USD' }),
      room('4-closed', { closed: true }),
      room('5-gone', { deleted: true }),
    ]
    expect(roomChoices(rooms, 'RUB', ALL).map((each) => [each.room.id, each.all])).toEqual([
      ['2-full', true],
      ['1-full', true],
      ['9-part', false],
    ])
  })

  it('события — открытые, этой комнаты, свежие первыми', () => {
    const event = (id: string, date: string, over: Partial<RoomEvent> = {}): RoomEvent => ({ id, updatedAt: NOW, roomId: 'a', name: id, date, personIds: ALL, ...over })
    const events = [event('old', '2026-12-01'), event('new', '2026-12-09'), event('shut', '2026-12-10', { closed: true }), event('other', '2026-12-11', { roomId: 'b' })]
    expect(eventChoices(events, 'a').map((each) => each.id)).toEqual(['new', 'old'])
  })

  it('имя новой комнаты — остальные', () => {
    expect(defaultRoomName([me, borya, vera], ALL, 'me')).toBe('Боря, Вера')
  })
})
