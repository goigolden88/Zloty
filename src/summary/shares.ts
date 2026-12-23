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
 * не расход и не доход (Р-05). Трату оплатили несколькими операциями — доля
 * делится между ними (Р-72).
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

/** Кусок доли операции: `spendId` — от траты комнаты, без него — от долга, и это ноль. */
type Part = { spendId?: string; amount: number; currency: string }

/**
 * Доля одной траты между операциями, которыми её оплатили (Р-72): пропорционально
 * суммам, остаток копеек — самой крупной, вместе — ровно доля.
 *
 * Операции в разных валютах по суммам не сравнить (Р-04) — делится поровну.
 * Равные различает `id`: два устройства обязаны посчитать одинаково.
 */
function divided(share: number, payers: readonly Entry[]): Map<string, number> {
  const same = payers.every((each) => each.money.currency === payers[0]?.money.currency)
  const total = payers.reduce((sum, each) => sum + each.money.amount, 0)
  const weights = payers
    .map((each) => ({ id: each.id, weight: same && total > 0 ? each.money.amount : 1 }))
    .sort((a, b) => b.weight - a.weight || (a.id < b.id ? -1 : 1))
  const whole = weights.reduce((sum, each) => sum + each.weight, 0)

  const out = new Map(weights.map(({ id, weight }) => [id, Math.floor((share * weight) / whole)]))
  const largest = weights[0]
  if (largest) {
    const given = [...out.values()].reduce((sum, each) => sum + each, 0)
    out.set(largest.id, (out.get(largest.id) ?? 0) + share - given)
  }
  return out
}

/**
 * Доли всех связанных операций разом.
 *
 * Связей у операции может быть несколько — тогда доли складываются. В разных
 * валютах они не складываются (Р-04), и такая операция не подменяется молча:
 * её называют.
 *
 * **Одна трата — одна доля** (Р-72): ссылается на неё несколько расходных
 * операций — доля делится между ними. Поэтому сюда приходят **все** операции,
 * а не операции месяца: трату могли оплатить на стыке месяцев.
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

  const known: { entry: Entry; parts: Part[]; currency: string }[] = []
  const broken: Entry[] = []
  const mixed: Entry[] = []

  for (const { entry, refs } of linked) {
    const parts: Part[] = []
    let lost = false

    // Одна трата, названная в связи дважды, — всё равно одна.
    for (const ref of new Set(refs)) {
      const spend = spends.get(ref)
      if (spend) {
        const room = rooms.get(events.get(spend.eventId)?.roomId ?? '')
        if (!room) {
          lost = true
          continue
        }
        parts.push({ spendId: ref, amount: shareOf(spend, me.id), currency: room.currency })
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

    known.push({ entry, parts, currency })
  }

  // Кем оплачена каждая трата. Операций, вошедших в расход целиком (связь
  // в никуда, разные валюты), здесь нет: их часть доли не попала бы никуда.
  // Доход траты не оплачивает — в делёж он не входит.
  const payers = new Map<string, Entry[]>()
  for (const { entry, parts } of known) {
    if (entry.kind !== 'expense') continue
    for (const { spendId } of parts) {
      if (spendId !== undefined) payers.set(spendId, [...(payers.get(spendId) ?? []), entry])
    }
  }

  const amounts = new Map<string, Money>()
  for (const { entry, parts, currency } of known) {
    const amount = parts.reduce((sum, part) => {
      const paid = part.spendId === undefined ? undefined : payers.get(part.spendId)
      if (entry.kind !== 'expense' || !paid || paid.length < 2) return sum + part.amount
      return sum + (divided(part.amount, paid).get(entry.id) ?? 0)
    }, 0)
    amounts.set(entry.id, { amount, currency })
  }

  return { amounts, broken, mixed, noSelf: false }
}
