/**
 * Раздел импорта чеков `receipts` (Р-63; Р-09).
 *
 * Та же дверь, что у выписки: беседа читает фото чека по промпту и отдаёт
 * JSON, приложение показывает сводку и пишет по кнопке. Без `id` и
 * `updatedAt`, ссылки по названиям, суммы в обычных единицах, кривое
 * называется с причиной, совпавшее по ключу `ext` пропускается.
 *
 * Что здесь важно и почему:
 *
 * — **Сумма строк сверяется с итогом** — кодом беседы и ещё раз здесь.
 *   Не сошлось — чек загружается, а расхождение называется заметкой
 *   с обеими суммами (Я-07 ядра): ошибка чтения фото видна сразу.
 * — **Операцию чек здесь не заводит и не ищет** — `entryId` не ставится:
 *   привязка — `summary/receipt-links.ts`, шагом `registry.ts` после
 *   сверки выписки. Учёт о чеках не знает.
 * — **Товарная категория — только из списка** (`goodsChoices`, `goods.ts`):
 *   стартовые из константы и заведённые в базе. Стартовая получает запись,
 *   когда её впервые взяла строка, с id из названия — два устройства не
 *   заведут две «Молочное и яйца». Чужое название, архивная или прежнее имя
 *   переименованной — «Прочее» с заметкой.
 * — **Модуль не знает учёта, долгов и капитала** (`CLAUDE.md`): берёт только
 *   `modules/money` и типы модели; сводит его `registry.ts`.
 * — **Примеры выдуманные:** промпт уезжает к тому, с кем идёт беседа.
 */

import { formatDate, plural } from '../../shared/core/dates.ts'
import {
  absent,
  dayOf,
  numberOf,
  recordsOf,
  sameText,
  shown,
  textOf,
  type ImportContext,
  type ImportPlan,
  type ImportSpec,
  type Note,
} from '../../shared/core/importing.ts'
import type {
  Account,
  Category,
  Currency,
  GoodsCategory,
  Money,
  Receipt,
  ReceiptLine,
  StoreRecord,
} from '../../app/model.ts'
import { findCurrency, formatMoney, parseAmount } from '../money/money.ts'
import { goodsChoices, OTHER_GOODS, OTHER_GOODS_ID, starterGoodsRecord } from './goods.ts'
import { receiptLinkRecipe } from './link.ts'

type Plan = ImportPlan<StoreRecord>

/** Что разделу чеков нужно из базы. С надгробиями: по ним видно, какие ключи заняты. */
export type ReceiptsImportData = {
  currencies: readonly Currency[]
  accounts: readonly Account[]
  categories: readonly Category[]
  goodsCategories: readonly GoodsCategory[]
  receipts: readonly Receipt[]
}

export const RECEIPT_FORMS: [string, string, string] = ['чек', 'чека', 'чеков']
export const GOODS_FORMS: [string, string, string] = ['товарная категория', 'товарные категории', 'товарных категорий']

// ─── Сверка суммы ──────────────────────────────────────────────────────────

/** Сумма строк чека: строки-скидки — минусом. В минимальных единицах валюты чека. */
export function receiptLinesSum(lines: readonly ReceiptLine[]): number {
  return lines.reduce((total, line) => total + (line.discount ? -line.sum : line.sum), 0)
}

/**
 * Расхождение суммы строк с итогом чека (Р-63, п. 5) — или null, если сошлось.
 * Суммы — в валюте итога: строки чека в ней и записаны.
 */
export function receiptMismatch(receipt: Pick<Receipt, 'lines' | 'total'>): { lines: Money; total: Money } | null {
  const sum = receiptLinesSum(receipt.lines)
  if (sum === receipt.total.amount) return null
  return { lines: { amount: sum, currency: receipt.total.currency }, total: receipt.total }
}

/** «строки 1 234,50 ₽ ≠ итог 1 240,00 ₽» — расхождение словами. */
export function mismatchText(mismatch: { lines: Money; total: Money }, currency: Currency | null): string {
  return `строки ${formatMoney(mismatch.lines, currency)} ≠ итог ${formatMoney(mismatch.total, currency)}`
}

// ─── Раздел ────────────────────────────────────────────────────────────────

/** Единицы строки чека: как их пишет беседа — и как хранятся. */
const UNITS: Record<string, ReceiptLine['unit']> = {
  шт: 'pcs',
  pcs: 'pcs',
  кг: 'kg',
  kg: 'kg',
  л: 'l',
  l: 'l',
}

