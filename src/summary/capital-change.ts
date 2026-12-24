/**
 * Почему изменился капитал (Р-80, продолжает Р-49): разница двух точек по строкам.
 *
 * Капитал в точках берётся готовым (`fullCapitalOn`), записи счёта — той же
 * функцией, что у сверки (`flowBetween`); здесь разница только делится.
 *
 * — **Сумма строк равна изменению до копейки.** Каждый счёт раскладывается
 *   сам: курс, записанное, остаток. Остаток и есть «не объяснено».
 * — **Курс — на прошлый остаток,** всё, что пришло и ушло после, — по новому
 *   курсу: иначе строки не сложились бы.
 * — **Срок у счёта свой** — между его снимками, взятыми в две точки (Р-39):
 *   записи после старого снимка в капитал ещё не вошли.
 * — **Операции — целиком, без долей:** чужая доля и данное в долг вернутся
 *   строкой «Долги», и вместе они дают ноль.
 * — **Переводы между своими счетами** ни в одну строку не идут: встречные
 *   стороны гасят друг друга в «Не объяснено», а несовпадение — потеря
 *   на обмене — там и остаётся. Поэтому из счёта без записей записанный
 *   перевод вынут: иначе пополнение вложений читалось бы ростом, а его вторая
 *   сторона — пропажей.
 */

import type { Account, CurrencyCode, Entry } from '../app/model.ts'
import {
  capitalAccounts,
  latestOf,
  staleOf,
  usedOf,
  type Holding,
  type Missing,
} from '../modules/capital/capital.ts'
import { findPath } from '../modules/money/rates.ts'
import { flowBetween } from './account-check.ts'
import { fullCapitalOn, toBase, type FullCapital, type FullData } from './capital.ts'

/** Строка раскладки. `amount` — в базовой валюте, со знаком; нулевых строк нет. */
export type ChangeRow =
  /** Прошлый остаток валюты × (новый курс − прошлый). `balance` — в самой валюте. */
  | { kind: 'rate'; amount: number; currency: CurrencyCode; balance: number; was: number | null; now: number | null }
  /** Доходы минус расходы по записям счетов: сколько пришло, ушло и по скольким записям. */
  | { kind: 'own'; amount: number; came: number; left: number; count: number }
  /** «Мне должны» минус «я должен»: на сколько изменилось то и другое. */
  | { kind: 'debts'; amount: number; owedToMe: number; owedByMe: number }
  /** Доходов и расходов по счёту за срок нет. `moved` — записанные переводы, в `amount` их нет. */
  | { kind: 'untracked'; amount: number; account: Account; moved: number }
  /** Счёта в прошлой точке не было. `moved` — из этого пришло записанными переводами. */
  | { kind: 'new'; amount: number; account: Account; moved: number }
  | { kind: 'unexplained'; amount: number }

export type CapitalChange = {
  from: FullCapital
  to: FullCapital
  /** `to.net − from.net` — и сумма всех строк. */
  change: number
  rows: ChangeRow[]
  /**
   * Счёт без курса на одну из дат: по строкам не разложен. `amount` — на
   * сколько итог изменился из-за того, что счёт в нём есть только в одной
   * точке; эта сумма сидит в «Не объяснено».
   */
  unpriced: { account: Account; dates: string[]; amount: number }[]
  /** Валюты долгов, которым курса не хватило: в «Долги» они не вошли. */
  unpricedDebts: { currency: CurrencyCode; date: string }[]
  /** Снимок старше свежей точки; `entries` — сколько записей после него в капитал ещё не вошло. */
  stale: { account: Account; date: string; entries: number }[]
  /** Прошлый снимок старше первой точки: записи счёта считаются с его дня. */
  since: { account: Account; date: string }[]
  /** Итог за период заходит за дату снимка: в «Свои деньги» он не вошёл. */
  crossing: Account[]
  /** Доходов и расходов нет, а перевод сюда без «сколько пришло»: счёт целиком в «Не объяснено». */
  unknown: Account[]
}

/**
 * Какие две точки сравнивать: свежая — последняя, прошлая — последняя
 * не позже начала периода; такой нет — предпоследняя. Точка одна — null.
 */
export function comparedDates(dates: readonly string[], start: string): { from: string; to: string } | null {
  const to = dates.at(-1)
  const earlier = dates.slice(0, -1)
  const from = earlier.filter((date) => date <= start).at(-1) ?? earlier.at(-1)
  return to !== undefined && from !== undefined ? { from, to } : null
}

const valueOf = (holding: Holding | undefined) => (holding?.heldBase ?? 0) - (holding?.deferredBase ?? 0)

const lacksRate = (holding: Holding | undefined) =>
  holding !== undefined && (holding.heldBase === null || holding.deferredBase === null)

/** Чему не хватило курса сверх счетов — долги: «Капитал» считает их вместе. */
function debtsLacking(capital: FullCapital): { currency: CurrencyCode; date: string }[] {
  return capital.missing
    .filter(({ currency, count }) => {
      const own = capital.holdings.filter((each) => each.account.currency === currency)
      const parts = own.flatMap((each) => [each.heldBase, each.deferredBase]).filter((each) => each === null)
      return count > parts.length
    })
    .map(({ currency, date }) => ({ currency, date }))
}

