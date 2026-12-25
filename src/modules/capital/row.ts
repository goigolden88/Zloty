/**
 * «Новый снимок» — строкой по всем счетам сразу, как строка таблицы (Р-39).
 *
 * Поля заполнены прошлыми значениями: человек меняет то, что изменилось.
 * **Стёртая сумма — вопрос: как было или ноль** (Р-78); без ответа не
 * пишется ничего. Пустое поле, где суммы и не было, — снимка нет. У счёта
 * с частями — поле на каждую часть; отложенный платёж вписывается суммой
 * к возврату, а хранится со знаком минус (Р-35). Погашенный — ноль — им
 * и остаётся: признак берётся из прошлых снимков (Р-83). Часть с нулём
 * можно убрать: снимок запишется без неё (Р-94).
 *
 * Сохранить строку на дату, где у счёта уже есть снимок, — значит поправить
 * его: прежние записи этой даты уходят в надгробия, иначе две записи одной
 * даты сложились бы и удвоили счёт.
 */

import type { Account, Balance, Currency } from '../../app/model.ts'
import { findCurrency, parseShown, shownValue } from '../money/money.ts'
import { capitalAccounts, latestOf } from './capital.ts'

/** Имя части отложенного платежа по умолчанию. */
export const DEFERRED_PART = 'кредитка'

/** Имя основной части, когда рядом появился отложенный платёж. */
export const MAIN_PART = 'на счёте'

export type PartDraft = {
  /** Имя части; пусто — весь счёт. */
  part: string
  /** Как вписано в поле, в единице показа валюты. */
  value: string
  /** С чего начиналось поле — показать, что осталось прежним, и вернуть стёртое. Пусто — снимка не было. */
  was: string
  /** Отложенный платёж: в поле — сумма к возврату, в записи — со знаком минус. */
  deferred: boolean
}

export type RowDraft = {
  accountId: string
  parts: PartDraft[]
  /** Прошлые суммы убранных частей (Р-94), как в `was`; частей без прошлой суммы здесь нет. */
  dropped?: string[]
}

/**
 * Черновик строки на дату: каждый живой счёт капитала, кроме архивных,
 * с частями и суммами последнего снимка не позже этой даты.
 */
export function draftRow(
  accounts: readonly Account[],
  balances: readonly Balance[],
  currencies: readonly Currency[],
  day: string,
): RowDraft[] {
  return capitalAccounts(accounts)
    .filter((account) => !account.archived)
    .sort((a, b) => a.order - b.order)
    .map((account) => {
      const currency = findCurrency(currencies, account.currency)
      const found = latestOf(balances, account.id, day)
      const named = found.filter((each) => each.part !== undefined)
      const used = named.length > 0 ? named : found
      if (used.length === 0 || !currency) {
        return { accountId: account.id, parts: [{ part: '', value: '', was: '', deferred: false }] }
      }
      return {
        accountId: account.id,
        parts: used.map((each) => {
          const value = shownValue(Math.abs(each.amount), currency)
          return { part: each.part ?? '', value, was: value, deferred: isDeferred(each, balances) }
        }),
      }
    })
}

/**
 * Отложенный ли это платёж (Р-83). У ненулевой суммы говорит знак, а у нуля
 * его нет: погашенная кредитка — та, чья последняя ненулевая сумма была
 * к возврату. Не было такой суммы никогда — часть обычная.
 */
function isDeferred(found: Balance, balances: readonly Balance[]): boolean {
  if (found.amount !== 0) return found.amount < 0
  let last: Balance | null = null
  for (const each of balances) {
    if (each.deleted || each.amount === 0 || each.date > found.date) continue
    if (each.accountId !== found.accountId || each.part !== found.part) continue
    if (last === null || each.date > last.date) last = each
  }
  return last !== null && last.amount < 0
}

/** Добавить отложенный платёж к счёту: основная сумма становится частью со своим именем. */
export function withDeferred(row: RowDraft): RowDraft {
  const parts = row.parts.map((each) => (each.part === '' && !each.deferred ? { ...each, part: MAIN_PART } : each))
  return { ...row, parts: [...parts, { part: DEFERRED_PART, value: '', was: '', deferred: true }] }
}

/**
 * Можно ли убрать часть из нового снимка (Р-94): в её поле ноль, а у другой
 * части счёта сумма вписана. Без неё счёт в снимок не попал бы вовсе,
 * и в капитале осталась бы прежняя сумма. Округлённое до нуля — не ноль.
 */