const UNIT_NAMES = Object.keys(UNITS).filter((key) => /[а-я]/.test(key))

/** Пример — выдуманный чек: сумма строк, скидка минусом, равна итогу. */
const EXAMPLE = {
  shop: 'ООО «Ромашка-Ритейл», магазин 12',
  chain: 'Ромашка',
  address: 'ул. Садовая, 5',
  date: '2026-09-14',
  time: '18:42',
  account: 'Наличные',
  total: 268.9,
  category: 'Продукты',
  fiscal: { fn: '7380000000000001', fd: '12345', fp: '1234567890' },
  lines: [
    { text: 'КЕФИР 1% 900Г', product: 'Кефир', qty: 1, unit: 'шт', pack: 0.9, price: 89.9, sum: 89.9, goods: 'Молочное и яйца' },
    { text: 'ЯБЛОКИ ГОЛДЕН ВЕС', product: 'Яблоки', qty: 1.2, unit: 'кг', price: 120, sum: 144, goods: 'Овощи и фрукты' },
    { text: 'ХЛЕБ БОРОДИНСКИЙ', product: 'Хлеб', qty: 1, unit: 'шт', price: 45, sum: 45, goods: 'Хлеб и выпечка' },
    { text: 'СКИДКА ПО КАРТЕ', sum: 10, discount: true },
  ],
}

/** Как читать чек — одно у обоих промптов: общего и экрана «Чек». */
const READING =
  'чеки магазинов — что куплено, сколько и почём. Один чек — одна запись со строками внутри. ' +
  'Перенеси все строки чека до одной.\n' +
  'Сверка суммы. Прочитав чек, посчитай КОДОМ — запусти скрипт, а не в уме — сумму "sum" всех ' +
  'строк, вычти строки со скидкой ("discount": true) и сравни с "total". Не сошлось — перечитай чек. ' +
  'И после этого не сходится — запиши, как прочитал, и назови расхождение (обе суммы) в списке после ' +
  'JSON. Не можешь запускать код — так и напиши в этом списке.\n' +
  'Скидка на одну строку вычитается из её "sum" — пиши сумму строки уже со скидкой. Скидка на весь ' +
  'чек — отдельной строкой с "discount": true и суммой скидки без минуса.'

const TOTAL_RULE =
  'Итог чека — "total" — переноси: правило «итоги не переноси» — про итоги месяца, а не про чек.'

export const receiptsImportSpec: ImportSpec = {
  section: 'receipts',
  about:
    `${READING}\n` +
    'Операцию для чека в «entries» не пиши: приложение найдёт её в выписке или создаст само. ' +
    TOTAL_RULE,
  fields: [
    '"shop" — магазин, как на чеке: «ООО Агроторг, магазин 1234». Обязательно',
    '"chain" — сеть, к которой ты приводишь магазин: «ООО Агроторг» → «Пятёрочка». Не узнал — не пиши',
    '"address" — адрес магазина, если напечатан',
    '"date" — дата чека, ГГГГ-ММ-ДД. Обязательно',
    '"time" — время чека, ЧЧ:ММ, если напечатано',
    '"account" — название счёта, которым платили, из списка счетов выше: наличными — счёт наличных, ' +
      'картой — счёт банка карты. Обязательно. Заплатил не я, а кто-то другой, — счёт всё равно укажи: ' +
      'мой карточный, а не наличные. Кто платил, я отмечу в приложении',
    '"total" — итог чека в обычных единицах, без знака. Обязательно',
    '"currency" — код валюты чека, если она не валюта счёта. Совпадает — не пиши',
    '"category" — категория учёта расходов из списка выше, для операции чека: «Продукты»',
    '"fiscal" — фискальные данные, как напечатаны: { "fn": ФН, "fd": ФД, "fp": ФП } — строками ' +
      'из цифр. Нет их на чеке — не пиши',
    '"note" — что стоит запомнить про чек',
    '"lines" — строки чека, не пусто. Обязательно. У строки:',
    '  "text" — как напечатано: «МОЛ.ПРОСТОКВ 3,2% 930Г». Обязательно',
    '  "product" — обычное название товара: «Простокваша»',
    `  "qty" — количество; дробное законно (вес). Нет — считается одна штука`,
    `  "unit" — ${UNIT_NAMES.map((each) => `«${each}»`).join(', ')}. Нет — «${UNIT_NAMES[0]}»`,
    '  "pack" — вес или объём упаковки в кг или л, если напечатан: 930 г → 0.93',
    '  "price" — цена за единицу в обычных единицах, без знака',
    '  "sum" — сумма строки в обычных единицах, со скидкой на неё, без знака. Обязательно',
    '  "discount" — true, если строка — скидка на весь чек',
    '  "goods" — товарная категория строки, только из списка ниже. Не подходит ни одна — ' +
      `«${OTHER_GOODS}»`,
  ],
  example: [EXAMPLE],
}

