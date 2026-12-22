/**
 * «Корзина» (Р-66): на что ушли деньги по чекам, что покупается чаще всего
 * и как менялась цена товара — внутри одной сети.
 *
 * Чистые функции: знают только чеки и `modules/money`. К операциям и учёту
 * расчёт не ходит — «Корзина» объясняет расход, а не считает его.
 *
 * У разделённого чека в расходе — своя доля (Р-69), и «Корзина» берёт её же
 * (Р-70). Кто что взял, модуль не знает — это долги: свои доли строк считает
 * `summary/receipt-split.ts` и передаёт готовыми, `OwnLines`.
 *
 * Чеки — живые: надгробия не считаются нигде.
 */

import { addMonths } from '../../shared/core/dates.ts'
import type { Currency, CurrencyCode, Rate, Receipt, ReceiptLine } from '../../app/model.ts'
import { findCurrency } from '../money/money.ts'
import { convert } from '../money/rates.ts'

/** За сколько последних месяцев (вместе с выбранным) считаются частые товары. */
export const FREQUENT_MONTHS = 3
/** Сколько частых товаров показывается. */
export const FREQUENT_TOP = 10

/** Чем пересчитать сумму чека в основную валюту: курс — на дату чека (Р-04). */
export type BasketContext = {
  base: CurrencyCode
  currencies: readonly Currency[]
  rates: readonly Rate[]
}

// ─── Скидка на весь чек ────────────────────────────────────────────────────

/** Строка чека с суммой после скидки на весь чек. */
export type NetLine = { line: ReceiptLine; net: number }

/**
 * Скидка на весь чек — по строкам этого чека, пропорционально их суммам.
 *
 * Доля строки округляется вниз, остаток копеек достаётся самой крупной
 * строке (первой из равных): сумма раскладки ровно равна сумме строк минус
 * скидка, копейка не теряется и не появляется. Строк, на которые раскладывать,
 * нет — скидке некуда лечь, и раскладка пуста.
 */
export function spreadDiscount(lines: readonly ReceiptLine[]): NetLine[] {
  const goods = lines.filter((line) => !line.discount)
  const discount = lines.reduce((total, line) => total + (line.discount ? line.sum : 0), 0)
  const whole = goods.reduce((total, line) => total + line.sum, 0)
  if (discount === 0 || whole <= 0) return goods.map((line) => ({ line, net: line.sum }))

  const parts = goods.map((line) => Math.floor((discount * line.sum) / whole))
  let largest = 0
  goods.forEach((line, index) => {
    if (line.sum > (goods[largest]?.sum ?? 0)) largest = index
  })
  parts[largest] = (parts[largest] ?? 0) + discount - parts.reduce((total, part) => total + part, 0)
  return goods.map((line, index) => ({ line, net: line.sum - (parts[index] ?? 0) }))
}

/**
 * Свои доли строк разделённых чеков — по `id` чека (Р-70). Записи нет — чек
 * не разделён и считается целиком; пустой список — в расход из чека ничего
 * не идёт: своего в нём нет или платил другой (Р-71).
 */
export type OwnLines = ReadonlyMap<string, readonly NetLine[]>

const NOT_SPLIT: OwnLines = new Map()

// ─── Пересчёт ──────────────────────────────────────────────────────────────

/**
 * Сумма валюты чека — в основной валюте по курсу на дату чека.
 * Нет курса или валюты нет в справочнике — `null`: чек называется, а не тонет.
 */
function toBase(amount: number, receipt: Receipt, ctx: BasketContext): number | null {
  const from = receipt.total.currency
  if (from === ctx.base) return amount
  const source = findCurrency(ctx.currencies, from)
  const target = findCurrency(ctx.currencies, ctx.base)
  if (!source || !target) return null
  const result = convert({ amount, currency: from }, ctx.base, target.decimals, source.decimals, ctx.rates, receipt.date)
  return 'money' in result ? result.money.amount : null
}

/** Пересчитать сразу все суммы чека; хоть одной не вышло — весь чек без курса. */
function allToBase(amounts: readonly number[], receipt: Receipt, ctx: BasketContext): number[] | null {
  const out: number[] = []
  for (const amount of amounts) {
    const converted = toBase(amount, receipt, ctx)
    if (converted === null) return null
    out.push(converted)
  }
  return out
}

const live = (receipts: readonly Receipt[]) => receipts.filter((each) => !each.deleted)

// ─── Месяц по товарным категориям ──────────────────────────────────────────

export type BasketRow = {
  /** Товарная категория; `null` — строки без категории. */
  goodsCategoryId: string | null
  amount: number
  /** Доля от суммы по чекам месяца: 0…1. */
  share: number
}

export type MonthBasket = {
  rows: BasketRow[]
  /** Сумма по чекам, вошедшим в расчёт, в основной валюте. */
  total: number
  /** Сколько чеков вошло. */
  receipts: number
  /** Сколько чеков месяца не вошло: нет курса на дату чека. */
  noRate: number
  /** Сколько из вошедших разделено: от них — только своя доля. */
  shared: number
  /** Разделённые чеки месяца, где своего нет или платил другой: ни в сумме, ни в счёте. */
  notMine: number
}