export function capitalChange(data: FullData, entries: readonly Entry[], fromDay: string, toDay: string): CapitalChange {
  const from = fullCapitalOn(data, fromDay)
  const to = fullCapitalOn(data, toDay)

  const byCurrency = new Map<CurrencyCode, { amount: number; balance: number }>()
  const own = { came: 0, left: 0, count: 0 }
  const untracked: ChangeRow[] = []
  const fresh: ChangeRow[] = []
  let unexplained = 0

  const unpriced: CapitalChange['unpriced'] = []
  const since: CapitalChange['since'] = []
  const crossing: Account[] = []
  const unknown: Account[] = []

  const accounts = capitalAccounts(data.accounts).sort((a, b) => a.order - b.order)
  for (const account of accounts) {
    // Снимки, а не `holdings`: закрытого счёта (Р-44) среди них уже нет, а день
    // его нулевого снимка — конец срока, за который берутся записи.
    const before = usedOf(latestOf(data.balances, account.id, fromDay))
    const after = usedOf(latestOf(data.balances, account.id, toDay))
    const was = before[0]
    const last = after[0]
    if (!last) continue

    const held = from.holdings.find((each) => each.account.id === account.id)
    const now = to.holdings.find((each) => each.account.id === account.id)
    const delta = valueOf(now) - valueOf(held)

    const without = [lacksRate(held) ? fromDay : '', lacksRate(now) ? toDay : ''].filter((date) => date !== '')
    if (without.length > 0) {
      unpriced.push({ account, dates: without, amount: delta })
      unexplained += delta
      continue
    }

    const lack: Missing[] = []
    const priced = (amount: number) => toBase({ amount, currency: account.currency }, toDay, data, lack)

    if (!was) {
      const flow = flowBetween(entries, account, fromDay, last.date)
      const moved = priced(flow.arrived - flow.sent)
      if (delta !== 0) fresh.push({ kind: 'new', amount: delta, account, moved })
      continue
    }

    const flow = flowBetween(entries, account, was.date, last.date)
    // Частями, как в капитале: округление у прошлого остатка то же самое,
    // и при том же курсе строка курса — ровно ноль.
    const revalued = priced(held?.held ?? 0) - priced(held?.deferred ?? 0)
    const came = priced(flow.income)
    const left = priced(flow.expense)
    const moved = priced(flow.arrived - flow.sent)
    if (lack.length > 0) {
      // Счёт обнулили, и капиталу его курс не нужен, а раскладке — нужен.
      unpriced.push({ account, dates: [toDay], amount: delta })
      unexplained += delta
      continue
    }

    if (was.date < fromDay && last.date > was.date) since.push({ account, date: was.date })

    const balance = (held?.held ?? 0) - (held?.deferred ?? 0)
    const rate = revalued - valueOf(held)
    if (account.currency !== data.base) {
      const line = byCurrency.get(account.currency) ?? { amount: 0, balance: 0 }
      byCurrency.set(account.currency, { amount: line.amount + rate, balance: line.balance + balance })
    }
    const rest = delta - rate

    const recorded = flow.entries.filter((each) => each.kind !== 'transfer')
    if (flow.crossing.length > 0) crossing.push(account)
    if (recorded.length > 0 || flow.crossing.length > 0 || flow.unknown.length > 0) {
      if (recorded.length === 0 && flow.crossing.length === 0) unknown.push(account)
      own.came += came
      own.left += left
      own.count += recorded.length
      unexplained += rest - (came - left)
      continue
    }

    // Записей нет. В валюте счёта всё объяснили переводы — копейка пересчёта
    // отдельной строкой счёта не становится.
    const total = after.reduce((sum, each) => sum + each.amount, 0)
    if (total - balance === flow.arrived - flow.sent) {
      unexplained += rest
      continue
    }
    if (rest !== moved) untracked.push({ kind: 'untracked', amount: rest - moved, account, moved })
    unexplained += moved
  }

  const owedToMe = to.owedToMe - from.owedToMe
  const owedByMe = to.owedByMe - from.owedByMe

  const rows: ChangeRow[] = [
    ...[...byCurrency].map(
      ([currency, { amount, balance }]): ChangeRow => ({
        kind: 'rate',
        amount,
        currency,
        balance,
        was: findPath(data.rates, currency, data.base, fromDay)?.rate ?? null,
        now: findPath(data.rates, currency, data.base, toDay)?.rate ?? null,
      }),
    ),
    { kind: 'own', amount: own.came - own.left, ...own },
    { kind: 'debts', amount: owedToMe - owedByMe, owedToMe, owedByMe },
    ...untracked,
    ...fresh,
    { kind: 'unexplained', amount: unexplained },
  ]

  return {
    from,
    to,
    change: to.net - from.net,
    rows: rows.filter((each) => each.amount !== 0),
    unpriced,
    unpricedDebts: [...debtsLacking(from), ...debtsLacking(to)],
    stale: staleOf(to).map(({ account, date }) => {
      const flow = flowBetween(entries, account, date, toDay)
      return { account, date, entries: flow.entries.length + flow.crossing.length }
    }),
    since,
    crossing,
    unknown,
  }
}
