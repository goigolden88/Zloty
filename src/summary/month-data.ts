/**
 * Данные расчёта «Месяца» — так, как их собирает экран.
 *
 * Здесь, а не в экране, по двум причинам. Своя доля связанных операций
 * считается по долгам (Р-31), а учёт про них не знает — свести их может
 * только сводка. И пропущенное поле здесь видно тестом: без периодов
 * все расчёты «Месяца» считали особыми только траты с флагом (Р-55),
 * и экран не показывал этого ничем.
 */

import type { Currency, Entry, Note, Rate, Receipt, SpecialPeriod } from '../app/model.ts'
import type { DebtsData } from '../modules/debts/summary.ts'
import type { MonthData } from '../modules/ledger/month.ts'
import { offReasons } from '../modules/ledger/month-off.ts'
import { liveSpecials } from '../modules/ledger/specials.ts'
import { friendShares } from './friend-shares.ts'
import { ownShares } from './shares.ts'

export function monthData(input: {
  entries: readonly Entry[]
  currencies: readonly Currency[]
  rates: readonly Rate[]
  base: string
  debts: DebtsData
  /** Операция разделённого чека входит своей долей (Р-69). */
  receipts: readonly Receipt[]
  specials: readonly SpecialPeriod[]
  /** Заметки — ради отметок «не учитываю» (Р-107, Р-109). */
  notes: readonly Note[]
}): MonthData {
  return {
    entries: input.entries,
    currencies: input.currencies,
    rates: input.rates,
    base: input.base,
    // Связанная операция входит в поток долей, а не суммой (Р-31, Р-69).
    shares: ownShares(input.entries, input.debts, input.receipts).amounts,
    // Платил другой — своя доля в день траты (Р-74). Отдельным полем, а не
    // в `entries`: это расчёт, и операцией он нигде не выглядит.
    friendShares: friendShares(input.entries, input.debts, input.receipts),
    // Расход с датой внутри живого периода — особый (Р-55).
    specials: liveSpecials(input.specials),
    // Отмеченный месяц в сравнения и год не идёт (Р-109).
    off: offReasons(input.notes),
  }
}
