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
 *
 * Держит комнату и своя доля в трате, за которую платил другой (Р-75):
 * операции за ней нет, но расход прошлых месяцев без комнаты уменьшился бы.
 */

import type { Entry, Receipt } from '../app/model.ts'
import type { DebtsData } from '../modules/debts/summary.ts'
import { friendSum, type FriendSum } from './friend-shares.ts'
import { entryLinks } from './shares.ts'

const live = <T extends { deleted?: boolean }>(list: readonly T[]): T[] => list.filter((each) => !each.deleted)

export type RoomLinks = {
  /** Живых операций учёта, связанных с тратой или переводом комнаты. */
  all: number
  /** Из них — через разделённый чек: такая связь снимается на чеке. */
  byReceipt: number
  /** Свои доли в тратах комнаты, посчитанные расходом (Р-74). Поля нет — таких нет. */
  friends?: FriendSum
}

/** Держит ли что-нибудь комнату: операции или свои доли в расходе. */
export function isHeld(links: RoomLinks): boolean {
  return links.all > 0 || links.friends !== undefined
}

/**
 * Советовать ли «снимите связь в операциях»: только когда комнату держат одни
 * связанные операции. Держит ещё и своя доля или разделённый чек — снятая
 * связь комнату не освободит, а перевод снова посчитается вторым расходом.
 */
export function untieHelps(links: RoomLinks): boolean {
  return links.all > 0 && links.byReceipt === 0 && links.friends === undefined
}

/**
 * Советовать ли «Снять деление»: только когда комнату держат одни разделённые
 * чеки (Р-101). Держит ещё и своя доля или связь, поставленная руками, — снятое
 * деление комнату не освободит, а покупка снова войдёт в расход целиком.
 */
export function unsplitHelps(links: RoomLinks): boolean {
  return links.byReceipt > 0 && links.byReceipt === links.all && links.friends === undefined
}

/** Операции и доли, которые держат комнату. */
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
  const spends = live(debts.roomSpends)
    .filter((each) => events.has(each.eventId))
    .map((each) => each.id)
  const targets = new Set([
    ...spends,
    ...live(debts.roomTransfers)
      .filter((each) => each.roomId === roomId)
      .map((each) => each.id),
  ])

  const held = live(entries)
    .map(entryLinks(debts, receipts))
    .filter((link) => link.refs.some((ref) => targets.has(ref)))
  const links: RoomLinks = { all: held.length, byReceipt: held.filter((link) => link.byReceipt).length }
  const friends = friendSum(spends, entries, debts, receipts)
  if (friends) links.friends = friends
  return links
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
