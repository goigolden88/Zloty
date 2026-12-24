/**
 * Долги в отчёте месяца (Р-29, Р-31).
 *
 * Отчёт собирает `modules/ledger/report.ts`, и про комнаты он не знает —
 * и знать не должен. Числа для него готовятся здесь: это вторая сводка,
 * которой можно смотреть на оба модуля сразу.
 *
 * Две величины, названные Р-31:
 * — сколько в этом месяце **не вошло** в расход как чужая доля и по скольким
 *   операциям. Без этого беседа увидит расход меньше банковского и объяснит
 *   разницу чем угодно. Возвраты и долги чужой долей не бывают — они названы
 *   своей строкой (Р-72);
 * — сколько человеку должны и сколько должен он **на конец месяца**. Долг
 *   не расход и не доход, но он и есть та причина, по которой расход месяца
 *   меньше, чем ушло со счёта.
 */

import type { Entry, Money, Receipt } from '../app/model.ts'
import { debtTotals, type DebtsData } from '../modules/debts/summary.ts'
import { entriesOfMonth } from '../modules/ledger/entries.ts'
import { convertTo, type Missing, type MonthData, type Sum } from '../modules/ledger/month.ts'
import { lastDayOf } from '../shared/core/dates.ts'
import { entryLinks, ownShares } from './shares.ts'

export type ReportDebts = {
  /** Чужая доля, не вошедшая в расход месяца: сумма в базовой и по скольким операциям. */
  cut: { amount: number; entries: number }
  /** Возвраты и долги месяца: не расход и не доход, но деньги пришли или ушли (Р-05, Р-72). */
  moved: { came: Sum; went: Sum }
  /** На конец месяца, в базовой валюте. */
  owedToMe: number
  owedByMe: number
  /** Операции, чья связь ведёт в никуда, и те, у которых связи в разных валютах. */
  broken: number
  mixed: number
  /** Пометки «это я» нет — доли не считались вовсе. */
  noSelf: boolean
  /** Чего не хватило курса: позиция без курса не пропадает молча (Р-04). */
  missing: Missing[]
}

const live = <T extends { deleted?: boolean }>(list: readonly T[]): T[] => list.filter((each) => !each.deleted)

/** Записи долгов по состоянию на день включительно: позже — ещё не случилось. */
function upTo(debts: DebtsData, day: string): DebtsData {
  return {
    people: debts.people,
    rooms: debts.rooms,
    roomEvents: debts.roomEvents,
    roomSpends: live(debts.roomSpends).filter((each) => each.date <= day),
    roomTransfers: live(debts.roomTransfers).filter((each) => each.date <= day),
    loans: live(debts.loans).filter((each) => each.date <= day),
    repayments: live(debts.repayments).filter((each) => each.date <= day),
  }
}

/**
 * Кто кому должен на день включительно — в валютах долгов, без пересчёта.
 * Одно место для отчёта месяца и капитала: второй раз долги не считаются.
 */
export function debtsOn(debts: DebtsData, day: string): { owedToMe: Money[]; owedByMe: Money[] } {
  return debtTotals(upTo(debts, day))
}

/** Числа долгов для отчёта месяца. Долгов нет — всё по нулям. */
export function debtsForReport(input: {
  /** ГГГГ-ММ */
  month: string
  /** Записи учёта — все: доля траты делится и между месяцами. Операции месяца отбираются здесь. */
  entries: readonly Entry[]
  debts: DebtsData
  receipts: readonly Receipt[]
  data: MonthData
}): ReportDebts {
  const { month, debts, receipts, data } = input
  // Чужая доля прошлого месяца в этот расход и не входила: называть её здесь —
  // неправда. По чекам таких операций больше, чем связанных руками (Р-69).
  const entries = entriesOfMonth(input.entries, month).operations
  const end = lastDayOf(month)
  const missing: Missing[] = []

  /** В базовой валюте; курса нет — null, и нехватка записана в `into`. */
  const toBase = (money: Money, day: string, into: Missing[]): number | null => {
    // Нулю курс не нужен: он ноль в любой валюте (Р-72).
    if (money.amount === 0) return 0
    const result = convertTo(money, day, data)
    if (!('missing' in result)) return result.amount
    const { currency, date } = result.missing
    const was = into.find((each) => each.currency === currency && each.date === date)
    if (was) was.count += 1
    else into.push({ ...result.missing })
    return null
  }

  // Доли — по всем операциям, а месяц отбирается после: трату могли оплатить
  // на стыке месяцев, и доля у неё одна (Р-72).
  const shares = ownShares(input.entries, debts, receipts)
  const linkOf = entryLinks(debts, receipts)
  const spends = new Set(live(debts.roomSpends).map((each) => each.id))

  const cut = { amount: 0, entries: 0 }
  const moved = { came: nothing(), went: nothing() }
  for (const entry of entries) {
    const share = shares.amounts.get(entry.id)
    if (!share || entry.kind === 'transfer') continue
    const day = entry.date ?? end

    // За компанию — только расход, связанный с тратой комнаты: разница между
    // суммой банка и своей долей. Возврат чужой долей не бывает.
    if (entry.kind === 'expense' && linkOf(entry).refs.some((ref) => spends.has(ref))) {
      // Чужого в трате нет — не вошло ничего, и курса просить не за что.
      if (share.currency === entry.money.currency && share.amount === entry.money.amount) continue
      const paid = toBase(entry.money, day, missing)
      const mine = paid === null ? null : toBase(share, day, missing)
      if (paid === null || mine === null || paid === mine) continue
      cut.amount += paid - mine
      cut.entries += 1
      continue
    }

    // Остальное с долей ноль — возвраты и долги: их сумма названа отдельно.
    if (share.amount !== 0) continue
    const side = entry.kind === 'income' ? moved.came : moved.went
    const amount = toBase(entry.money, day, side.missing)
    if (amount === null) continue
    side.amount += amount
    side.entries += 1
  }

  const totals = debtsOn(debts, end)
  const sum = (list: readonly Money[]) => list.reduce((all, money) => all + (toBase(money, end, missing) ?? 0), 0)
  const ids = new Set(entries.map((each) => each.id))

  return {
    cut,
    moved,
    owedToMe: sum(totals.owedToMe),
    owedByMe: sum(totals.owedByMe),
    broken: shares.broken.filter((each) => ids.has(each.id)).length,
    mixed: shares.mixed.filter((each) => ids.has(each.id)).length,
    // Пометки нет, но и связанных операций в месяце нет — считать было нечего.
    noSelf: shares.noSelf && entries.some((each) => linkOf(each).refs.length > 0),
    missing,
  }
}

const nothing = (): Sum => ({ amount: 0, entries: 0, missing: [] })