/**
 * Раздел для промпта — со списком товарных категорий, из которых беседа
 * выбирает. `address` — адрес приложения, где открыт промпт: по нему беседа
 * собирает ссылку на чек (Р-65); нет адреса — абзаца о ссылке нет.
 */
export function receiptsSpecs(data: Pick<ReceiptsImportData, 'goodsCategories'>, address?: string): ImportSpec[] {
  return [specWith(receiptsImportSpec.about, data, address)]
}

function specWith(intro: string, data: Pick<ReceiptsImportData, 'goodsCategories'>, address?: string): ImportSpec {
  const list = [
    'Товарные категории — только из этого списка:',
    ...goodsChoices(data.goodsCategories).map((each) => `  - «${each.name}»`),
  ].join('\n')
  const about = [intro, '', list]
  if (address) about.push('', receiptLinkRecipe(address))
  return { ...receiptsImportSpec, about: about.join('\n') }
}

/** Счета, которыми платят по чеку: живые, не в архиве и не счета истории. */
export function receiptAccounts(accounts: readonly Account[]): Account[] {
  return accounts.filter((each) => !each.deleted && !each.archived && !each.ledgerOnly)
}

/**
 * Дата чека — только напечатанная: промпт хранят в проекте ИИ месяцами,
 * а ядро пишет в него день, когда его скопировали (Р-104).
 */
const DATE_RULE =
  'Дата. Этот промпт хранят и присылают к нему новые чеки спустя недели, поэтому «Сегодня …» из начала ' +
  'к чекам не относится. День, месяц и год — только те, что напечатаны на самом чеке; год двумя цифрами ' +
  'допиши до четырёх. Даты или года не видно — чек в JSON не пиши, а назови его в списке после JSON; ' +
  'сегодняшнюю дату не ставь.'

/**
 * Раздел чеков один, без разделов выписки, — для экрана «Чек» (Р-104). Счета
 * и категории общий промпт даёт заметками учёта; здесь их пишет он сам,
 * и ничего, что стареет за дни, — ни «загружено по», ни получателей.
 */
export function receiptsOnlySpec(
  data: Pick<ReceiptsImportData, 'accounts' | 'categories' | 'goodsCategories'>,
  address?: string,
): ImportSpec {
  const accounts = receiptAccounts(data.accounts)
  const categories = data.categories.filter((each) => !each.deleted && !each.archived && each.side === 'expense')
  const intro = [
    READING,
    `Операцию для чека отдельно не пиши: приложение найдёт её или создаст само. ${TOTAL_RULE}`,
    DATE_RULE,
    '',
    'Мои счета:',
    ...accounts.map((each) => `  - «${each.name}» (${each.currency})${each.cash ? ' — выписок не будет' : ''}`),
  ]
  if (categories.length > 0) intro.push('', `Расходные категории: ${categories.map((each) => each.name).join(', ')}.`)
  return specWith(intro.join('\n'), data, address)
}

const TIME = /^(\d{1,2}):(\d{2})$/

function timeOf(value: unknown): string | null {
  const match = TIME.exec(textOf(value) ?? '')
  if (!match) return null
  const hours = Number(match[1])
  const minutes = Number(match[2])
  if (hours > 23 || minutes > 59) return null
  return `${String(hours).padStart(2, '0')}:${match[2]}`
}

/** Положительное число — или null. Строка с числом тоже годится: «0,93». */
function positiveOf(value: unknown): number | null {
  const number = numberOf(value)
  return number !== null && number > 0 ? number : null
}

/** Сумма без знака в минимальных единицах, больше нуля, — или null. */
function moneyOf(value: unknown, decimals: number): { amount: number; rounded: boolean } | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null
  const parsed = parseAmount(value, decimals)
  return parsed && parsed.amount > 0 ? parsed : null
}

