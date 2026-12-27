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
 * — **Одна непривычная строка чек не хоронит** (Р-105): сумма цела — чек
 *   загружается, а необычное названо заметкой. Строка без суммы пропущена,
 *   с минусом — скидка, с незнакомой единицей — одна штука.
 * — **Повтор без фискальных данных — счёт, дата, время и итог** (Р-105):
 *   название магазина беседа пишет то на языке чека, то латиницей. Ключ `ext`
 *   прежний, сравнение — по его частям, при разборе.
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

import { daysBetween, formatDate, formatDateLoose, nowIso, plural, toDateStr } from '../../shared/core/dates.ts'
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
import { findCurrency, formatMoney, parseAmount, type Parsed } from '../money/money.ts'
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

/** Чек старше стольких дней загружается с заметкой: беседа могла поменять местами день и месяц. */
export const RECEIPT_OLD_DAYS = 60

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
const UNITS: ReadonlyMap<string, ReceiptLine['unit']> = new Map([
  ['шт', 'pcs'],
  ['pcs', 'pcs'],
  ['кг', 'kg'],
  ['kg', 'kg'],
  ['л', 'l'],
  ['l', 'l'],
])

/** Мелкие единицы — тысячными долями тех, что хранятся: 500 г → 0.5 кг. В промпте их нет. */
const SMALL_UNITS: ReadonlyMap<string, ReceiptLine['unit']> = new Map([
  ['г', 'kg'],
  ['гр', 'kg'],
  ['g', 'kg'],
  ['мл', 'l'],
  ['ml', 'l'],
])

const SMALL_IN_BIG = 1000

const UNIT_NAMES = [...UNITS.keys()].filter((key) => /[а-я]/.test(key))

/** Валюта знаком или местным сокращением, как её печатает чек, — и её код. Кавычки — уже прямые. */
const CURRENCY_SIGNS: ReadonlyMap<string, string> = new Map([
  ['₪', 'ILS'],
  ['NIS', 'ILS'],
  ['ש"ח', 'ILS'],
  ['₽', 'RUB'],
  ['$', 'USD'],
  ['€', 'EUR'],
])

/** Код валюты чека. Написанное как есть главнее: своя валюта могла быть заведена и под «NIS». */
function currencyCodeOf(written: string, currencies: readonly Currency[]): string {
  const code = written.toUpperCase()
  if (findCurrency(currencies, code)) return code
  // Кавычку в «ש״ח» печатают и знаком иврита (гершаим), и двумя апострофами.
  return CURRENCY_SIGNS.get(code.replace(/[״“”„]|''|׳׳/g, '"')) ?? code
}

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
  'чек — отдельной строкой с "discount": true и суммой скидки без минуса.\n' +
  'Что ещё писать строкой. НДС, уже входящий в цены, строкой не пиши. Залог за бутылку — своей строкой. ' +
  'Округление наличных — строкой, вниз — с "discount": true. Чаевые, если я их заплатил, — строкой ' +
  '«Чаевые» и в "total". Рассрочка: "total" — полная сумма покупки, а не первый платёж.\n' +
  'Числа — без разделителя тысяч, дробная часть через точку: 1234.5.'

const TOTAL_RULE =
  'Итог чека — "total" — переноси: правило «итоги не переноси» — про итоги месяца, а не про чек.'

