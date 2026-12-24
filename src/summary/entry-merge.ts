/**
 * «Слить с…» (Р-64): две записи одной покупки становятся одной.
 *
 * Сводит учёт и чеки, потому лежит здесь, как `receipt-links.ts`: при
 * слиянии чек второй записи переезжает на оставшуюся. Само ничего
 * не запускается и дубли не угадывает (Р-19) — вторую выбирает человек.
 *
 * — **Остаётся** запись из выписки (с `ext`); у обеих или ни у одной —
 *   та, у которой нажали «Слить с…».
 * — **От оставшейся** — `id`, `ext`, `bankText`, `date`, `time`, `money`,
 *   `accountId`, `toAccountId`: выписка точнее по деньгам и держит ключ
 *   повтора (Р-12, п. 4).
 * — **Своё человека** — `categoryId`, `note`, `special`, `recurringId`,
 *   `for`, `refs`: чего на оставшейся нет, берётся со второй.
 * — **«Сколько пришло»** (`toMoney`, Р-79) — так же, если второй счёт тот же
 *   или на оставшейся не указан: тогда он переходит вместе с суммой, без
 *   счёта она ничего не значит. Выписка отправителя пришедшего не знает.
 * — **Вторая** — надгробие с полями как были и `movedTo` на оставшуюся:
 *   `ext` на ней остаётся, и повтор той же выписки её не вернёт — импорт
 *   берёт ключи из базы вместе с надгробиями.
 */

import { formatMoney } from '../modules/money/money.ts'
import type { Currency, Entry, Receipt } from '../app/model.ts'
import { daysBetween } from './receipt-links.ts'

/** На сколько дней друг от друга могут стоять две записи одной покупки. */
export const MERGE_DAYS = 7

/** Сколько знаков описания выписки или заметки показать в списке кандидатов. */
export const SNIPPET_LENGTH = 40

const live = <T extends { deleted?: boolean }>(list: readonly T[]): T[] => list.filter((each) => !each.deleted)

/**
 * С чем можно слить: живые операции того же счёта и того же вида, с датой
 * в пределах `MERGE_DAYS`; ближайшие по дате — первыми. Итог периода
 * не сливается ни с чем.
 */
export function mergeCandidates(entry: Entry, entries: readonly Entry[]): Entry[] {
  if (entry.period || entry.date === undefined) return []
  const date = entry.date
  return live(entries)
    .filter(
      (each) =>
        each.id !== entry.id &&
        each.accountId === entry.accountId &&
        each.kind === entry.kind &&
        !each.period &&
        each.date !== undefined &&
        daysBetween(each.date, date) <= MERGE_DAYS,
    )
    .sort(
      (a, b) =>
        daysBetween(a.date ?? '', date) - daysBetween(b.date ?? '', date) ||
        (b.date ?? '').localeCompare(a.date ?? '') ||
        (b.time ?? '').localeCompare(a.time ?? ''),
    )
}

/** Начало описания выписки или заметки — для строки кандидата. */
export function entrySnippet(entry: Pick<Entry, 'bankText' | 'note'>): string {
  const text = (entry.bankText ?? entry.note ?? '').trim()
  return text.length > SNIPPET_LENGTH ? `${text.slice(0, SNIPPET_LENGTH)}…` : text
}

export type MergePlan = {
  /** Оставшаяся — со своим человека от второй и новым `updatedAt`. */
  keep: Entry
  /** Вторая — надгробием, поля как были, с `movedTo` на оставшуюся. */
  gone: Entry
  /** Чеки второй — уже с `entryId` оставшейся. */
  receipts: Receipt[]
  /** Осталась та, у которой нажали «Слить с…». */
  keptPressed: boolean
  /** Что переходит со второй на оставшуюся — словами. */
  carried: string[]
}

const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && [...a].sort().join('\n') === [...b].sort().join('\n')

/**
 * Что записать по «Слить» — по свежему чтению обеих записей из базы, а не
 * по экрану: второй тап приходит раньше перерисовки (Р-60), и тогда вторая
 * уже надгробие — «уже слито», ничего не пишется.
 *
 * `pressed` — запись, у которой нажали «Слить с…»; `other` — выбранная.
 */
