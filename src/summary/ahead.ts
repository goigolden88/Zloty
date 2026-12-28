/**
 * Регулярные вперёд — раздел `ahead` среза итогов (Р-96; Я-63 ядра).
 *
 * «Линия» «Тотального Учёта» показывает, что впереди у всей семьи. От «Злотых»
 * это регулярные: редкая — своей строкой, ежемесячные — одной на всех, иначе
 * связь и интернет каждый месяц вытесняли бы страховку.
 *
 * Срок — всегда месяц: дня у шаблона нет (Р-06), и придумывать его нельзя.
 * Сумм нет ни в каком виде. Ждём ли шаблон и внесён ли он, решает `waitingIn`:
 * второе правило рядом разошлось бы с «Операциями». Порядок, число и длину
 * названий ставит ядро. Из месяца, отмеченного «не учитываю», не идёт ничего:
 * регулярную называет следующий её месяц (Р-108).
 *
 * Название шаблона пишет человек, и это единственное его слово в срезе.
 * Поэтому шаблон о здоровье и шаблон с именем из «Долгов» не идут вовсе —
 * ни строкой, ни счётом. Проверка — по словам, не по смыслу (Р-96, «Цена»).
 */

import { aboutHealth, AHEAD_MONTHS } from '../shared/core/ahead.ts'
import type { Ahead } from '../shared/core/ahead.ts'
import { addMonths, monthOf } from '../shared/core/dates.ts'
import type { DateStr } from '../shared/core/dates.ts'
import type { Category, Entry, Person, Recurring } from '../app/model.ts'
import { monthOff } from '../modules/ledger/month-off.ts'
import { waitingIn } from '../modules/ledger/recurring.ts'
import type { RemindData } from '../modules/ledger/remind.ts'

export type AheadData = RemindData & { readonly people: readonly Person[] }

/** Ключ строки ежемесячных. У редкой — `recurring.<id>`: `id` не меняется при переименовании. */
export const MONTHLY_KEY = 'recurring.monthly'

/** Регулярные вносят на «Операциях» — туда и ведёт строка. */
const LINK = '/entries'

/** Насколько слово названия бывает длиннее начала имени: «Пет» — «Петей». */
const CASE_ENDING = 2

/** Слова без регистра и «ё». Одна буква — предлог или инициал, а не имя. */
function words(text: string): string[] {
  return text
    .normalize('NFC')
    .toLowerCase()
    .replaceAll('ё', 'е')
    .split(/[^\p{L}]+/u)
    .filter((word) => word.length > 1)
}

/**
 * Начала имён, по которым имя узнаётся в любом падеже: без последней гласной.
 * «Й» и «ь» меняются в падеже так же: «Сергей» — «Сергея», «Игорь» — «Игоря».
 * Имя из нескольких слов — каждым словом: «Петя Иванов» — это и «Пети».
 */
function nameStems(people: readonly Person[]): string[] {
  return people
    .filter((person) => !person.deleted && !person.self)
    .flatMap((person) => words(person.name))
    .map((word) => word.replace(/[аеиоуыэюяйьaeiouy]$/u, ''))
}

function namesPerson(title: string, stems: readonly string[]): boolean {
  return words(title).some((word) =>
    stems.some((stem) => word.startsWith(stem) && word.length <= stem.length + CASE_ENDING),
  )
}

/** Шаблоны, чьё название можно отдать соседу: не о здоровье и без имён людей. */
function shareable(data: AheadData): Recurring[] {
  const stems = nameStems(data.people)
  const category = new Map(data.categories.map((each: Category) => [each.id, each.name]))
  return data.recurring.filter(
    ({ name, categoryId }) =>
      !aboutHealth(name) && !aboutHealth(category.get(categoryId) ?? '') && !namesPerson(name, stems),
  )
}

/** Записи, отмеченные шаблоном: остальные на «внесена» не влияют, а их тысячи. */
function marked(entries: readonly Entry[]): Entry[] {
  return entries.filter((entry) => entry.recurringId !== undefined)
}

/** Чего ждать с месяца расчёта: каждая регулярная — ближайшим месяцем, где она не внесена. */
export function recurringAhead(data: AheadData, day: DateStr): Ahead[] {
  const known: AheadData = { ...data, recurring: shareable(data), entries: marked(data.entries) }
  const rare = new Map<string, Ahead>()
  let monthly: Ahead | null = null

  for (let step = 0; step <= AHEAD_MONTHS; step += 1) {
    const when = addMonths(monthOf(day), step)
    if (monthOff(known.notes, when)) continue
    let everyMonth = 0
    for (const { recurring } of waitingIn(known, when)) {
      const key = `recurring.${recurring.id}`
      if (recurring.every.months === 1) everyMonth += 1
      else if (!rare.has(key)) rare.set(key, { key, name: recurring.name, when, link: LINK })
    }
    if (monthly === null && everyMonth > 0) {
      monthly = { key: MONTHLY_KEY, name: `Ежемесячные: ${everyMonth}`, when, link: LINK }
    }
  }

  return monthly === null ? [...rare.values()] : [monthly, ...rare.values()]
}