/**
 * Траты месяца по товарным категориям: чеки с датой в месяце, строки
 * по категории, скидка на весь чек — по строкам; от разделённого чека — своя
 * часть. Порядок — по убыванию суммы, равные — по id категории, чтобы порядок
 * был одним на всех устройствах.
 */
export function monthBasket(
  receipts: readonly Receipt[],
  month: string,
  ctx: BasketContext,
  own: OwnLines = NOT_SPLIT,
): MonthBasket {
  const sums = new Map<string | null, number>()
  let count = 0
  let noRate = 0
  let shared = 0
  let notMine = 0

  for (const receipt of live(receipts)) {
    if (!receipt.date.startsWith(`${month}-`)) continue
    const mine = own.get(receipt.id)
    if (mine?.length === 0) {
      notMine++
      continue
    }
    const byCategory = new Map<string | null, number>()
    for (const { line, net } of mine ?? spreadDiscount(receipt.lines)) {
      const key = line.goodsCategoryId ?? null
      byCategory.set(key, (byCategory.get(key) ?? 0) + net)
    }
    const keys = [...byCategory.keys()]
    const converted = allToBase(
      keys.map((key) => byCategory.get(key) ?? 0),
      receipt,
      ctx,
    )
    if (converted === null) {
      noRate++
      continue
    }
    count++
    if (mine) shared++
    keys.forEach((key, index) => sums.set(key, (sums.get(key) ?? 0) + (converted[index] ?? 0)))
  }

  const total = [...sums.values()].reduce((sum, amount) => sum + amount, 0)
  const rows = [...sums.entries()]
    .map(([goodsCategoryId, amount]) => ({ goodsCategoryId, amount, share: total > 0 ? amount / total : 0 }))
    .sort((a, b) => b.amount - a.amount || String(a.goodsCategoryId).localeCompare(String(b.goodsCategoryId)))

  return { rows, total, receipts: count, noRate, shared, notMine }
}

// ─── Частые товары ─────────────────────────────────────────────────────────

export type FrequentItem = {
  product: string
  /** Сколько раз куплен: чеков, где он есть. */
  times: number
  /** На сколько — в основной валюте, со скидкой на весь чек. */
  amount: number
}

export type Frequent = {
  items: FrequentItem[]
  /** С какого месяца считается окно, ГГГГ-ММ. */
  from: string
  /** Чеков в окне, вошедших в расчёт. */
  receipts: number
  /** Чеков в окне без курса — не вошли. */
  noRate: number
  /** Сколько из вошедших разделено: от них — только своя доля. */
  shared: number
}

/** Обычное название товара; пустое — товара нет. */
const productOf = (line: ReceiptLine) => line.product?.trim() ?? ''

/**
 * Что покупается чаще всего за последние `FREQUENT_MONTHS` месяцев, считая
 * выбранный. Товар — по обычному названию (`product`): без него строка
 * не считается. Покупка — чек, где товар есть: две строки одного товара
 * в чеке — одна покупка. У разделённого чека покупка — товар, от которого
 * есть своя часть, и сумма — своя. Порядок — по числу покупок, равные —
 * по сумме, дальше — по названию.
 */
export function frequentProducts(
  receipts: readonly Receipt[],
  month: string,
  ctx: BasketContext,
  own: OwnLines = NOT_SPLIT,
): Frequent {
  const from = addMonths(month, -(FREQUENT_MONTHS - 1))
  const found = new Map<string, FrequentItem>()
  let count = 0
  let noRate = 0
  let shared = 0

  for (const receipt of live(receipts)) {
    const at = receipt.date.slice(0, 7)
    if (at < from || at > month) continue
    const mine = own.get(receipt.id)
    if (mine?.length === 0) continue
    const byProduct = new Map<string, number>()
    for (const { line, net } of mine ?? spreadDiscount(receipt.lines)) {
      const product = productOf(line)
      if (product) byProduct.set(product, (byProduct.get(product) ?? 0) + net)
    }
    const names = [...byProduct.keys()]
    const converted = allToBase(
      names.map((name) => byProduct.get(name) ?? 0),
      receipt,
      ctx,
    )
    if (converted === null) {
      noRate++
      continue
    }
    count++
    if (mine) shared++
    names.forEach((product, index) => {
      const item = found.get(product) ?? { product, times: 0, amount: 0 }
      item.times++
      item.amount += converted[index] ?? 0
      found.set(product, item)
    })
  }

  const items = [...found.values()]
    .sort((a, b) => b.times - a.times || b.amount - a.amount || a.product.localeCompare(b.product))
    .slice(0, FREQUENT_TOP)

  return { items, from, receipts: count, noRate, shared }
}

// ─── Цена во времени ───────────────────────────────────────────────────────

/**
 * За что цена: штука, кг, л — или кг-либо-л упаковки. Вес или объём упаковки
 * (`pack`) записан числом без единицы, и какая это — кг или л — строка
 * не говорит; код её не угадывает.
 */
