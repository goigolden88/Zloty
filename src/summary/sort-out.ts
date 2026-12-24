/**
 * «Разобрать» (Р-81): накопившееся в «Прочем» и «Неразобранных поступлениях» —
 * группами по получателю, пачкой и с возвратом; переводы без второго счёта —
 * отдельно.
 *
 * Сводит учёт и чеки (чек держит операцию расходом), потому лежит здесь, как
 * `entry-merge.ts`. Чистые функции: что показать, что записать и что вернуть.
 *
 * — **Пачка пишет по свежему чтению базы, а не по экрану** (Р-60): операцию,
 *   которую за это время разобрали или удалили, она не трогает и называет.
 * — **Вид движения меняет только человек** (Р-19), и не у всякой операции:
 *   связанная с чеком, тратой комнаты, долгом или регулярной переводом
 *   не становится — связь повисла бы на том, что не расход и не доход.
 * — **Перевод — одна запись**: пары для второго счёта не появляется.
 * — **Возврат** кладёт операции ровно как были, но только те, которых
 *   с тех пор никто не трогал.
 */

import type { Account, Category, Currency, CurrencyCode, Entry, Money, Rate, Receipt } from '../app/model.ts'
import { draftOf, editEntry, type EntryData } from '../modules/ledger/entries.ts'
import { isUnsorted, payeeKey, payeeMemory, payeeName } from '../modules/ledger/payee.ts'
import { findCurrency } from '../modules/money/money.ts'
import { findPath } from '../modules/money/rates.ts'
import { plural } from '../shared/core/dates.ts'

// ─── Что разбирать ─────────────────────────────────────────────────────────

/** Операции одного получателя, которые ждут категории. */
export type SortGroup = {
  /** Сторона и ключ получателя. */
  id: string
  /** Имя — из свежей операции. */
  name: string
  side: Category['side']
  /** Свежие сверху. */
  entries: Entry[]
  /** Сумма по каждой валюте: разные не складываются (Р-04). */
  totals: Money[]
  /** Куда этого получателя относили раньше. */
  known: Category | null
}

export type SortOut = {
  /** Крупные по сумме — сверху. */
  groups: SortGroup[]
  /** Без получателя: ручные и слишком общие описания. */
  loose: Entry[]
  /** Переводы, у которых второй счёт не указан. */
  transfers: Entry[]
  /** Сколько операций ждут всего. */
  count: number
}

export type SortData = {
  entries: readonly Entry[]
  categories: readonly Category[]
  currencies: readonly Currency[]
  rates: readonly Rate[]
  /** Валюта итогов: в ней сравниваются группы в разных валютах. */
  base: CurrencyCode | null
  /** Сегодня: по курсу на этот день и сравниваются. */
  day: string
}

/** Категории-метки «разобрать потом» — и архивные: операции в них всё равно ждут. */
function unsortedIds(categories: readonly Category[]): Set<string> {
  return new Set(categories.filter((each) => !each.deleted && isUnsorted(each.name)).map((each) => each.id))
}

/** Ждёт ли запись разбора. Итог периода не ждёт: операций за ним нет. */
function waits(entry: Entry, unsorted: ReadonlySet<string>): boolean {
  if (entry.deleted || entry.period) return false
  if (entry.kind === 'transfer') return !entry.toAccountId
  return entry.categoryId !== undefined && unsorted.has(entry.categoryId)
}

const byDate = (a: Entry, b: Entry) =>
  (b.date ?? '').localeCompare(a.date ?? '') || (b.time ?? '').localeCompare(a.time ?? '') || b.id.localeCompare(a.id)

/** Всё, что ждёт разбора, за всё время — двумя проходами по операциям. */
export function sortOut(data: SortData): SortOut {
  const unsorted = unsortedIds(data.categories)
  const waiting = data.entries.filter((each) => waits(each, unsorted)).sort(byDate)
  const memory = payeeMemory(data.entries, data.categories)

  const groups = new Map<string, SortGroup>()
  const loose: Entry[] = []
  const transfers: Entry[] = []

  for (const entry of waiting) {
    if (entry.kind === 'transfer') {
      transfers.push(entry)
      continue
    }
    const key = payeeKey(entry.bankText)
    if (key === null) {
      loose.push(entry)
      continue
    }
    const id = `${entry.kind}:${key}`
    const group: SortGroup = groups.get(id) ?? {
      id,
      name: payeeName(entry.bankText) ?? key,
      side: entry.kind,
      entries: [],
      totals: [],
      known: memory.recall(entry.kind, entry.bankText),
    }
    group.entries.push(entry)
    const total = group.totals.find((each) => each.currency === entry.money.currency)
    if (total) total.amount += entry.money.amount
    else group.totals.push({ ...entry.money })
    groups.set(id, group)
  }

  const weigh = weigher(data)
  const weights = new Map([...groups.values()].map((group) => [group.id, weigh(group.totals)]))
  return {
    groups: [...groups.values()].sort(
      (a, b) =>
        (weights.get(b.id) ?? 0) - (weights.get(a.id) ?? 0) ||
        b.entries.length - a.entries.length ||
        a.name.localeCompare(b.name, 'ru'),
    ),
    loose,
    transfers,
    count: waiting.length,
  }
}