export function removable(row: RowDraft, index: number, currency: Currency): boolean {
  const part = row.parts[index]
  const zero = part ? parseShown(part.value, currency) : null
  if (!zero || zero.amount !== 0 || zero.rounded) return false
  return row.parts.some((each, at) => at !== index && parseShown(each.value, currency) !== null)
}

/** Строка без части (Р-94). Убрать нельзя — строка прежняя. */
export function withoutPart(row: RowDraft, index: number, currency: Currency): RowDraft {
  if (!removable(row, index, currency)) return row
  const was = row.parts[index]?.was.trim() ?? ''
  const parts = row.parts.filter((_, at) => at !== index)
  return was === '' ? { ...row, parts } : { ...row, parts, dropped: [...(row.dropped ?? []), was] }
}

/**
 * Все поля строки остались как были. Пустая строка прежней не считается —
 * её просто нет; убрана часть, где в прошлый раз лежали деньги, — строка изменена.
 */
export function unchanged(row: RowDraft): boolean {
  if (row.dropped?.some((was) => /[1-9]/.test(was))) return false
  return row.parts.some((each) => each.value.trim() !== '') && row.parts.every((each) => each.value.trim() === each.was.trim())
}

/** Сумма была, а поле пустое: как было или ноль — решает человек (Р-78). */
export function erased(part: PartDraft): boolean {
  return part.value.trim() === '' && part.was.trim() !== ''
}

/** Прошлая сумма для кнопки «Как было»: «6 000», «12 000 к возврату». */
export function wasShown(part: PartDraft): string {
  const [whole = '', frac] = part.was.trim().split(',')
  const grouped = whole.replace(/\B(?=(\d{3})+$)/g, ' ')
  return `${frac ? `${grouped},${frac}` : grouped}${part.deferred ? ' к возврату' : ''}`
}

/**
 * Сколько на счёте по вписанному: сумма частей, отложенный платёж —
 * с минусом. Не вписано ничего, стёрто без ответа или не сумма — null.
 */
export function rowTotal(row: RowDraft, currency: Currency): number | null {
  const filled = row.parts.filter((each) => each.value.trim() !== '')
  if (filled.length === 0 || row.parts.some(erased)) return null
  let total = 0
  for (const each of filled) {
    const parsed = parseShown(each.value, currency)
    if (!parsed) return null
    total += each.deferred ? -parsed.amount : parsed.amount
  }
  return total
}

export type RowProblem = {
  accountId: string
  /** Какая часть счёта; нет — счёт целиком. */
  part?: string
  reason: string
}

export type RowWrites = {
  /** Новые снимки. */
  put: Balance[]
  /** Прежние снимки той же даты у тех же счетов — в надгробия. */
  removed: Balance[]
  /** Счета, у которых оставлен снимок, появившийся, пока форма была открыта (Р-100). Таких нет — поля нет. */
  kept?: string[]
  /** По какому счёту что не так; есть хоть одна — не пишется ничего. */
  problems: RowProblem[]
}

/**
 * Снимок даты целиком — в надгробия (Р-99): все живые остатки дня, все части
 * всех счетов, и архивных, и счетов истории, которых в капитале не видно.
 * Писать одной пачкой: так «Недавно удалённое» вернёт их одним действием.
 */
export function snapshotRemoval(balances: readonly Balance[], day: string, now: string): Balance[] {
  return balances
    .filter((each) => !each.deleted && each.date === day)
    .map((each) => ({ ...each, deleted: true, updatedAt: now }))
}

/** Как назвать часть в отказе: по имени, а имя стёрто — по месту в строке. */
function partName(row: RowDraft, index: number): string | undefined {
  const part = row.parts[index]
  const name = part?.part.trim()
  if (name) return name
  if (part?.deferred) return 'отложенный платёж'
  return row.parts.length > 1 ? `часть ${index + 1}` : undefined
}

/** Что форма знала, когда её открыли или сменили в ней дату (Р-100). */
export type RowSeen = {
  /** Строки, какими форма их показала. */
  rows: readonly RowDraft[]
  /** Снимки, которые тогда были. */
  balances: readonly Balance[]
}