export type PriceUnit = 'pcs' | 'kg' | 'l' | 'pack'

/** Порядок единиц при равном числе покупок — чтобы выбор был одним на всех устройствах. */
const UNIT_ORDER: readonly PriceUnit[] = ['kg', 'l', 'pack', 'pcs']

export type PricePoint = {
  /** ГГГГ-ММ-ДД */
  date: string
  /** Цена за единицу в минимальных единицах основной валюты; дробная законно — это не сумма. */
  price: number
  /** Покупок в этот день. */
  purchases: number
}

export type PriceLine = {
  /** Сеть; `null` — сеть у чека не указана. */
  chain: string | null
  /** Покупок товара в этой сети — всех, в любой единице. */
  purchases: number
  /** Единица линии — единица большинства покупок. */
  unit: PriceUnit
  /** Точки линии по дате. */
  points: PricePoint[]
  /** Покупок в линии. */
  inLine: number
  /** Покупок в другой единице — на линию не легли. */
  otherUnit: number
  /** Покупок без курса — на линию не легли. */
  noRate: number
}

/** Количество в единице цены и сама единица: упаковка даёт кг или л. */
function measure(line: ReceiptLine): { unit: PriceUnit; amount: number } {
  if (line.pack && line.pack > 0) {
    // Упаковка у весового — вес уже в количестве; иначе — штуки на упаковку.
    if (line.unit === 'kg' || line.unit === 'l') return { unit: line.unit, amount: line.qty * line.pack }
    return { unit: 'pack', amount: line.qty * line.pack }
  }
  return { unit: line.unit, amount: line.qty }
}

/**
 * Цена товара во времени — линиями по сетям (Р-66): разные сети на одну
 * линию не ложатся, у каждой своя цена. Сеть не указана — своя группа.
 *
 * Цена точки — за единицу: сумма строки делить на количество (с упаковкой —
 * на вес или объём). Покупки в разных единицах на одну линию не ложатся:
 * берётся единица большинства, остальные называются числом. Несколько покупок
 * в один день — одна точка, средняя по количеству. За всё время, по дате.
 * Скидка на весь чек цену не меняет: цена — та, что напечатана у строки.
 * Деление чека — тоже: цена за единицу от того, кто сколько взял, не зависит.
 *
 * Порядок — по числу покупок, равные — по названию сети; без сети — последней.
 */
export function priceLines(receipts: readonly Receipt[], product: string, ctx: BasketContext): PriceLine[] {
  type Buy = { date: string; unit: PriceUnit; amount: number; sum: number | null }
  const groups = new Map<string | null, Buy[]>()
  const name = product.trim()

  for (const receipt of live(receipts)) {
    const chain = receipt.chain?.trim() || null
    for (const line of receipt.lines) {
      if (line.discount || productOf(line) !== name) continue
      const { unit, amount } = measure(line)
      if (!(amount > 0)) continue
      const list = groups.get(chain) ?? []
      list.push({ date: receipt.date, unit, amount, sum: toBase(line.sum, receipt, ctx) })
      groups.set(chain, list)
    }
  }

  const lines: PriceLine[] = []
  for (const [chain, buys] of groups) {
    const byUnit = new Map<PriceUnit, number>()
    for (const buy of buys) byUnit.set(buy.unit, (byUnit.get(buy.unit) ?? 0) + 1)
    const unit = [...UNIT_ORDER].sort((a, b) => (byUnit.get(b) ?? 0) - (byUnit.get(a) ?? 0))[0] ?? 'pcs'

    const days = new Map<string, { sum: number; amount: number; purchases: number }>()
    let noRate = 0
    let inLine = 0
    for (const buy of buys) {
      if (buy.unit !== unit) continue
      if (buy.sum === null) {
        noRate++
        continue
      }
      inLine++
      const day = days.get(buy.date) ?? { sum: 0, amount: 0, purchases: 0 }
      day.sum += buy.sum
      day.amount += buy.amount
      day.purchases++
      days.set(buy.date, day)
    }

    const points = [...days.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, day]) => ({ date, price: day.sum / day.amount, purchases: day.purchases }))

    lines.push({
      chain,
      purchases: buys.length,
      unit,
      points,
      inLine,
      otherUnit: buys.length - (byUnit.get(unit) ?? 0),
      noRate,
    })
  }

  return lines.sort(
    (a, b) =>
      b.purchases - a.purchases ||
      Number(a.chain === null) - Number(b.chain === null) ||
      (a.chain ?? '').localeCompare(b.chain ?? ''),
  )
}

/** Первая и последняя цена линии и разница в долях; меньше двух точек — сравнивать не с чем. */
export function priceChange(points: readonly PricePoint[]): { first: PricePoint; last: PricePoint; share: number } | null {
  const first = points[0]
  const last = points[points.length - 1]
  if (!first || !last || points.length < 2 || !(first.price > 0)) return null
  return { first, last, share: (last.price - first.price) / first.price }
}
