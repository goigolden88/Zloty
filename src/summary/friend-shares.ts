/**
 * Своя доля в трате, за которую платил другой, — расход в день траты (Р-74).
 *
 * Поужинали втроём, заплатил друг: моя треть — такой же мой расход, как если бы
 * платил я (Р-05). Перевод другу его не заменит: он придёт в другом месяце,
 * связанный с переводом комнаты — ноль (Р-31), а при взаимном зачёте не придёт
 * вовсе. Поэтому момент задаёт трата, а не перевод.
 *
 * Это расчёт, а не запись: операций не создаётся, в ленту и в подбор операции
 * чеку доли не попадают — в `MonthData` они лежат своим полем.
 *
 * Дважды не считается: ссылается на трату живая расходная операция — руками или
 * чеком (`entryLinks`), — считает она, своей долей и в свой день.
 *
 * Перевод другу, пока его операция не связана, — тот же расход второй раз.
 * Похожие пары находит `transferHints` (Р-75), связывает человек.
 */

import type { Entry, Receipt, Room, RoomTransfer } from '../app/model.ts'
import { shareOf } from '../modules/debts/split.ts'
import { selfOf, type DebtsData } from '../modules/debts/summary.ts'
import type { FriendShare } from '../modules/ledger/month.ts'
import { daysBetween, RECEIPT_DAYS, takenEntries } from './receipt-links.ts'
import { paidByOthers, type SplitDebts } from './receipt-split.ts'
import { entryLinks } from './shares.ts'

/**
 * Доли по всем живым тратам комнат, за которые платил другой. Закрытая комната
 * считается: рассчитались — расход остался расходом. Пометки «это я» нет — чья
 * доля своя, неизвестно, и список пуст.
 *
 * Операции — все, а не одного месяца: оплатить трату могли в другом.
 */
export function friendShares(
  entries: readonly Entry[],
  debts: SplitDebts,
  receipts: readonly Receipt[],
): FriendShare[] {
  const me = selfOf(debts.people)
  if (!me) return []

  const others = paidByOthers(debts)
  if (others.size === 0) return []

  const linkOf = entryLinks(debts, receipts)
  const counted = new Set(
    entries.filter((each) => !each.deleted && each.kind === 'expense').flatMap((each) => linkOf(each).refs),
  )
  const roomOf = new Map(debts.roomEvents.map((each) => [each.id, each.roomId]))
  const currencyOf = new Map(debts.rooms.map((each) => [each.id, each.currency]))
  // `id` траты чека равен `id` чека (Р-68): категорию учёта знает он.
  const categoryOf = new Map(receipts.filter((each) => !each.deleted).map((each) => [each.id, each.categoryId]))

  const out: FriendShare[] = []
  for (const spend of debts.roomSpends) {
    if (spend.deleted || !others.has(spend.id) || counted.has(spend.id)) continue
    const amount = shareOf(spend, me.id)
    const currency = currencyOf.get(roomOf.get(spend.eventId) ?? '')
    if (amount <= 0 || currency === undefined) continue

    const share: FriendShare = {
      id: spend.id,
      kind: 'expense',
      paidByOther: true,
      date: spend.date,
      money: { amount, currency },
    }
    const categoryId = categoryOf.get(spend.id)
    if (categoryId !== undefined) share.categoryId = categoryId
    out.push(share)
  }
  return out
}

/** Сколько из этих трат — своей долей в расходе и на сколько, в валюте комнаты. */
export type FriendSum = { count: number; amount: number }

/**
 * Что уйдёт из расхода вместе с этими тратами одной комнаты (Р-75): её саму
 * это держит, а перед удалением траты или события называется. Таких нет — null.
 */
export function friendSum(
  spendIds: readonly string[],
  entries: readonly Entry[],
  debts: SplitDebts,
  receipts: readonly Receipt[],
): FriendSum | null {
  const wanted = new Set(spendIds)
  const own = friendShares(entries, debts, receipts).filter((each) => wanted.has(each.id))
  return own.length > 0 ? { count: own.length, amount: own.reduce((sum, each) => sum + each.money.amount, 0) } : null
}

// ─── Перевод другу, посчитанный вторым расходом (Р-75) ─────────────────────

/** Что подсказке нужно из долгов: траты комнат и переводы. */
export type HintDebts = SplitDebts & Pick<DebtsData, 'roomTransfers'>