/**
 * Вес группы для порядка — в валюте итогов по последнему известному курсу,
 * сколь угодно старому: это не итог, а место в списке, и на экран число
 * не идёт. Курса нет вовсе — валюта веса не прибавляет.
 */
function weigher({ currencies, rates, base, day }: SortData): (totals: readonly Money[]) => number {
  const known = new Map<CurrencyCode, number>()
  const rateOf = (code: CurrencyCode) => {
    const was = known.get(code)
    if (was !== undefined) return was
    const rate = base === null ? 1 : (findPath(rates, code, base, day, Number.MAX_SAFE_INTEGER)?.rate ?? 0)
    known.set(code, rate)
    return rate
  }
  return (totals) =>
    totals.reduce((sum, each) => {
      const decimals = findCurrency(currencies, each.currency)?.decimals ?? 2
      return sum + (each.amount / 10 ** decimals) * rateOf(each.currency)
    }, 0)
}

// ─── Почему переводом не станет ────────────────────────────────────────────

/** Операции, к которым привязан живой чек. */
export function entriesWithReceipt(receipts: readonly Receipt[]): Set<string> {
  return new Set(receipts.flatMap((each) => (!each.deleted && each.entryId ? [each.entryId] : [])))
}

/** Чем связана операция — словами; не связана — null. Связанной меняется только категория. */
export function tiedBy(entry: Entry, withReceipt: ReadonlySet<string>): string | null {
  if (withReceipt.has(entry.id)) return 'к ней привязан чек'
  if (entry.refs && entry.refs.length > 0) return 'связана с тратой комнаты или долгом'
  if (entry.recurringId) return 'внесена по регулярной'
  return null
}

/**
 * Что сказать под выбором своего счёта до записи: он в другой валюте, и второй
 * суммы операция не знает (Р-79). Запись это не запрещает. Валюта та же, счёт
 * не выбран или все операции переводом и так не станут — null.
 *
 * У поступления выбранный счёт — «откуда»: неизвестно, сколько ушло, и таким
 * переводом его не записать (`intoTransfer`).
 */
export function currencyNote(
  entries: readonly Entry[],
  account: Account | undefined,
  withReceipt: ReadonlySet<string>,
): string | null {
  if (!account) return null
  const other = entries.filter(
    (each) =>
      each.money.currency !== account.currency &&
      each.accountId !== account.id &&
      (each.kind === 'transfer' || tiedBy(each, withReceipt) === null),
  )
  const first = other[0]
  if (!first) return null

  const count = other.length
  const which =
    count < entries.length ? ` у ${count} ${plural(count, ['операции', 'операций', 'операций'])} из ${entries.length}` : ''
  return first.kind === 'income'
    ? `Счёт в другой валюте (${account.currency}): сколько с него ушло${which}, неизвестно, и переводом поступление не станет. ` +
        'Впишите сумму через «Изменить» у операции.'
    : `Счёт в другой валюте (${account.currency}): сколько на него пришло${which}, неизвестно. ` +
        'Впишите «Сколько пришло» через «Изменить» у операции.'
}

// ─── Записать пачкой ───────────────────────────────────────────────────────

/** Куда отнести: категория — или свой счёт, и тогда операции становятся переводами. */
export type SortAim = { categoryId: string } | { accountId: string }

/** Операция до и после: по этой паре «Вернуть» и работает. */
export type SortChange = { before: Entry; after: Entry }

export type SortMade = {
  changes: SortChange[]
  /** Не тронутые — с причиной; одинаковые причины сложены. */
  skipped: { reason: string; count: number }[]
}