/** ФН, ФД и ФП — только цифры. Нет хотя бы одного — null. */
function fiscalOf(value: unknown): string | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  const parts = [raw.fn, raw.fd, raw.fp].map((each) =>
    typeof each === 'string' || typeof each === 'number' ? String(each).replace(/\D/g, '') : '',
  )
  if (parts.some((each) => !each)) return null
  return `fiscal:${parts.join(':')}`
}

/** Ключ чека без фискальных данных: счёт, дата, время, итог и магазин (как `baseKey` учёта). */
function plainKey(accountId: string, date: string, time: string | undefined, total: number, shop: string): string {
  const text = shop.trim().replace(/\s+/g, ' ').toLocaleLowerCase('ru')
  return [accountId, date, time ?? '', String(total), text].join(':')
}

/**
 * Ключи `ext` всех чеков файла, и уже загруженных тоже: повторно загруженный
 * чек ищет операцию заново (`summary/receipt-links.ts`), а раздел его лишь
 * считает в «Уже есть». Разбор тот же — на базе без чеков.
 */
export function receiptKeys(raw: unknown, data: ReceiptsImportData): Set<string> {
  const plan = importReceipts(raw, { ...data, receipts: [] }, { newId: () => '', now: '' })
  return new Set((plan.writes.receipts ?? []).map((each) => each.ext))
}

