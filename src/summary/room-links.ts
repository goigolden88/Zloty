/**
 * Сколько операций учёта держится за комнату (Р-57) и за её траты (Р-69).
 *
 * Связь идёт со стороны учёта — полем `refs` (Р-31) или от разделённого чека
 * операции (Р-69), — и комната про неё не знает: потому счёт лежит здесь,
 * рядом с `shares.ts`, а не в модуле долгов — только `src/summary/` смотрит
 * на учёт и долги разом. Чем связана операция, говорит `entryLinks`.
 *
 * Считаются связи, которые сейчас дают долю: живая операция, живая трата
 * под живым событием комнаты или живой перевод комнаты. Связь, которая уже
 * ведёт в никуда, удаление комнаты не меняет — её не в счёт.
 */

import type { Entry, Receipt } from '../app/model.ts'
import type { DebtsData } from '../modules/debts/summary.ts'
import { entryLinks } from './shares.ts'

const live = <T extends { deleted?: boolean }>(list: readonly T[]): T[] => list.filter((each) => !each.deleted)

export type RoomLinks = {
  /** Живых операций учёта, связанных с тратой или переводом комнаты. */
  all: number
  /** Из них — через разделённый чек: такая связь снимается на чеке. */
  byReceipt: number
}

/** Операции, которые держат комнату. */
export function roomLinks(
  roomId: string,
  entries: readonly Entry[],
  debts: DebtsData,
  receipts: readonly Receipt[],
): RoomLinks {
  const events = new Set(
    live(debts.roomEvents)
      .filter((each) => each.roomId === roomId)
      .map((each) => each.id),
  )
  const targets = new Set([
    ...live(debts.roomSpends)
      .filter((each) => events.has(each.eventId))
      .map((each) => each.id),
    ...live(debts.roomTransfers)
      .filter((each) => each.roomId === roomId)
      .map((each) => each.id),
  ])

  const held = live(entries)
    .map(entryLinks(debts, receipts))
    .filter((link) => link.refs.some((ref) => targets.has(ref)))
  return { all: held.length, byReceipt: held.filter((link) => link.byReceipt).length }
}

/**
 * Сколько операций вернётся в расход целиком, если удалить эти траты:
 * операции разделённых чеков (Р-69). Связанные руками — не в счёт: у них
 * остаётся своя связь, и называет её «Связь» в «Операциях».
 */
export function receiptEntries(
  spendIds: readonly string[],
  entries: readonly Entry[],
  debts: DebtsData,
  receipts: readonly Receipt[],
): number {
  return live(entries)
    .map(entryLinks(debts, receipts))
    .filter((link) => link.byReceipt && link.refs.some((ref) => spendIds.includes(ref))).length
}