type FreshData = Omit<EntryData, 'categories'> & {
  accounts: readonly Account[]
  categories: readonly Category[]
  receipts: readonly Receipt[]
}

/** Что записать. `ids` — операции, которые человек видел; сами они — из базы. */
export function sortInto(ids: readonly string[], aim: SortAim, data: FreshData, now: string): SortMade {
  const byId = new Map(data.entries.map((each) => [each.id, each]))
  const unsorted = unsortedIds(data.categories)
  const withReceipt = entriesWithReceipt(data.receipts)
  const changes: SortChange[] = []
  const skipped = new Map<string, number>()

  for (const id of ids) {
    const before = byId.get(id)
    const made = !before || before.deleted
      ? { problem: 'операции больше нет' }
      : !waits(before, unsorted)
        ? { problem: 'уже разобрана' }
        : 'categoryId' in aim
          ? intoCategory(before, aim.categoryId, data, withReceipt)
          : intoTransfer(before, aim.accountId, data, withReceipt)
    if (before && 'entry' in made) changes.push({ before, after: { ...made.entry, updatedAt: now } })
    else if ('problem' in made) skipped.set(made.problem, (skipped.get(made.problem) ?? 0) + 1)
  }

  return { changes, skipped: [...skipped].map(([reason, count]) => ({ reason, count })) }
}

type Made = { entry: Entry } | { problem: string }

/** Сумма записи — в черновик и обратно без потерь: знаки — её валюты. */
function draftFrom(entry: Entry, data: FreshData) {
  return draftOf(entry, findCurrency(data.currencies, entry.money.currency)?.decimals ?? 2)
}

function intoCategory(entry: Entry, categoryId: string, data: FreshData, withReceipt: ReadonlySet<string>): Made {
  const category = data.categories.find((each) => each.id === categoryId && !each.deleted)
  if (!category) return { problem: 'категории больше нет' }

  if (entry.kind !== 'transfer') {
    if (category.side !== entry.kind) return { problem: 'категория — другой стороны' }
    // Меняется одно поле: остальное — ключ, строка выписки, связи — как было.
    return { entry: { ...entry, categoryId } }
  }

  // «Это расход»: второго счёта у перевода нет, потому что он не мой.
  const tied = tiedBy(entry, withReceipt)
  if (tied) return { problem: tied }
  return editEntry(entry, { ...draftFrom(entry, data), kind: 'expense', categoryId }, data)
}

function intoTransfer(entry: Entry, accountId: string, data: FreshData, withReceipt: ReadonlySet<string>): Made {
  if (entry.accountId === accountId) return { problem: 'она на этом же счёте' }
  const draft = draftFrom(entry, data)
  if (entry.kind === 'transfer') return editEntry(entry, { ...draft, toAccountId: accountId }, data)

  const tied = tiedBy(entry, withReceipt)
  if (tied) return { problem: tied }
  delete draft.categoryId
  delete draft.special
  if (entry.kind === 'expense') return editEntry(entry, { ...draft, kind: 'transfer', toAccountId: accountId }, data)

  // Пришедшее: счёт операции — куда, выбранный — откуда. Сумма перевода —
  // в валюте «откуда», а из другой валюты известно только пришедшее.
  const from = data.accounts.find((each) => each.id === accountId)
  if (from && from.currency !== entry.money.currency) {
    return { problem: 'счета в разных валютах, и сколько ушло с первого, неизвестно — впишите через «Изменить»' }
  }
  return editEntry(entry, { ...draft, kind: 'transfer', accountId, toAccountId: entry.accountId }, data)
}

// ─── Вернуть ───────────────────────────────────────────────────────────────

/**
 * Что записать по «Вернуть». `changes` — с `after` такими, какими их сохранила
 * база: по `updatedAt` видно, трогал ли операцию кто-то с тех пор — на этом
 * экране или на другом устройстве. Тронутые остаются как есть и считаются.
 */
export function sortBack(
  changes: readonly SortChange[],
  entries: readonly Entry[],
  now: string,
): { entries: Entry[]; touched: number } {
  const byId = new Map(entries.map((each) => [each.id, each]))
  const back = changes.filter(({ after }) => {
    const fresh = byId.get(after.id)
    return fresh !== undefined && !fresh.deleted && fresh.updatedAt === after.updatedAt
  })
  return {
    entries: back.map(({ before }) => ({ ...before, updatedAt: now })),
    touched: changes.length - back.length,
  }
}
