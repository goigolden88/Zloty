import { describe, expect, it } from 'vitest'
import type { Entry, Receipt, Room, RoomEvent, RoomSpend, RoomTransfer } from '../app/model.ts'
import type { DebtsData } from '../modules/debts/summary.ts'
import { isHeld, receiptEntries, roomLinks as linksOf, unsplitHelps, untieHelps } from './room-links.ts'

/** Число ручных связей: чеков в этих проверках нет. */
const roomLinks = (roomId: string, entries: Entry[], base: DebtsData) => linksOf(roomId, entries, base, []).all

/** Люди, комнаты и суммы выдуманы: код публичный (CLAUDE.md, «Личные данные»). */
const AT = '2026-09-20T10:00:00.000Z'
const ANYA = 'person-anya'
const BORYA = 'person-borya'

const summer: Room = { id: 'room-1', updatedAt: AT, name: 'Лето', currency: 'RUB', personIds: [ANYA, BORYA], closed: true }
const winter: Room = { id: 'room-2', updatedAt: AT, name: 'Зима', currency: 'RUB', personIds: [ANYA, BORYA] }

const event: RoomEvent = { id: 'event-1', updatedAt: AT, roomId: 'room-1', name: 'Корт', date: '2026-09-12', personIds: [ANYA, BORYA] }
const otherEvent: RoomEvent = { ...event, id: 'event-2', roomId: 'room-2', name: 'Каток' }

const spend: RoomSpend = {
  id: 'spend-1',
  updatedAt: AT,
  eventId: 'event-1',
  date: '2026-09-12',
  title: 'Мячи',
  payerId: ANYA,
  amount: 100000,
  split: [{ personId: ANYA }, { personId: BORYA }],
}
const otherSpend: RoomSpend = { ...spend, id: 'spend-2', eventId: 'event-2', title: 'Коньки' }

const transfer: RoomTransfer = {
  id: 'tr-1',
  updatedAt: AT,
  roomId: 'room-1',
  date: '2026-09-20',
  fromId: BORYA,
  toId: ANYA,
  amount: 50000,
}

function debts(over: Partial<DebtsData> = {}): DebtsData {
  return {
    people: [],
    rooms: [summer, winter],
    roomEvents: [event, otherEvent],
    roomSpends: [spend, otherSpend],
    roomTransfers: [transfer],
    loans: [],
    repayments: [],
    ...over,
  }
}

let seq = 0
function entry(refs: string[] | undefined, deleted = false): Entry {
  const out = {
    id: `e-${++seq}`,
    updatedAt: AT,
    kind: 'expense',
    accountId: 'acc',
    date: '2026-09-12',
    money: { amount: 100000, currency: 'RUB' },
  } as Entry
  if (refs) out.refs = refs
  if (deleted) out.deleted = true
  return out
}

describe('связи комнаты с учётом (Р-57)', () => {
  it('связь через трату комнаты — в счёт', () => {
    expect(roomLinks('room-1', [entry(['spend-1'])], debts())).toBe(1)
  })

  it('связь через перевод комнаты — в счёт', () => {
    expect(roomLinks('room-1', [entry(['tr-1'])], debts())).toBe(1)
  })

  it('операция считается раз, сколько бы связей с комнатой у неё ни было', () => {
    expect(roomLinks('room-1', [entry(['spend-1', 'tr-1']), entry(['tr-1'])], debts())).toBe(2)
  })

  it('удалённая операция не в счёт', () => {
    expect(roomLinks('room-1', [entry(['spend-1'], true), entry(['tr-1'], true)], debts())).toBe(0)
  })

  it('связь с тратой чужой комнаты не в счёт', () => {
    expect(roomLinks('room-1', [entry(['spend-2'])], debts())).toBe(0)
    expect(roomLinks('room-2', [entry(['spend-2'])], debts())).toBe(1)
  })

  it('операция без связей и связь в никуда не в счёт', () => {
    expect(roomLinks('room-1', [entry(undefined), entry(['spend-нет'])], debts())).toBe(0)
  })

  it('связь с уже удалённой тратой не в счёт: доля и так не считается', () => {
    expect(roomLinks('room-1', [entry(['spend-1'])], debts({ roomSpends: [{ ...spend, deleted: true }] }))).toBe(0)
  })
})

