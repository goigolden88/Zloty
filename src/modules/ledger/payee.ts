/**
 * Получатель и память о нём (Р-81): кому заплатили или от кого пришло —
 * по строке выписки, и в какую категорию человек его уже относил.
 *
 * Чистые функции, без React и без базы. Справочника правил нет (Р-12, п. 8):
 * память — это сами загруженные операции, и любая правка категории учит её
 * сразу.
 *
 * — **Ключ** — строка выписки без сумм, дат, номеров, валют и знаков:
 *   «ПЯТЁРОЧКА 349.90 RUB» и «Пятерочка 77 RUB» — один получатель. Цифра
 *   в имени теряется («Магазин 24»), буквы — никогда.
 * — **Известен** — не меньше `PAYEE_MIN` операций той же стороны, и все
 *   в одной категории. Метки «разобрать потом» голосом не считаются;
 *   категории разные — получатель спорный, и память молчит.
 */

import type { Category, Entry } from '../../app/model.ts'
import { sameText } from '../../shared/core/importing.ts'

// ─── Метки «разобрать потом» ───────────────────────────────────────────────

/** Куда промпт велит класть трату, если продавец непонятен. */
export const OTHER_CATEGORY = 'Прочее'

/** Куда промпт велит класть пополнение без названного отправителя. */
export const UNSORTED_INCOME = 'Неразобранные поступления'

/**
 * Метка ли это, а не настоящая категория. Узнаётся по названию: это обычные
 * категории человека, и переименованная перестаёт быть меткой.
 */
export function isUnsorted(name: string): boolean {
  return sameText(name, OTHER_CATEGORY) || sameText(name, UNSORTED_INCOME)
}

// ─── Ключ ──────────────────────────────────────────────────────────────────

/** Сколько букв, кроме слов о самом платеже, делают строку именем: короче — уже не имя. */
const MIN_LETTERS = 3

/** Валюты, которые в описании ничем другим быть не могут. */
const CURRENCY_WORDS = new Set(['rub', 'rur', 'usd', 'eur', 'руб'])

/**
 * Валюты, которые бывают и словом («TRY», «р»): валюта это, только если
 * стоит сразу после числа. Иначе из имени пропали бы буквы.
 */
const CURRENCY_AFTER_NUMBER = new Set([
  ...['р', 'рубль', 'рубля', 'рублей', 'коп', 'долл', 'евро'],
  ...['aed', 'amd', 'azn', 'btc', 'byn', 'chf', 'cny', 'czk', 'gbp', 'gel', 'ils', 'inr', 'jpy', 'kgs', 'kzt'],
  ...['pln', 'rsd', 'thb', 'try', 'uah', 'usdt', 'uzs', 'vnd'],
])

/** Месяц — часть даты, только когда по бокам число и год: «Аптека 8 Марта» — имя. */
const MONTH =
  /^(янв(ар[ья])?|фев(рал[ья])?|мар(та?)?|апр(ел[ья])?|ма[йя]|ию[нл][ья]?|авг(уста?)?|сент?(ябр[ья])?|окт(ябр[ья])?|ноя(бр[ья])?|дек(абр[ья])?)$/

/** Слова, которые говорят о платеже, а не о том, кому он. Одни они — ключа нет. */
const GENERIC = new Set([
  ...['перевод', 'перевода', 'переводы', 'оплата', 'оплаты', 'покупка', 'покупки', 'пополнение', 'пополнения'],
  ...['снятие', 'внесение', 'списание', 'зачисление', 'поступление', 'платеж', 'операция', 'возврат', 'комиссия'],
  ...['карта', 'карты', 'карте', 'карту', 'картой', 'счет', 'счета', 'счету', 'договор', 'договора', 'договору'],
  ...['товар', 'товара', 'товаров', 'услуга', 'услуги', 'услуг', 'наличных', 'наличные', 'наличными', 'средств'],
  ...['сбп', 'номер', 'номеру', 'телефон', 'телефона', 'телефону', 'клиент', 'клиента', 'клиенту', 'банк', 'банка'],
  ...['ип', 'ооо', 'ао', 'пао', 'зао', 'и', 'в', 'с', 'со', 'на', 'по', 'от', 'за', 'из', 'для', 'через'],
  ...['payment', 'purchase', 'transfer', 'card', 'visa', 'mir', 'мир', 'mastercard'],
])

/** Маска карты: «XXXX1234», «ХХХХ 1234» — буквами, но не имя. */
const CARD_MASK = /^[xх]{2,}$/