export function importReceipts(raw: unknown, data: ReceiptsImportData, ctx: ImportContext): Plan {
  const section = receiptsImportSpec.section
  const { records, issues } = recordsOf(section, raw)
  const notes: Note[] = []
  const choices = goodsChoices(data.goodsCategories)
  const other = choices.find((each) => each.id === OTHER_GOODS_ID) ?? null
  // Повтор ловится и по надгробиям: удалённый чек второй раз не загружается сам.
  const existing = new Set(data.receipts.map((each) => each.ext))
  const madeGoods = new Map<string, GoodsCategory>()
  const created: Receipt[] = []
  let skipped = 0
  let rounded = 0

  for (const { raw: record, index } of records) {
    const shop = textOf(record.shop)
    const date = dayOf(record.date)
    const title = shop ? `${shop}${date ? `, ${formatDate(date)}` : ''}` : `чек ${index + 1}`
    const refuse = (reason: string) => issues.push({ section, title, reason })
    const note = (text: string) => notes.push({ section, title, text })

    if (!shop) {
      refuse('нет магазина ("shop")')
      continue
    }
    if (!date) {
      refuse(absent(record.date) ? 'нет даты ("date")' : `дата «${shown(record.date)}» — не ГГГГ-ММ-ДД`)
      continue
    }

    const accountName = textOf(record.account)
    if (!accountName) {
      refuse('нет счёта ("account")')
      continue
    }
    const account = data.accounts.find((each) => !each.deleted && sameText(each.name, accountName))
    if (!account) {
      refuse(`счёта «${accountName}» нет — заведите его или добавьте в раздел «accounts»`)
      continue
    }
    if (account.ledgerOnly) {
      refuse('это счёт истории прежней таблицы — чеков у него не бывает')
      continue
    }

    const live = data.currencies.filter((each) => !each.deleted)
    const code = textOf(record.currency)?.toUpperCase() ?? account.currency
    const currency = findCurrency(live, code)
    if (!currency) {
      refuse(`валюты ${code} нет в справочнике`)
      continue
    }

    const total = moneyOf(record.total, currency.decimals)
    if (!total) {
      refuse(absent(record.total) ? 'нет итога ("total")' : `итог «${shown(record.total)}» — не положительное число`)
      continue
    }

    if (!Array.isArray(record.lines) || record.lines.length === 0) {
      refuse('нет строк ("lines")')
      continue
    }

    let roundedHere = total.rounded
    const goodsNotes: string[] = []
    const lines: ReceiptLine[] = []
    let broken: string | null = null
    for (const [at, item] of (record.lines as unknown[]).entries()) {
      const where = `строка ${at + 1}`
      if (typeof item !== 'object' || item === null || Array.isArray(item)) {
        broken = `${where} — не объект с полями`
        break
      }
      const line = item as Record<string, unknown>
      const text = textOf(line.text)
      if (!text) {
        broken = `${where}: нет текста ("text")`
        break
      }
      const sum = moneyOf(line.sum, currency.decimals)
      if (!sum) {
        broken = `${where}: сумма «${shown(line.sum)}» — не положительное число`
        break
      }
      const qty = absent(line.qty) ? 1 : positiveOf(line.qty)
      if (qty === null) {
        broken = `${where}: количество «${shown(line.qty)}» — не положительное число`
        break
      }
      const unitName = textOf(line.unit)?.toLocaleLowerCase('ru').replace(/\.$/, '')
      const unit = unitName === undefined ? 'pcs' : UNITS[unitName]
      if (!unit) {
        broken = `${where}: единица «${shown(line.unit)}» — не ${UNIT_NAMES.join(', ')}`
        break
      }

      const made: ReceiptLine = { text, qty, unit, sum: sum.amount }
      if (sum.rounded) roundedHere = true
      const product = textOf(line.product)
      if (product) made.product = product
      if (!absent(line.pack)) {
        const pack = positiveOf(line.pack)
        if (pack === null) {
          broken = `${where}: упаковка «${shown(line.pack)}» — не положительное число`
          break
        }
        made.pack = pack
      }
      if (!absent(line.price)) {
        const price = moneyOf(line.price, currency.decimals)
        if (!price) {
          broken = `${where}: цена «${shown(line.price)}» — не положительное число`
          break
        }
        if (price.rounded) roundedHere = true
        made.price = price.amount
      }
      if (line.discount === true) made.discount = true

      const goods = textOf(line.goods)
      if (goods) {
        const known = choices.find((each) => sameText(each.name, goods))
        const chosen = known ?? other
        if (!known) goodsNotes.push(`товарная категория «${goods}» не из списка — в «${OTHER_GOODS}»`)
        if (chosen) made.goodsCategoryId = chosen.id
      }
      lines.push(made)
    }
    if (broken) {
      refuse(broken)
      continue
    }

    const time = timeOf(record.time) ?? undefined
    const fiscal = fiscalOf(record.fiscal)
    const ext = fiscal ?? plainKey(account.id, date, time, total.amount, shop)
    if (existing.has(ext)) {
      skipped += 1
      continue
    }
    existing.add(ext)

    const receipt: Receipt = {
      id: ctx.newId(),
      updatedAt: ctx.now,
      date,
      shop,
      accountId: account.id,
      total: { amount: total.amount, currency: currency.code },
      lines,
      ext,
    }
    if (time) receipt.time = time
    const chain = textOf(record.chain)
    if (chain) receipt.chain = chain
    const address = textOf(record.address)
    if (address) receipt.address = address
    const noteText = textOf(record.note)
    if (noteText) receipt.note = noteText

    const categoryName = textOf(record.category)
    if (categoryName) {
      const category = data.categories.find(
        (each) => !each.deleted && each.side === 'expense' && sameText(each.name, categoryName),
      )
      if (category) receipt.categoryId = category.id
      // Операция по чеку собирается правилами учёта, а у расхода категория
      // обязательна: чек без неё ждёт выписку или операцию, внесённую руками.
      else note(`категория учёта «${categoryName}» не заведена — чек ложится без неё, операцию без категории приложение не создаст`)
    }

    // Стартовая категория получает запись, когда её впервые взяла строка, —
    // один раз на файл.
    for (const line of lines) {
      const choice = choices.find((each) => each.id === line.goodsCategoryId)
      if (!choice || choice.record || madeGoods.has(choice.id)) continue
      madeGoods.set(choice.id, starterGoodsRecord(choice.name, ctx.now))
    }

    if (currency.code !== account.currency) {
      note(`валюта чека ${currency.code}, а счёта «${account.name}» — ${account.currency}`)
    }
    if (!fiscal && !absent(record.fiscal)) {
      note('фискальные данные неполны — повтор чека ловится по счёту, дате, итогу и магазину')
    }
    for (const text of goodsNotes) note(text)
    const mismatch = receiptMismatch(receipt)
    // Сводка показывает заметку с заголовком: «Магазин, 18.12.2026: строки … ≠ итог …».
    if (mismatch) note(mismatchText(mismatch, currency))
    if (roundedHere) rounded += 1

    created.push(receipt)
  }

  if (rounded > 0) {
    notes.push({
      section,
      title: 'округление',
      text: `у ${rounded} ${plural(rounded, RECEIPT_FORMS)} было больше знаков после запятой, чем у валюты — суммы округлены`,
    })
  }

  const goods = [...madeGoods.values()]
  return {
    writes: { receipts: created, goodsCategories: goods },
    added: [
      { count: created.length, forms: RECEIPT_FORMS },
      { count: goods.length, forms: GOODS_FORMS },
    ].filter((each) => each.count > 0),
    skipped,
    issues,
    notes,
  }
}
