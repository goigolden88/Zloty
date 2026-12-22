/**
 * Своя доля связанной операции (Р-31, Р-69).
 *
 * Единственное место, которое смотрит на учёт и на долги разом, — потому
 * и лежит в `src/summary/`, а не в модуле: модули друг про друга не знают
 * (02-Архитектура, «Структура кода»). Связь идёт со стороны учёта, полем
 * `refs` операции, или от её разделённого чека; комната про операции
 * не знает вовсе (условие 5 Р-01).
 *
 * Правило одно на расход и на доход: **есть связь — в поток входит доля,
 * а не сумма.** У траты комнаты доля — сумма долей человека с пометкой
 * `self`; у разового долга, возврата и перевода комнаты — ноль: долги
 * не расход и не доход (Р-05).
 *
 * Ничего не угадывается: операция без `refs` и без разделённого чека
 * считается целиком, как была (Р-19 — тот же принцип, что у встречных
 * переводов).
 */

import type { Entry, Money, Receipt } from '../app/model.ts'
import { shareOf } from '../modules/debts/split.ts'
import { selfOf, type DebtsData } from '../modules/debts/summary.ts'

export type Shares = {
  /** По `id` операции — сколько из неё настоящий поток. Нет записи — вся сумма. */
  amounts: Map<string, Money>
  /** Связь никуда не ведёт: запись удалили на другом устройстве. */
  broken: Entry[]
  /** Связи в разных валютах: сложить их нельзя, доля не считается. */
  mixed: Entry[]
  /** Пометки «это я» нет — чью долю брать, неизвестно. */
  noSelf: boolean
}

const EMPTY: Shares = { amounts: new Map(), broken: [], mixed: [], noSelf: false }

const live = <T extends { deleted?: boolean }>(list: readonly T[]): T[] => list.filter((each) => !each.deleted)

/** Чем связана операция. Пустые `refs` — ничем: считается целиком. */
export type EntryLink = {
  /** `id` трат, долгов, возвратов и переводов. */
  refs: readonly string[]
  /** Связь — от деления чека, а не поставлена руками: снимается на чеке. */
  byReceipt: boolean
}

const NO_LINK: EntryLink = { refs: [], byReceipt: false }

/**
 * Чем связана операция — одна функция на все места, где читается связь (Р-69).
 *
 * Ручные `refs` главнее: есть они — чек к ним ничего не добавляет, и доля
 * дважды не вычитается. Нет их — трата разделённого чека операции: её `id`
 * равен `id` чека (Р-68). Чек разделён, пока живы трата, её событие
 * и комната; чек операции — первый живой, тот же, что показывает экран
 * (`receiptOf`).
 *
 * Связь по чеку выводится, а не хранится: в `refs` её не дописывать — правка
 * операции сохраняет `refs`, и выведенная связь пережила бы снятое деление.
 */
export function entryLinks(
  debts: Pick<DebtsData, 'rooms' | 'roomEvents' | 'roomSpends'>,
  receipts: readonly Receipt[],
): (entry: Entry) => EntryLink {
  const rooms = new Set(live(debts.rooms).map((each) => each.id))
  const events = new Set(
    live(debts.roomEvents)
      .filter((each) => rooms.has(each.roomId))
      .map((each) => each.id),
  )
  const spends = new Set(
    live(debts.roomSpends)
      .filter((each) => events.has(each.eventId))
      .map((each) => each.id),
  )

  const byEntry = new Map<string, EntryLink>()
  for (const receipt of live(receipts)) {
    if (!receipt.entryId || byEntry.has(receipt.entryId)) continue
    byEntry.set(receipt.entryId, spends.has(receipt.id) ? { refs: [receipt.id], byReceipt: true } : NO_LINK)
  }

  return (entry) =>
    entry.refs && entry.refs.length > 0
      ? { refs: entry.refs, byReceipt: false }
      : (byEntry.get(entry.id) ?? NO_LINK)
}

/**
 * Доли всех связанных операций разом.
 *
 * Связей у операции может быть несколько — тогда доли складываются. В разных
 * валютах они не складываются (Р-04), и такая операция не подменяется молча:
 * её называют.
 */
export function ownShares(entries: readonly Entry[], debts: DebtsData, receipts: readonly Receipt[]): Shares {
  const linkOf = entryLinks(debts, receipts)
  const linked = live(entries)
    .map((entry) => ({ entry, refs: linkOf(entry).refs }))
    .filter((each) => each.refs.length > 0)
  if (linked.length === 0) return EMPTY

  const me = selfOf(debts.people)
  if (!me) return { ...EMPTY, noSelf: true }

  const spends = new Map(live(debts.roomSpends).map((each) => [each.id, each]))
  const events = new Map(live(debts.roomEvents).map((each) => [each.id, each]))
  const rooms = new Map(live(debts.rooms).map((each) => [each.id, each]))
  const loans = new Map(live(debts.loans).map((each) => [each.id, each]))
  const repayments = new Map(live(debts.repayments).map((each) => [each.id, each]))
  const transfers = new Map(live(debts.roomTransfers).map((each) => [each.id, each]))

  const amounts = new Map<string, Money>()
  const broken: Entry[] = []
  const mixed: Entry[] = []

  for (const { entry, refs } of linked) {
    const parts: Money[] = []
    let lost = false

    for (const ref of refs) {
      const spend = spends.get(ref)
      if (spend) {
        const room = rooms.get(events.get(spend.eventId)?.roomId ?? '')
        if (!room) {
          lost = true
          continue
        }
        parts.push({ amount: shareOf(spend, me.id), currency: room.currency })
        continue
      }

      // Долг, возврат и перевод комнаты — не поток вовсе: доля ноль.
      const loan = loans.get(ref)
      if (loan) {
        parts.push({ amount: 0, currency: loan.money.currency })
        continue
      }
      const repayment = repayments.get(ref)
      if (repayment) {
        parts.push({ amount: 0, currency: repayment.money.currency })
        continue
      }
      const transfer = transfers.get(ref)
      if (transfer) {
        parts.push({ amount: 0, currency: rooms.get(transfer.roomId)?.currency ?? entry.money.currency })
        continue
      }

      lost = true
    }

    if (lost || parts.length === 0) {
      broken.push(entry)
      continue
    }

    const currency = parts[0]?.currency ?? entry.money.currency
    if (parts.some((part) => part.currency !== currency)) {
      mixed.push(entry)
      continue
    }

    amounts.set(entry.id, {
      amount: parts.reduce((sum, part) => sum + part.amount, 0),
      currency,
    })
  }

  return { amounts, broken, mixed, noSelf: false }
}