const flat = (text: string) => text.toLocaleLowerCase('ru').replace(/ё/g, 'е')

/**
 * Имя получателя — как в выписке, но без сумм, дат, номеров, валют и знаков:
 * «ООО «Ромашка», 12.12 349.90 RUB» → «ООО Ромашка». Слишком общее — null.
 */
export function payeeName(bankText: string | undefined): string | null {
  if (!bankText) return null
  const was = names.get(bankText)
  if (was !== undefined) return was
  const name = nameFrom(bankText)
  names.set(bankText, name)
  return name
}

/** Разобранные строки: экраны спрашивают одни и те же тысячи описаний на каждую перерисовку. */
const names = new Map<string, string | null>()

function nameFrom(bankText: string): string | null {
  // Куски двух видов: слово из букв и число со всем, что внутри него бывает, —
  // точкой, запятой, двоеточием, пробелом. Остальные знаки — разделители.
  const parts: readonly string[] = bankText.normalize('NFC').match(/\p{L}+|\d[\d.,:/\s-]*/gu) ?? []
  const isNumber = (part: string | undefined) => part !== undefined && /^\d/.test(part)

  const words = parts.filter((part, at) => {
    if (isNumber(part)) return false
    const word = flat(part)
    if (CURRENCY_WORDS.has(word)) return false
    const before = parts[at - 1]
    if (!isNumber(before)) return true
    if (CURRENCY_AFTER_NUMBER.has(word)) return false
    return !(MONTH.test(word) && /^\d{4}(?!\d)/.test(parts[at + 1] ?? ''))
  })

  const meaningful = words.map(flat).filter((word) => !GENERIC.has(word) && !CARD_MASK.test(word))
  return meaningful.join('').length < MIN_LETTERS ? null : words.join(' ')
}

/** Ключ получателя: имя без регистра, «ё» = «е». Null — ключа нет, и память на нём не работает. */
export function payeeKey(bankText: string | undefined): string | null {
  const name = payeeName(bankText)
  return name === null ? null : flat(name)
}

// ─── Память ────────────────────────────────────────────────────────────────

/** Сколько операций с одной категорией делают получателя известным. */
export const PAYEE_MIN = 2

export type Payee = {
  key: string
  side: Category['side']
  /** Имя для человека — из первой встреченной операции. */
  name: string
  /** Операций с настоящей категорией: метки «разобрать потом» не голосуют. */
  count: number
  /** Сколько из них помечены «особой». */
  special: number
  /** Категория, если она у всех одна и не в архиве. Null — спорный или архивная. */
  category: Category | null
}

export type PayeeMemory = {
  /** Все получатели, у которых есть хоть одна операция с настоящей категорией. */
  payees: Payee[]
  /** Категория известного получателя — или null: не встречался, один раз, спорный, архивная. */
  recall: (side: Category['side'], bankText: string | undefined) => Category | null
}

/**
 * Память одним проходом по операциям. Итоги периодов, переводы и записи без
 * строки выписки в неё не идут: получателя у них нет.
 */
export function payeeMemory(entries: readonly Entry[], categories: readonly Category[]): PayeeMemory {
  const byId = new Map(categories.filter((each) => !each.deleted).map((each) => [each.id, each]))
  const found = new Map<string, Payee & { votes: Set<string> }>()

  for (const entry of entries) {
    if (entry.deleted || entry.period || entry.kind === 'transfer' || !entry.categoryId) continue
    const category = byId.get(entry.categoryId)
    if (!category || category.side !== entry.kind || isUnsorted(category.name)) continue
    const name = payeeName(entry.bankText)
    if (name === null) continue

    const key = flat(name)
    const id = `${entry.kind}:${key}`
    const payee = found.get(id) ?? { key, side: entry.kind, name, count: 0, special: 0, category, votes: new Set() }
    payee.votes.add(category.id)
    payee.count += 1
    if (entry.special === true) payee.special += 1
    found.set(id, payee)
  }

  for (const payee of found.values()) {
    if (payee.votes.size > 1 || payee.category?.archived) payee.category = null
  }

  return {
    payees: [...found.values()].map(({ votes: _, ...payee }) => payee),
    recall(side, bankText) {
      const key = payeeKey(bankText)
      const payee = key === null ? undefined : found.get(`${side}:${key}`)
      return payee && payee.count >= PAYEE_MIN ? payee.category : null
    },
  }
}