export const receiptsImportSpec: ImportSpec = {
  section: 'receipts',
  about:
    `${READING}\n` +
    'Операцию для чека в «entries» не пиши: приложение найдёт её в выписке или создаст само. ' +
    TOTAL_RULE,
  fields: [
    '"shop" — магазин, как напечатано, на языке чека: «ООО Агроторг, магазин 1234». Обязательно',
    '"chain" — сеть, к которой ты приводишь магазин, — по-русски: «ООО Агроторг» → «Пятёрочка». ' +
      'Не узнал — не пиши',
    '"address" — адрес магазина, если напечатан',
    '"date" — дата чека, ГГГГ-ММ-ДД. День в дате чека вне США — первый: 05/12/26 — это 5 декабря. Обязательно',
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
    '  "text" — как напечатано, на языке чека: «МОЛ.ПРОСТОКВ 3,2% 930Г». Обязательно',
    '  "product" — обычное название товара, всегда по-русски, на каком бы языке ни был чек: «Простокваша»',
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
function moneyOf(value: unknown, decimals: number): Parsed | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null
  const parsed = parseAmount(value, decimals)
  return parsed && parsed.amount > 0 ? parsed : null
}

/** Минус перед числом или после него: кассы печатают и «-10.00», и «10.00-». */
const MINUS = /^\s*[-−–]\s*|\s*[-−–]\s*$/

/** Число без минуса — и был ли он. Не число и не строка — как есть. */
function unsigned(value: unknown): { value: unknown; minus: boolean } {
  const text = typeof value === 'number' ? String(value) : value
  if (typeof text !== 'string' || !MINUS.test(text)) return { value, minus: false }
  return { value: text.replace(MINUS, ''), minus: true }
}

/** Сумма строки: не написана — ноль, минус — отдельно. Не число — null. */
function lineSumOf(value: unknown, decimals: number): (Parsed & { minus: boolean }) | null {
  if (absent(value)) return { amount: 0, rounded: false, minus: false }
  const { value: bare, minus } = unsigned(value)
  if (typeof bare !== 'number' && typeof bare !== 'string') return null
  const parsed = parseAmount(bare, decimals)
  return parsed && { ...parsed, minus }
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

/** Чек с ключом без фискальных данных: покупка и время — из ключа. */
type PlainReceipt = { receipt: Receipt; time: string | undefined }

/** Счёт, дата и итог покупки: по ним чек сравнивается с уже загруженными. */
const buyOf = (accountId: string, date: string, total: string) => [accountId, date, total].join(':')

const PLAIN_KEY = /^([^:]+):(\d{4}-\d{2}-\d{2}):(\d{2}:\d{2})?:(\d+):/

/**
 * Уже загруженные чеки без фискальных данных — по покупке. Читается ключ,
 * а не поля чека: он — то, что пришло файлом, и есть у каждого надгробия.
 * У фискального ключа частей нет — такой чек узнаётся только им (Р-105).
 */
function plainReceipts(receipts: readonly Receipt[]): Map<string, PlainReceipt[]> {
  const found = new Map<string, PlainReceipt[]>()
  for (const receipt of receipts) addPlain(found, receipt)
  return found
}

function addPlain(found: Map<string, PlainReceipt[]>, receipt: Receipt): void {
  const [, accountId, date, time, total] = PLAIN_KEY.exec(receipt.ext) ?? []
  if (!accountId || !date || !total) return
  const buy = buyOf(accountId, date, total)
  found.set(buy, [...(found.get(buy) ?? []), { receipt, time }])
}

/** Первый из похожих: живой, нет живых — удалённый. */
function firstOf(list: readonly PlainReceipt[]): Receipt | null {
  return (list.find((each) => !each.receipt.deleted) ?? list[0])?.receipt ?? null
}

/** «26.12.2026 18:42, Магазин» — дата первой: после названия на иврите дата и время менялись бы местами. */
function alikeText(receipt: Receipt): string {
  const when = [formatDateLoose(receipt.date ?? ''), receipt.time].filter(Boolean).join(' ')
  const what = [when, receipt.shop].filter(Boolean).join(', ')
  return `похож на уже загруженный: ${what || 'удалённый чек'}${what && receipt.deleted ? ' — он удалён' : ''}`
}

/**
 * Ключи `ext` всех чеков файла, и уже загруженных тоже: повторно загруженный
 * чек ищет операцию заново (`summary/receipt-links.ts`), а раздел его лишь
 * считает в «Уже есть». Узнанный по времени и итогу, а не по ключу, даёт
 * ключ чека из базы: по нему его и ищут. `data` — вместе с чеками базы.
 */
export function receiptKeys(raw: unknown, data: ReceiptsImportData): Set<string> {
  return readReceipts(raw, data, { newId: () => '', now: nowIso() }).keys
}

export function importReceipts(raw: unknown, data: ReceiptsImportData, ctx: ImportContext): Plan {
  return readReceipts(raw, data, ctx).plan
}

function readReceipts(raw: unknown, data: ReceiptsImportData, ctx: ImportContext): { plan: Plan; keys: Set<string> } {
  const section = receiptsImportSpec.section
  const today = toDateStr(new Date(ctx.now))
  const keys = new Set<string>()
  const { records, issues } = recordsOf(section, raw)
  const notes: Note[] = []
  const choices = goodsChoices(data.goodsCategories)
  const other = choices.find((each) => each.id === OTHER_GOODS_ID) ?? null
  // Повтор ловится и по надгробиям: удалённый чек второй раз не загружается сам.
  const existing = new Set(data.receipts.map((each) => each.ext))
  const plain = plainReceipts(data.receipts)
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
    const written = textOf(record.currency)
    const code = written ? currencyCodeOf(written, live) : account.currency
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
    const lineNotes: string[] = []
    const lines: ReceiptLine[] = []
    let empty = 0
    let broken: string | null = null
    for (const [at, item] of (record.lines as unknown[]).entries()) {
      const where = `строка ${at + 1}`
      if (typeof item !== 'object' || item === null || Array.isArray(item)) {
        broken = `${where} — не объект с полями`
        break
      }
      const line = item as Record<string, unknown>
      const sum = lineSumOf(line.sum, currency.decimals)
      // Подарок, «1+1»: на суммы строка не влияет, и остальное в ней не важно.
      if (sum?.amount === 0) {
        empty += 1
        continue
      }
      const text = textOf(line.text)
      if (!text) {
        broken = `${where}: нет текста ("text")`
        break
      }
      if (!sum) {
        broken = `${where}: сумма «${shown(line.sum)}» — не число`
        break
      }
      // Минус у строки чека — скидка или возврат залога: другого смысла у него нет.
      const discount = sum.minus || line.discount === true
      if (sum.minus && line.discount !== true) lineNotes.push(`${where} «${text}» — с минусом, записана скидкой`)

      const unitName = textOf(line.unit)?.toLocaleLowerCase('ru').replace(/\.$/, '') ?? 'шт'
      const small = SMALL_UNITS.get(unitName)
      const unit = small ?? UNITS.get(unitName)
      // Граммы без количества — не один грамм: сколько их, неизвестно.
      const known = unit !== undefined && !(small && absent(line.qty))
      if (!known) {
        const why = unit ? 'без количества' : `не ${UNIT_NAMES.join(', ')}`
        lineNotes.push(`${where}: единица «${shown(line.unit)}» — ${why}; записана одной штукой, без цены и упаковки`)
      }

      // У скидки минус бывает и у количества, и у цены: смысл тот же.
      const bare = (value: unknown) => (discount ? unsigned(value).value : value)
      const given = !known || absent(line.qty) ? 1 : positiveOf(bare(line.qty))
      if (given === null) {
        broken = `${where}: количество «${shown(line.qty)}» — не положительное число`
        break
      }

      const made: ReceiptLine = {
        text,
        qty: known && small ? given / SMALL_IN_BIG : given,
        unit: known ? unit : 'pcs',
        sum: sum.amount,
      }
      if (sum.rounded) roundedHere = true
      const product = textOf(line.product)
      if (product) made.product = product
      // У граммов цена напечатана неизвестно за что, а вес уже в количестве.
      const measured = known && !small
      if (measured && !absent(line.pack)) {
        const pack = positiveOf(line.pack)
        if (pack === null) {
          broken = `${where}: упаковка «${shown(line.pack)}» — не положительное число`
          break
        }
        made.pack = pack
      }
      if (measured && !absent(line.price)) {
        const price = moneyOf(bare(line.price), currency.decimals)
        if (!price) {
          broken = `${where}: цена «${shown(line.price)}» — не положительное число`
          break
        }
        if (price.rounded) roundedHere = true
        made.price = price.amount
      }
      if (discount) made.discount = true

      const goods = textOf(line.goods)
      if (goods) {
        const listed = choices.find((each) => sameText(each.name, goods))
        const chosen = listed ?? other
        if (!listed) lineNotes.push(`товарная категория «${goods}» не из списка — в «${OTHER_GOODS}»`)
        if (chosen) made.goodsCategoryId = chosen.id
      }
      lines.push(made)
    }
    if (broken) {
      refuse(broken)
      continue
    }
    if (lines.length === 0) {
      refuse('нет строк ("lines") — у всех сумма ноль')
      continue
    }

    const time = timeOf(record.time) ?? undefined
    const fiscal = fiscalOf(record.fiscal)
    const ext = fiscal ?? plainKey(account.id, date, time, total.amount, shop)
    // Та же покупка: счёт, дата, итог с валютой. У надгробия валюты может не быть.
    const same = fiscal
      ? []
      : (plain.get(buyOf(account.id, date, String(total.amount))) ?? []).filter(
          ({ receipt }) => !receipt.total || receipt.total.currency === currency.code,
        )
    const repeat = existing.has(ext)
      ? ext
      : firstOf(same.filter((each) => time !== undefined && each.time === time))?.ext
    keys.add(repeat ?? ext)
    if (repeat !== undefined) {
      skipped += 1
      continue
    }
    // Времени нет хотя бы у одного — повтор это или вторая покупка, решает человек.
    const alike = firstOf(same.filter((each) => time === undefined || each.time === undefined))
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
      note('фискальные данные неполны — повтор чека ловится по счёту, дате, времени и итогу')
    }
    const age = daysBetween(date, today)
    if (age < 0 || age > RECEIPT_OLD_DAYS) {
      const what = age < 0 ? 'дата ещё не наступила' : `чеку больше ${RECEIPT_OLD_DAYS} дней`
      note(`${what} — проверьте: день и месяц могли поменяться местами`)
    }
    if (alike) note(alikeText(alike))
    if (empty > 0) note(`пропущено строк без суммы: ${empty}`)
    for (const text of lineNotes) note(text)
    const mismatch = receiptMismatch(receipt)
    // Сводка показывает заметку с заголовком: «Магазин, 18.12.2026: строки … ≠ итог …».
    if (mismatch) note(mismatchText(mismatch, currency))
    if (roundedHere) rounded += 1

    created.push(receipt)
    addPlain(plain, receipt)
  }

  if (rounded > 0) {
    notes.push({
      section,
      title: 'округление',
      text: `у ${rounded} ${plural(rounded, RECEIPT_FORMS)} было больше знаков после запятой, чем у валюты — суммы округлены`,
    })
  }

  const goods = [...madeGoods.values()]
  const plan: Plan = {
    writes: { receipts: created, goodsCategories: goods },
    added: [
      { count: created.length, forms: RECEIPT_FORMS },
      { count: goods.length, forms: GOODS_FORMS },
    ].filter((each) => each.count > 0),
    skipped,
    issues,
    notes,
  }
  return { plan, keys }
}