export function mergeEntries(
  pressed: Entry | undefined,
  other: Entry | undefined,
  receipts: readonly Receipt[],
  now: string,
): MergePlan | { problem: string } {
  if (!pressed || !other) return { problem: 'операции больше нет' }
  if (pressed.id === other.id) return { problem: 'это одна и та же запись' }
  if (pressed.deleted || other.deleted) return { problem: 'уже слито' }
  if (pressed.period || other.period) return { problem: 'итог периода не сливается' }
  if (pressed.accountId !== other.accountId) return { problem: 'записи с разных счетов' }
  if (pressed.kind !== other.kind) return { problem: 'записи разного вида' }
  if (pressed.money.currency !== other.money.currency) return { problem: 'записи в разных валютах' }
  if (pressed.refs?.length && other.refs?.length && !sameList(pressed.refs, other.refs)) {
    return { problem: 'обе связаны с разными тратами или долгами — уберите связь у одной' }
  }
  if (pressed.recurringId && other.recurringId && pressed.recurringId !== other.recurringId) {
    return { problem: 'обе внесены по разным регулярным — у одной записи может быть только одна' }
  }

  const ownReceipts = live(receipts)
  const onPressed = ownReceipts.filter((each) => each.entryId === pressed.id)
  const onOther = ownReceipts.filter((each) => each.entryId === other.id)
  // Два чека на одной операции экран не покажет: второй пропал бы и из
  // «Чеков без операции». Решает человек — отвязать один.
  if (onPressed.length > 0 && onOther.length > 0) {
    return { problem: 'у обеих есть чек — отвяжите чек у одной' }
  }

  const keptPressed = pressed.ext !== undefined || other.ext === undefined
  const kept = keptPressed ? pressed : other
  const second = keptPressed ? other : pressed
  const keep: Entry = { ...kept, updatedAt: now }
  const carried: string[] = []

  if (second.categoryId && second.categoryId !== kept.categoryId) {
    // Разные категории: у записи выписки её поставила беседа или импорт,
    // у второй — скорее человек руками. Обе ручные — остаётся своя.
    if (!kept.categoryId || kept.ext !== undefined) {
      keep.categoryId = second.categoryId
      carried.push('категория')
    }
  }

  if (second.note && second.note !== kept.note) {
    keep.note = kept.note ? `${kept.note} · ${second.note}` : second.note
    carried.push('заметка')
  }

  if (second.special && !kept.special) {
    keep.special = true
    carried.push('пометка «особая»')
  }

  if (second.recurringId && !kept.recurringId) {
    keep.recurringId = second.recurringId
    carried.push('регулярная')
  }

  if (second.for && !kept.for) {
    keep.for = second.for
    carried.push('«за какой месяц»')
  }

  if (second.refs?.length && !kept.refs?.length) {
    keep.refs = [...second.refs]
    carried.push('связь')
  }

  if (second.toMoney && !kept.toMoney && (!kept.toAccountId || kept.toAccountId === second.toAccountId)) {
    keep.toMoney = second.toMoney
    if (!kept.toAccountId && second.toAccountId) {
      keep.toAccountId = second.toAccountId
      carried.push('второй счёт')
    }
    carried.push('«сколько пришло»')
  }

  const moved = (keptPressed ? onOther : onPressed).map((each) => ({ ...each, entryId: kept.id, updatedAt: now }))
  if (moved.length > 0) carried.push('чек')

  return {
    keep,
    // Заменена, а не удалена: «Недавно удалённое» её не предложит (Я-54 «FamilyCore»).
    gone: { ...second, deleted: true, movedTo: kept.id, updatedAt: now },
    receipts: moved,
    keptPressed,
    carried,
  }
}

/** «Перейдёт: категория, заметка» — или что переходить нечему. */
export function carriedText(plan: Pick<MergePlan, 'carried'>): string {
  return plan.carried.length > 0
    ? `Перейдёт на оставшуюся: ${plan.carried.join(', ')}`
    : 'Переходить нечему: всё нужное уже есть на оставшейся'
}

/**
 * Предупреждение о разных суммах — первой сумма оставшейся. Суммы равны —
 * null: сливать разные можно, но сказать об этом надо до записи.
 */
export function amountWarning(plan: Pick<MergePlan, 'keep' | 'gone'>, currency: Currency | null): string | null {
  if (plan.keep.money.amount === plan.gone.money.amount) return null
  const whose = plan.keep.ext !== undefined ? 'сумма выписки' : 'сумма записи, у которой нажали «Слить с…»'
  return `суммы разные: ${formatMoney(plan.keep.money, currency)} и ${formatMoney(plan.gone.money, currency)} — останется ${whose}`
}
