/**
 * Месяц «не учитываю» (Р-107): выписок за него не будет, и звать к нему незачем.
 *
 * Отметка — запись `notes` вида `month`: дата — первое число месяца, текст —
 * причина. Записей месяца она не трогает. С двух устройств отметок бывает
 * две: месяц отмечен, пока жива хоть одна, причина — у самой поздней.
 */

import type { Note } from '../../app/model.ts'
import { addMonths, formatMonth, isDateStr, monthOf, nowIso } from '../../shared/core/dates.ts'
import { ulid } from '../../shared/core/id.ts'

/** Причина, подставленная в форму: другой почти не бывает. */
export const OFF_REASON = 'выписок не будет'

/** Месяц отметки. Null — заметка не о месяце или дата испорчена: такая ничего не отмечает и экран не роняет. */
function markedMonth(note: Note): string | null {
  return note.about === 'month' && isDateStr(note.date) ? monthOf(note.date) : null
}

/** Живые отметки месяца, поздняя первой; время одно — первой заведённая позже. */
function offMarks(notes: readonly Note[], month: string): Note[] {
  return notes
    .filter((each) => !each.deleted && markedMonth(each) === month)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id))
}

/** Отметка месяца — та, чья причина показана. Null — месяц учитывается. */
export function monthOff(notes: readonly Note[], month: string): Note | null {
  return offMarks(notes, month)[0] ?? null
}

/** Все отмеченные месяцы по порядку, каждый — один раз. */
export function offMonths(notes: readonly Note[]): string[] {
  const months = notes.map((each) => (each.deleted ? null : markedMonth(each))).filter((each) => each !== null)
  return [...new Set(months)].sort()
}

/** Отмеченные месяцы для расчётов (Р-109): месяц → причина, пустая — стёрли. */
export type OffMonths = ReadonlyMap<string, string>

export function offReasons(notes: readonly Note[]): OffMonths {
  return new Map(offMonths(notes).map((month) => [month, monthOff(notes, month)?.text.trim() ?? '']))
}

/**
 * «не учитываются: ноябрь 2026 — декабрь 2026» — одни слова у всех чисел,
 * которые эти месяцы не взяли (Р-109). Подряд идущие — одной парой; с `reasons` —
 * и причина, тогда в пару идут месяцы с одной причиной. Месяцев нет — null.
 */
export function skippedWords(
  months: readonly string[],
  { reasons, name = formatMonth }: { reasons?: OffMonths; name?: (month: string) => string } = {},
): string | null {
  if (months.length === 0) return null
  const runs: { from: string; to: string; reason: string }[] = []
  for (const month of [...months].sort()) {
    const reason = reasons?.get(month) ?? ''
    const last = runs.at(-1)
    if (last && last.reason === reason && addMonths(last.to, 1) === month) last.to = month
    else runs.push({ from: month, to: month, reason })
  }
  const named = runs.map(({ from, to, reason }) => {
    const span = from === to ? name(from) : `${name(from)} — ${name(to)}`
    return reason ? `${span} (${reason})` : span
  })
  return `${months.length === 1 ? 'не учитывается' : 'не учитываются'}: ${named.join(', ')}`
}

/**
 * Можно ли отметить:прошлый и идущий — да, идущий с первого числа. Будущий
 * не зовёт, а отметка заглушила бы платежи, которые впереди.
 */
export function canMarkOff(month: string, today: string): boolean {
  return month <= monthOf(today)
}

/**
 * Отметка, которую записать, — или почему нельзя. Месяц уже отмечен — правится
 * имеющаяся: второй быстрый тап второй отметки не заводит (Р-60).
 */
export function offToWrite(
  month: string,
  reason: string,
  notes: readonly Note[],
  today: string,
): { record: Note } | { problem: string } {
  if (!canMarkOff(month, today)) return { problem: 'месяц ещё не начался' }
  const text = reason.trim()
  const was = monthOff(notes, month)
  if (was) return { record: { ...was, updatedAt: nowIso(), text } }
  return { record: { id: ulid(), updatedAt: nowIso(), about: 'month', date: `${month}-01`, text } }
}

/** «Вернуть»: все живые отметки месяца — в надгробия, и своя, и с другого устройства. */
export function offRemoval(notes: readonly Note[], month: string): Note[] {
  return offMarks(notes, month).map((each) => ({ ...each, deleted: true }))
}

/** «не учитывается: выписок не будет»; причину стёрли — без двоеточия. */
export function offWords(mark: Note): string {
  const reason = mark.text.trim()
  return reason ? `не учитывается: ${reason}` : 'не учитывается'
}

/** Подпись «Недавно удалённого». Null — месяц отмечен и сейчас: возвращать незачем. */
export function offDeletedTitle(mark: Note, notes: readonly Note[]): string | null {
  const month = markedMonth(mark)
  if (month !== null && monthOff(notes, month)) return null
  const reason = mark.text.trim()
  return `Месяц не учитывается: ${month === null ? mark.date : formatMonth(month)}${reason ? ` — ${reason}` : ''}`
}
