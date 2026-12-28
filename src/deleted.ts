/**
 * Подписи «Недавно удалённого» (Я-54 «FamilyCore») — по хранилищам.
 * null — показывать незачем: такая запись уже есть живой.
 */

import type { DeletedRows } from './shared/core/deleted.ts'
import { formatDateLoose } from './shared/core/dates.ts'
import type { Entry, Money, StoreRecord } from './app/model.ts'
import { entryFeed } from './modules/ledger/feed.ts'
import { offDeletedTitle } from './modules/ledger/month-off.ts'
import { findCurrency, formatMoney } from './modules/money/money.ts'
import type { Data } from './registry.ts'
import { MERGE_DAYS } from './summary/entry-merge.ts'
import { daysBetween } from './summary/receipt-links.ts'

/**
 * Мягкие связи: чек живёт без операции, операция — без «Регулярной». Удалённое
 * нарочно по ним следом не возвращается.
 */
export const DELETED_SOFT: readonly string[] = ['entryId', 'recurringId']

/** Начало подписи у операции, похожей на двойника из «Слить с…». */
export const MAYBE_MERGED = 'Такая же есть — станет две: '

/**
 * Части одного снимка уходят вместе, но у записи «из будущего» время удаления
 * сдвинуто на случайную долю секунды (`stampAfter` ядра). Заменить снимок
 * и удалить новый быстрее двух секунд человеку не успеть.
 */
const ONE_SNAPSHOT_MS = 2000

const sum = (data: Data, money: Money) => formatMoney(money, findCurrency(data.currencies, money.currency))
const person = (data: Data, id: string) => data.people.find((each) => each.id === id)?.name ?? 'человек удалён'
const live = <T extends { deleted?: boolean }>(list: readonly T[], test: (each: T) => boolean) =>
  list.some((each) => !each.deleted && test(each))

/** Сумма внутри комнаты — в её валюте. */
function roomSum(data: Data, roomId: string | undefined, amount: number): string {
  const room = data.rooms.find((each) => each.id === roomId)
  return room ? sum(data, { amount, currency: room.currency }) : String(amount)
}

/**
 * Живые операции того же счёта и вида, записанные не раньше надгробия: среди
 * них — та, что его заменила. Замена пишется той же пачкой, правится — позже.
 */
const after = (gone: Entry, entries: readonly Entry[]) =>
  entries.filter(
    (each) =>
      !each.deleted && each.updatedAt >= gone.updatedAt && each.accountId === gone.accountId && each.kind === gone.kind,
  )

/** Итог периода, который заменила выписка: вернуть — посчитать расход дважды (`replacedTotals`). */
function replacedTotal(total: Entry, entries: readonly Entry[]): boolean {
  const period = total.period
  if (!period) return false
  return after(total, entries).some(
    ({ date, special }) =>
      date !== undefined && date >= period.from && date <= period.to && Boolean(special) === Boolean(total.special),
  )
}

/**
 * Похоже на двойника из «Слить с…» без `movedTo` (до этой версии). Наверняка не
 * узнать: проезд за ту же сумму бывает каждый день, — поэтому пометка, а не null.
 */
function maybeMerged(gone: Entry, entries: readonly Entry[]): boolean {
  const { date, money } = gone
  if (date === undefined) return false
  return after(gone, entries).some(
    (each) =>
      each.date !== undefined &&
      each.money.amount === money.amount &&
      each.money.currency === money.currency &&
      daysBetween(each.date, date) <= MERGE_DAYS,
  )
}

export const deletedRows: DeletedRows<StoreRecord> = {
  // Одна запись настроек; вторая уходит надгробием при сохранении.
  profile: null,
  categories: (category, data) =>
    live(data.categories, (each) => each.side === category.side && each.name === category.name)
      ? null
      : `Категория: ${category.name}`,
  recurring: (each, data) => `Регулярная: ${each.name}, ${sum(data, each.expected)}`,
  rates: (rate, data) =>
    live(data.rates, (each) => each.date === rate.date && each.from === rate.from && each.to === rate.to)
      ? null
      : `Курс ${rate.from} → ${rate.to}: ${String(rate.rate).replace('.', ',')}, ${formatDateLoose(rate.date)}`,
  entries: (entry, data) => {
    // Ту же строку выписки успели загрузить заново.
    if (entry.ext !== undefined && live(data.entries, (each) => each.ext === entry.ext)) return null
    if (replacedTotal(entry, data.entries)) return null
    const [row] = entryFeed({ ...data, entries: [{ ...entry, deleted: false }] })
    if (!row) return null
    // Пометка — впереди: длинную подпись ядро обрежет с конца.
    const warn = maybeMerged(entry, data.entries) ? MAYBE_MERGED : ''
    return `${warn}${row.title}, ${formatDateLoose(row.date)} · ${row.detail}`
  },
  balances: (balance, data) => {
    const same = data.balances.filter((each) => each.accountId === balance.accountId && each.date === balance.date)
    // Предлагается последний остаток счёта на дату. Прежний заменили новым снимком: удалили
    // и новый (Р-99) — вернуть надо его, а не исправленное.
    const at = Date.parse(balance.updatedAt)
    if (same.some((each) => !each.deleted || Date.parse(each.updatedAt) - at > ONE_SNAPSHOT_MS)) return null
    const account = data.accounts.find((each) => each.id === balance.accountId)
    const amount = account ? sum(data, { amount: balance.amount, currency: account.currency }) : String(balance.amount)
    return `Остаток: ${account?.name ?? 'счёт удалён'}, ${amount}, ${formatDateLoose(balance.date)}`
  },
  people: (each) => `Человек: ${each.name}`,
  rooms: (room) => `Комната: ${room.name}`,
  roomEvents: (event) => `Событие: ${event.name}, ${formatDateLoose(event.date)}`,
  roomSpends: (spend, data) => {
    const event = data.roomEvents.find((each) => each.id === spend.eventId)
    return `Трата комнаты: ${spend.title}, ${roomSum(data, event?.roomId, spend.amount)}, ${formatDateLoose(spend.date)}`
  },
  roomTransfers: (each, data) =>
    `Перевод: ${person(data, each.fromId)} → ${person(data, each.toId)}, ${roomSum(data, each.roomId, each.amount)}, ${formatDateLoose(each.date)}`,
  loans: (loan, data) =>
    `Долг: ${person(data, loan.personId)}, ${loan.direction === 'lent' ? 'я дал' : 'я взял'} ${sum(data, loan.money)}, ${formatDateLoose(loan.date)}`,
  repayments: (each, data) => `Возврат долга: ${sum(data, each.money)}, ${formatDateLoose(each.date)}`,
  notes: (note, data) =>
    note.about === 'month'
      ? offDeletedTitle(note, data.notes)
      : `Заметка к капиталу, ${formatDateLoose(note.date)}: ${note.text}`,
  specials: (each) =>
    `Особый период: ${each.title ?? 'без названия'}, ${formatDateLoose(each.from)} — ${formatDateLoose(each.to)}`,
  receipts: (receipt, data) =>
    live(data.receipts, (each) => each.ext === receipt.ext)
      ? null
      : `Чек: ${receipt.chain ?? receipt.shop}, ${sum(data, receipt.total)}, ${formatDateLoose(receipt.date)}`,
}