/** Перевод комнаты и операции, похожие на него. */
export type TransferHint = {
  transfer: RoomTransfer
  room: Room
  /** Подошедшие операции, хотя бы одна. */
  entries: Entry[]
  /** Сколько переводов подошло к этим операциям, считая этот. */
  transfers: number
  /** Операция для кнопки «Связать»: пара единственная с обеих сторон. Иначе — null, выбирает человек. */
  only: Entry | null
}

/**
 * Несвязанные операции, похожие на перевод другу (Р-75).
 *
 * Перевод — живой, в живой комнате, отправил его я, и не связан ни с одной
 * операцией; в комнате есть своя доля, посчитанная расходом. Операция — живой
 * расход без связи и без чека, на ту же сумму в той же валюте, не дальше
 * `RECEIPT_DAYS` от перевода. Приложение только показывает: совпасть сумма
 * и день могут и случайно (Р-19).
 */
export function transferHints(
  entries: readonly Entry[],
  debts: HintDebts,
  receipts: readonly Receipt[],
): TransferHint[] {
  const me = selfOf(debts.people)
  if (!me) return []
  const counted = new Set(friendShares(entries, debts, receipts).map((each) => each.id))
  if (counted.size === 0) return []

  const roomOf = new Map(debts.roomEvents.map((each) => [each.id, each.roomId]))
  const shared = new Set(debts.roomSpends.filter((each) => counted.has(each.id)).map((each) => roomOf.get(each.eventId)))
  const rooms = new Map(debts.rooms.filter((each) => !each.deleted && shared.has(each.id)).map((each) => [each.id, each]))

  const linkOf = entryLinks(debts, receipts)
  const alive = entries.filter((each) => !each.deleted)
  const linked = new Set(alive.flatMap((each) => linkOf(each).refs))
  const withReceipt = takenEntries(receipts)
  const free = alive.filter(
    (each) => each.kind === 'expense' && linkOf(each).refs.length === 0 && !withReceipt.has(each.id),
  )

  const found: { transfer: RoomTransfer; room: Room; entries: Entry[] }[] = []
  for (const transfer of debts.roomTransfers) {
    const room = rooms.get(transfer.roomId)
    if (transfer.deleted || !room || transfer.fromId !== me.id || linked.has(transfer.id)) continue
    const fit = free.filter(
      (each) =>
        each.date !== undefined &&
        each.money.amount === transfer.amount &&
        each.money.currency === room.currency &&
        daysBetween(each.date, transfer.date) <= RECEIPT_DAYS,
    )
    if (fit.length > 0) found.push({ transfer, room, entries: fit })
  }

  return found
    .map((each) => {
      const transfers = found.filter((other) => other.entries.some((entry) => each.entries.includes(entry))).length
      const [first] = each.entries
      const only = first && each.entries.length === 1 && transfers === 1 ? first : null
      return { ...each, transfers, only }
    })
    .sort((a, b) => b.transfer.date.localeCompare(a.transfer.date) || (a.transfer.id < b.transfer.id ? -1 : 1))
}

/** Подсказки месяца — по дню операции: её месяц и посчитан лишним расходом. */
export function hintsOfMonth(hints: readonly TransferHint[], month: string): TransferHint[] {
  return hints.filter((each) => each.entries.some((entry) => entry.date?.startsWith(`${month}-`)))
}

/**
 * Что записать по «Связать» на «Месяце» — по свежему чтению базы (Р-60):
 * операцию за это время могли связать или удалить, перевод — тоже. Тогда
 * не пишется ничего и сказано почему.
 */
export function hintToWrite(
  entryId: string,
  transferId: string,
  fresh: { entries: readonly Entry[]; debts: HintDebts; receipts: readonly Receipt[] },
  now: string,
): { entry: Entry } | { problem: string } {
  const entry = fresh.entries.find((each) => each.id === entryId && !each.deleted)
  if (!entry) return { problem: 'операции больше нет' }
  if (entryLinks(fresh.debts, fresh.receipts)(entry).refs.length > 0) return { problem: 'операция уже связана' }
  const hint = transferHints(fresh.entries, fresh.debts, fresh.receipts).find((each) => each.transfer.id === transferId)
  if (hint?.only?.id !== entryId) return { problem: 'записи изменились — проверьте связь в «Операциях»' }
  return { entry: { ...entry, refs: [transferId], updatedAt: now } }
}