/** Человек строку не менял: те же части, имена и суммы, что показала форма. */
function untouched(row: RowDraft, seen: RowSeen): boolean {
  const was = seen.rows.find((each) => each.accountId === row.accountId)
  if (!was || row.dropped || was.parts.length !== row.parts.length) return false
  return row.parts.every((each, index) => {
    const old = was.parts[index]
    return old?.part.trim() === each.part.trim() && old.value.trim() === each.value.trim() && old.deferred === each.deferred
  })
}

/** У счёта на эту дату есть снимок, которого форма не видела: новый или с тех пор исправленный. */
function appeared(accountId: string, day: string, balances: readonly Balance[], seen: RowSeen): boolean {
  return balances.some(
    (each) =>
      !each.deleted &&
      each.accountId === accountId &&
      each.date === day &&
      !seen.balances.some((old) => !old.deleted && old.id === each.id && old.updatedAt === each.updatedAt),
  )
}

/**
 * Что записать по строке: снимки заполненных счетов на одну дату.
 *
 * `data.balances` — свежее чтение базы, `seen` — что форма знала раньше.
 * Нетронутая строка поверх снимка, появившегося с тех пор, не пишется (Р-100):
 * в ней прошлые суммы, а не ответ человека. Такие счета — в `kept`.
 */
export function rowWrites(
  rows: readonly RowDraft[],
  data: { accounts: readonly Account[]; balances: readonly Balance[]; currencies: readonly Currency[] },
  day: string,
  ctx: { newId: () => string; now: string },
  seen?: RowSeen,
): RowWrites {
  const put: Balance[] = []
  const removed: Balance[] = []
  const kept: string[] = []
  const problems: RowWrites['problems'] = []

  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) {
    return { put, removed, problems: [{ accountId: '', reason: `дата «${day}» — не ГГГГ-ММ-ДД` }] }
  }

  for (const row of rows) {
    const account = data.accounts.find((each) => each.id === row.accountId && !each.deleted)
    if (!account) continue

    if (seen && untouched(row, seen) && appeared(account.id, day, data.balances, seen)) {
      kept.push(account.id)
      continue
    }

    if (row.parts.some(erased)) {
      row.parts.forEach((each, index) => {
        if (!erased(each)) return
        const part = partName(row, index)
        problems.push({ accountId: account.id, ...(part ? { part } : {}), reason: 'пусто — как было или ноль?' })
      })
      continue
    }

    const filled = row.parts.filter((each) => each.value.trim() !== '')
    const problem = (reason: string) => problems.push({ accountId: account.id, reason })
    if (filled.length === 0) {
      // Часть убрана, а сумму рядом потом стёрли: пропустить счёт — оставить в капитале прежнюю.
      if (row.dropped) problem('часть убрана, а другой суммы нет — впишите сумму или ноль')
      continue
    }

    const currency = findCurrency(data.currencies, account.currency)
    if (!currency) {
      problem(`валюты ${account.currency} нет в справочнике`)
      continue
    }

    const names = filled.map((each) => each.part.trim())
    if (filled.length > 1 && names.some((name) => name === '')) {
      problem('у счёта несколько сумм — назовите каждую часть')
      continue
    }
    if (new Set(names).size < names.length) {
      problem('две части с одним именем')
      continue
    }
    if (filled.some((each) => each.deferred && each.part.trim() === '')) {
      problem('назовите отложенный платёж — например, «кредитка»')
      continue
    }

    const made: Balance[] = []
    for (const each of filled) {
      const parsed = parseShown(each.value, currency)
      if (!parsed) {
        problem(`«${each.value}» — не сумма`)
        break
      }
      const part = each.part.trim()
      const record: Balance = {
        id: ctx.newId(),
        updatedAt: ctx.now,
        accountId: account.id,
        date: day,
        // Ноль к возврату — просто ноль, без «минус нуля» в записи.
        amount: each.deferred && parsed.amount > 0 ? -parsed.amount : parsed.amount,
      }
      if (part) record.part = part
      made.push(record)
    }
    if (made.length < filled.length) continue

    put.push(...made)
    removed.push(
      ...data.balances
        .filter((each) => !each.deleted && each.accountId === account.id && each.date === day)
        .map((each) => ({ ...each, deleted: true, updatedAt: ctx.now })),
    )
  }

  if (problems.length > 0) return { put: [], removed: [], problems }
  return kept.length > 0 ? { put, removed, kept, problems } : { put, removed, problems }
}