describe('комнату держит своя доля, посчитанная расходом (Р-75)', () => {
  const people = [
    { id: ANYA, updatedAt: AT, name: 'Аня', self: true as const },
    { id: BORYA, updatedAt: AT, name: 'Боря' },
  ]
  const byFriend: RoomSpend = { ...spend, payerId: BORYA }

  it('платил друг — доля названа числом трат и суммой, и комната занята', () => {
    const more: RoomSpend = { ...byFriend, id: 'spend-3', title: 'Вода', amount: 20000 }
    const links = linksOf('room-1', [], debts({ people, roomSpends: [byFriend, more, otherSpend] }), [])
    expect(links).toEqual({ all: 0, byReceipt: 0, friends: { count: 2, amount: 60000 } })
    expect(isHeld(links)).toBe(true)
  })

  it('платил я, платил друг в другой комнате или трата удалена — комната свободна', () => {
    for (const roomSpends of [
      [spend, otherSpend],
      [spend, { ...otherSpend, payerId: BORYA }],
      [{ ...byFriend, deleted: true as const }],
    ]) {
      const links = linksOf('room-1', [], debts({ people, roomSpends }), [])
      expect(links).toEqual({ all: 0, byReceipt: 0 })
      expect(isHeld(links)).toBe(false)
    }
  })

  it('на трату друга ссылается операция — держит она, доля второй раз не названа', () => {
    const links = linksOf('room-1', [entry(['spend-1'])], debts({ people, roomSpends: [byFriend] }), [])
    expect(links).toEqual({ all: 1, byReceipt: 0 })
    expect(isHeld(links)).toBe(true)
  })

  it('держат и доля, и связанный перевод — снять связь не советуем: комнату это не освободит', () => {
    const linked = [entry(['tr-1'])]
    const both = linksOf('room-1', linked, debts({ people, roomSpends: [byFriend] }), [])
    expect(both).toEqual({ all: 1, byReceipt: 0, friends: { count: 1, amount: 50000 } })
    expect(untieHelps(both)).toBe(false)
    // Держат одни связанные операции — совет прежний; не держит никто — советовать нечего.
    expect(untieHelps(linksOf('room-1', linked, debts({ people }), []))).toBe(true)
    expect(untieHelps(linksOf('room-1', [], debts({ people }), []))).toBe(false)
  })
})

describe('связи комнаты через разделённый чек (Р-69)', () => {
  const paid = entry(undefined)
  /** Чек операции `paid`; трата с его `id` — `spend-1` в комнате «Лето». */
  const receipt = (over: Partial<Receipt> = {}): Receipt => ({
    id: 'spend-1',
    updatedAt: AT,
    date: '2026-09-12',
    shop: 'Лавка «Ромашка»',
    accountId: 'acc',
    total: { amount: 100000, currency: 'RUB' },
    lines: [{ text: 'МЯЧИ', qty: 1, unit: 'pcs', sum: 100000 }],
    entryId: paid.id,
    ext: 'x1',
    ...over,
  })

  it('держит комнату, как ручная, и названа отдельно', () => {
    expect(linksOf('room-1', [paid, entry(['tr-1'])], debts(), [receipt()])).toEqual({ all: 2, byReceipt: 1 })
    expect(linksOf('room-2', [paid], debts(), [receipt()])).toEqual({ all: 0, byReceipt: 0 })
  })

  it('держит и чек — снять ручную связь не советуем, сколько бы их ни было', () => {
    expect(untieHelps(linksOf('room-1', [paid, entry(['tr-1'])], debts(), [receipt()]))).toBe(false)
    expect(untieHelps(linksOf('room-1', [paid], debts(), [receipt()]))).toBe(false)
  })

  it('«Снять деление» советуем, только когда держат одни разделённые чеки (Р-101)', () => {
    expect(unsplitHelps(linksOf('room-1', [paid], debts(), [receipt()]))).toBe(true)
    // Чек и связь руками: снятое деление комнату не освободит.
    expect(unsplitHelps(linksOf('room-1', [paid, entry(['tr-1'])], debts(), [receipt()]))).toBe(false)
    // Чек и своя доля в трате друга.
    const people = [{ id: ANYA, updatedAt: AT, name: 'Аня', self: true as const }]
    const byFriend: RoomSpend = { ...spend, id: 'spend-3', title: 'Вода', payerId: BORYA }
    const mixed = linksOf('room-1', [paid], debts({ people, roomSpends: [spend, byFriend] }), [receipt()])
    expect(mixed).toEqual({ all: 1, byReceipt: 1, friends: { count: 1, amount: 50000 } })
    expect(unsplitHelps(mixed)).toBe(false)
    // Чеков нет — советовать нечего.
    expect(unsplitHelps(linksOf('room-1', [entry(['tr-1'])], debts(), []))).toBe(false)
  })

  it('операции у чека нет, чек или операция удалены — комната свободна', () => {
    const { entryId: _entryId, ...waiting } = receipt()
    expect(linksOf('room-1', [paid], debts(), [waiting]).all).toBe(0)
    expect(linksOf('room-1', [paid], debts(), [receipt({ deleted: true })]).all).toBe(0)
    expect(linksOf('room-1', [{ ...paid, deleted: true }], debts(), [receipt()]).all).toBe(0)
  })

  it('удаление траты чека вернёт операцию в расход целиком — и только её', () => {
    expect(receiptEntries(['spend-1'], [paid, entry(['spend-1'])], debts(), [receipt()])).toBe(1)
    expect(receiptEntries(['spend-2'], [paid], debts(), [receipt()])).toBe(0)
    expect(receiptEntries([], [paid], debts(), [receipt()])).toBe(0)
  })

  it('у операции есть ручная связь — удаление траты чека её расход не меняет', () => {
    expect(receiptEntries(['spend-1'], [{ ...paid, refs: ['tr-1'] }], debts(), [receipt()])).toBe(0)
  })
})
