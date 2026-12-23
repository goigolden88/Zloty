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
 */

import type { Entry, Receipt } from '../app/model.ts'
import { shareOf } from '../modules/debts/split.ts'
import { selfOf } from '../modules/debts/summary.ts'
import type { FriendShare } from '../modules/ledger/month.ts'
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
