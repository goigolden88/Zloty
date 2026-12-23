import { describe, expect, it } from 'vitest'
import type { Currency, Entry, Loan, Person, Receipt, Room, RoomEvent, RoomSpend, RoomTransfer } from '../app/model.ts'
import type { DebtsData } from '../modules/debts/summary.ts'
import { linkChoices, linkedByOthers, linkNote as noteOf } from './links.ts'
import { ownShares } from './shares.ts'

/** Без чеков, если не сказано иное: ручная связь от них не зависит. */
const linkNote = (entry: Entry, debts: DebtsData, currencies: Currency[], receipts: Receipt[] = []) =>
  noteOf(entry, debts, currencies, receipts)

/** Люди, комнаты и суммы выдуманы: код публичный (CLAUDE.md, «Личные данные»). */
const AT = '2026-09-20T10:00:00.000Z'
const RUB: Currency = { id: 'c1', updatedAt: AT, code: 'RUB', name: 'Рубль', decimals: 2, order: 0 }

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
  date: '2026-08-03',
}

function debts(over: Partial<DebtsData> = {}): DebtsData {
  return {
    people,
    rooms: [room],
    roomEvents: [event],
    roomSpends: [spend],
    roomTransfers: [],
    loans: [loan],
    repayments: [],
    ...over,
  }
}

function entry(refs?: string[]): Entry {
  return {
    id: 'e-1',
    updatedAt: AT,
    kind: 'expense',
    accountId: 'acc',
    money: { amount: 300000, currency: 'RUB' },
    date: '2026-09-12',
    ...(refs ? { refs } : {}),
  }
}

const flat = (value: string) => value.replace(/ | /g, ' ')

describe('с чем можно связать операцию', () => {
  it('траты комнат и долги — разными группами', () => {
    const groups = new Set(linkChoices(debts(), [RUB]).map((each) => each.group))
    expect([...groups].sort()).toEqual(['Долги и возвраты', 'Траты комнат'])
  })

  it('в названии траты — дата, за что, комната и сумма', () => {
    const choice = linkChoices(debts(), [RUB]).find((each) => each.id === 'spend-1')
    expect(flat(choice?.label ?? '')).toBe('12.09.2026 · Ужин · Лето · 3 000,00 ₽')
  })

  it('ближайшее по дате операции стоит первым — за ним и лезут чаще всего', () => {
    const list = linkChoices(debts(), [RUB], '2026-09-12')
    expect(list[0]?.id).toBe('spend-1')
  })

  it('трата комнаты, которой больше нет, в список не попадает', () => {
    expect(linkChoices(debts({ rooms: [] }), [RUB]).some((each) => each.id === 'spend-1')).toBe(false)
  })

  it('удалённое не предлагается', () => {
    const list = linkChoices(debts({ loans: [{ ...loan, deleted: true }] }), [RUB])
    expect(list.some((each) => each.id === 'loan-1')).toBe(false)
  })

  it('переводы комнаты связывать тоже можно: перевод друга приходит на карту', () => {
    const transfer: RoomTransfer = {
      id: 'tr-1',
      updatedAt: AT,
      roomId: 'room-1',
      date: '2026-09-20',
      fromId: BORYA,
      toId: ANYA,
      amount: 100000,
    }
    const choice = linkChoices(debts({ roomTransfers: [transfer] }), [RUB]).find((each) => each.id === 'tr-1')
    expect(flat(choice?.label ?? '')).toBe('20.09.2026 · Боря → Аня · Лето · 1 000,00 ₽')
  })

  it('трата другой операции — с пометкой, но в списке остаётся (Р-72)', () => {
    const label = (mine: Entry, all: Entry[]) => {
      const list = linkChoices(debts(), [RUB], '2026-09-12', linkedByOthers(mine, all, debts(), []))
      return flat(list.find((each) => each.id === 'spend-1')?.label ?? '')
    }
    const card = entry(['spend-1'])
    const cash = { ...entry(), id: 'e-2' }
    expect(label(cash, [card, cash])).toBe('12.09.2026 · Ужин · Лето · 3 000,00 ₽ · уже связана')
    // Своя связь и удалённая операция — не чужие.
    expect(label(card, [card, cash])).toBe('12.09.2026 · Ужин · Лето · 3 000,00 ₽')
    expect(label(cash, [{ ...card, deleted: true }, cash])).toBe('12.09.2026 · Ужин · Лето · 3 000,00 ₽')
  })
})

describe('что написано под связанной операцией', () => {
  it('без связи не пишется ничего', () => {
    expect(linkNote(entry(), debts(), [RUB])).toBeNull()
  })

  it('доля вместе с основанием: сколько и за что', () => {
    expect(flat(linkNote(entry(['spend-1']), debts(), [RUB]) ?? '')).toBe(
      'своя доля 1 000,00 ₽ · Ужин, комната «Лето»',
    )
  })

  it('трату оплатили двумя операциями — под каждой её часть, а не вся доля дважды (Р-72)', () => {
    const card = { ...entry(['spend-1']), money: { amount: 290000, currency: 'RUB' } }
    const cash = { ...entry(['spend-1']), id: 'e-2', money: { amount: 10000, currency: 'RUB' } }
    const { amounts } = ownShares([card, cash], debts(), [])
    expect(flat(noteOf(cash, debts(), [RUB], [], amounts) ?? '')).toBe(
      'своя доля 33,33 ₽ · Ужин, комната «Лето» · это часть от 1 000,00 ₽: трата оплачена несколькими операциями',
    )
  })

  it('долг в поток не входит, и так и сказано', () => {
    expect(linkNote(entry(['loan-1']), debts(), [RUB])).toBe('дал в долг: Боря · в расход и доход не входит')
  })

  it('связь, ведущая в никуда, называется прямо', () => {
    expect(linkNote(entry(['нет-такого']), debts(), [RUB])).toBe(
      'связь ведёт в никуда: записи больше нет, и в расход операция вошла целиком',
    )
  })

  it('без пометки «это я» доля не выдумывается', () => {
    const noSelf = debts({ people: people.map(({ self: _self, ...rest }) => rest) })
    expect(linkNote(entry(['spend-1']), noSelf, [RUB])).toContain('нет пометки «это я»')
  })

  describe('разделённый чек (Р-69)', () => {
    const receipt: Receipt = {
      id: 'receipt-1',
      updatedAt: AT,
      date: '2026-09-12',
      shop: 'Кафе «Ромашка»',
      accountId: 'acc',
      total: { amount: 300000, currency: 'RUB' },
      lines: [{ text: 'УЖИН', qty: 1, unit: 'pcs', sum: 300000 }],
      entryId: 'e-1',
      ext: 'x1',
    }
    const divided = debts({ roomSpends: [spend, { ...spend, id: 'receipt-1', title: 'Кафе «Ромашка»' }] })

    it('та же строка доли — и «по чеку»', () => {
      expect(flat(linkNote(entry(), divided, [RUB], [receipt]) ?? '')).toBe(
        'своя доля 1 000,00 ₽ · Кафе «Ромашка», комната «Лето» · по чеку',
      )
    })

    it('ручная связь главнее — «по чеку» не пишется', () => {
      expect(linkNote(entry(['loan-1']), divided, [RUB], [receipt])).toBe(
        'дал в долг: Боря · в расход и доход не входит',
      )
    })

    it('чек не разделён — строки нет', () => {
      expect(linkNote(entry(), debts(), [RUB], [receipt])).toBeNull()
    })
  })
})
