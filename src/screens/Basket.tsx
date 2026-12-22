import { useState } from 'react'
import type { Currency, GoodsCategory, Receipt } from '../app/model.ts'
import {
  FREQUENT_MONTHS,
  frequentProducts,
  monthBasket,
  priceChange,
  priceLines,
  type BasketContext,
  type OwnLines,
  type PriceLine,
  type PriceUnit,
} from '../modules/receipts/basket.ts'
import { findCurrency, formatMoney } from '../modules/money/money.ts'
import { daysBetween, formatDate, plural } from '../shared/core/dates.ts'
import { Fold } from '../shared/ui/Fold.tsx'
import { LineChart } from './LineChart.tsx'

/**
 * «Корзина» на «Месяце» (Р-66): на что ушли деньги по чекам — товарными
 * категориями, что покупается чаще всего и как менялась цена товара внутри
 * одной сети.
 *
 * Объясняет расход, а не считает его. От разделённого чека берёт своё (Р-70):
 * в расход месяца идёт тоже своя доля (Р-69) — от остальных чеков числа
 * «Месяца» не зависят. Расчёт — `modules/receipts/basket.ts`; этот файл
 * только показывает.
 */
export function Basket({
  receipts,
  own,
  goods,
  month,
  ctx,
}: {
  receipts: readonly Receipt[]
  /** Свои доли строк разделённых чеков (`ownLines`). */
  own: OwnLines
  goods: readonly GoodsCategory[]
  month: string
  ctx: BasketContext
}) {
  const [open, setOpen] = useState<string | null>(null)
  const basket = monthBasket(receipts, month, ctx, own)
  const frequent = frequentProducts(receipts, month, ctx, own)
  const currency = findCurrency(ctx.currencies, ctx.base)
  const show = (amount: number) => formatMoney({ amount: Math.round(amount), currency: ctx.base }, currency)
  const names = new Map(goods.map((each) => [each.id, each.name]))
  const empty = basket.receipts === 0 && basket.noRate === 0

  // Чеки есть, но взяли из них всё другие или платил друг: «чеков нет» было бы неправдой.
  if (empty && basket.notMine > 0) {
    return (
      <Fold id="month:basket" title="Корзина" summary={<span className="muted">моего нет</span>}>
        <p className="muted">
          Чеков за этот месяц: {basket.notMine}. Они разделены, и в расход месяца из них ничего не вошло: вашей доли
          там нет или платил другой.
        </p>
      </Fold>
    )
  }

  // Пустой блок читался бы как «ничего не купил»; правда — чеков не загружали.
  if (empty) {
    return (
      <Fold id="month:basket" title="Корзина" summary={<span className="muted">чеков нет</span>}>
        <p className="muted">Чеков за этот месяц нет — они загружаются на «Загрузить выписку».</p>
      </Fold>
    )
  }

  return (
    <Fold id="month:basket" title="Корзина" summary={<span className="muted">{show(basket.total)}</span>}>
      <p className="basis">
        по {basket.receipts} {plural(basket.receipts, ['чеку', 'чекам', 'чекам'])} на {show(basket.total)}
        {sharedWords(basket.shared, basket.receipts)}
        {basket.noRate > 0 && `; без курса: ${receiptsWord(basket.noRate)} — в сумму не вошли`}. Это
        объяснение расхода, а не второй его счёт: от разделённых чеков числа месяца выше зависят — в расход
        идёт только своя доля, от остальных — нет
      </p>
      <ul className="plain">
        {basket.rows.map((row) => (
          <li key={row.goodsCategoryId ?? 'нет'} className="basket-row">
            <span className="basket-row__name">
              {row.goodsCategoryId === null ? 'Без категории' : (names.get(row.goodsCategoryId) ?? 'категория удалена')}
            </span>
            <span className="basket-row__sum">
              {show(row.amount)} <span className="muted">· {percent(row.share)}</span>
            </span>
            <span className="basket-bar" aria-hidden="true">
              <span style={{ width: `${Math.max(1, Math.round(row.share * 100))}%` }} />
            </span>
          </li>
        ))}
      </ul>

      <h3>Часто покупаю</h3>
      {frequent.items.length === 0 ? (
        <p className="muted">
          За последние {FREQUENT_MONTHS} {plural(FREQUENT_MONTHS, ['месяц', 'месяца', 'месяцев'])} нет ни одного
          товара с названием: товар считается по обычному названию из чека.
        </p>
      ) : (
        <>
          <p className="basis">
            за последние {FREQUENT_MONTHS} {plural(FREQUENT_MONTHS, ['месяц', 'месяца', 'месяцев'])} — по{' '}
            {frequent.receipts} {plural(frequent.receipts, ['чеку', 'чекам', 'чекам'])}
            {sharedWords(frequent.shared, frequent.receipts)}
            {frequent.noRate > 0 && `; без курса: ${receiptsWord(frequent.noRate)}`}. Касание товара — его цена
            во времени
          </p>
          <ul className="plain">
            {frequent.items.map((item) => (
              <li key={item.product}>
                <button
                  type="button"
                  className="basket-item"
                  aria-expanded={open === item.product}
                  onClick={() => setOpen((was) => (was === item.product ? null : item.product))}
                >
                  <span className="basket-item__name">{item.product}</span>
                  <span className="muted">
                    {item.times} {plural(item.times, ['раз', 'раза', 'раз'])} · {show(item.amount)}
                  </span>
                </button>
                {open === item.product && <PriceOverTime receipts={receipts} product={item.product} ctx={ctx} />}
              </li>
            ))}
          </ul>
        </>
      )}
    </Fold>
  )
}

/**
 * «Цена во времени» (Р-66): линия по паре «товар + сеть». Разные сети —
 * выбором, а не одной смешанной линией: цена в разных сетях разная,
 * и смешанная линия показала бы рост, которого не было.
 */
function PriceOverTime({ receipts, product, ctx }: { receipts: readonly Receipt[]; product: string; ctx: BasketContext }) {
  const lines = priceLines(receipts, product, ctx)
  const [chosen, setChosen] = useState<string | null | undefined>(undefined)
  const line = lines.find((each) => each.chain === chosen) ?? lines[0]
  const currency = findCurrency(ctx.currencies, ctx.base)

  if (!line) return null

  return (
    <div className="panel basket-price">
      <h3>Цена во времени</h3>
      <div className="row row--wrap" role="group" aria-label="Сеть магазинов">
        {lines.map((each) => (
          <button
            key={each.chain ?? 'нет'}
            type="button"
            className={each === line ? 'btn btn--primary' : 'btn'}
            aria-pressed={each === line}
            onClick={() => setChosen(each.chain)}
          >
            {chainName(each.chain)} · {each.purchases}
          </button>
        ))}
      </div>
      <PriceChart line={line} currency={currency} ctx={ctx} />
    </div>
  )
}

function PriceChart({ line, currency, ctx }: { line: PriceLine; currency: Currency | null; ctx: BasketContext }) {
  const per = `${symbolOf(currency, ctx.base)} ${UNIT_WORDS[line.unit]}`
  const price = (value: number) => `${formatMoney({ amount: Math.round(value), currency: ctx.base }, currency)} ${UNIT_WORDS[line.unit]}`
  const change = priceChange(line.points)
  const decimals = currency?.decimals ?? 0
  const first = line.points[0]
  const last = line.points[line.points.length - 1]

  return (
    <>
      {change === null || !first || !last ? (
        <p className="muted">
          {line.inLine === 0
            ? 'на линию не легла ни одна покупка'
            : line.inLine === 1
              ? 'одна покупка — сравнивать не с чем'
              : 'все покупки — в один день, сравнивать не с чем'}
          {first && `: ${formatDate(first.date)} — ${price(first.price)}`}
        </p>
      ) : (
        <>
          <p className="basis">{per}</p>
          <LineChart
            items={line.points.map((point) => ({
              x: daysBetween(first.date, point.date),
              value: point.price,
              title: `${formatDate(point.date)} — ${price(point.price)}${point.purchases > 1 ? ` (средняя по ${point.purchases} покупкам)` : ''}`,
            }))}
            label={`Цена «${chainName(line.chain)}» по датам, ${per}`}
            tickText={(value) => plain(value, decimals)}
            peakText={(value) => plain(value, decimals)}
            unit={10 ** decimals}
          />
          <p>
            {price(change.first.price)} → {price(change.last.price)} ·{' '}
            <b>
              {change.share > 0 ? '+' : change.share < 0 ? '−' : ''}
              {percent(Math.abs(change.share))}
            </b>
          </p>
          <p className="basis">
            по {line.inLine} {plural(line.inLine, ['покупке', 'покупкам', 'покупкам'])} с {formatDate(first.date)} по{' '}
            {formatDate(last.date)}
          </p>
        </>
      )}
      {line.otherUnit > 0 && (
        <p className="basis">
          ещё {line.otherUnit} {plural(line.otherUnit, ['покупка', 'покупки', 'покупок'])} в другой единице — на эту
          линию не ложатся
        </p>
      )}
      {line.noRate > 0 && (
        <p className="basis">
          без курса: {line.noRate} {plural(line.noRate, ['покупка', 'покупки', 'покупок'])} — на линию не легли
        </p>
      )}
    </>
  )
}

const UNIT_WORDS: Record<PriceUnit, string> = {
  pcs: 'за штуку',
  kg: 'за кг',
  l: 'за л',
  pack: 'за кг или л',
}

function chainName(chain: string | null): string {
  return chain ?? 'сеть не указана'
}

function receiptsWord(count: number): string {
  return `${count} ${plural(count, ['чек', 'чека', 'чеков'])}`
}

/** Сколько чеков основания разделено: в сумме от них — только своя доля. */
function sharedWords(shared: number, receipts: number): string {
  if (shared === 0) return ''
  if (shared < receipts) return `; в ${shared} из них — только моя доля`
  return receipts === 1 ? ' — только моя доля' : '; во всех — только моя доля'
}

function percent(share: number): string {
  return `${Math.round(share * 100)}%`
}

/** Значение оси — числом без знака валюты: знак и единица названы над графиком. */
function plain(value: number, decimals: number): string {
  return new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 }).format(value / 10 ** decimals)
}

/** Знак валюты: «₽»; у валюты с единицей показа — её имя; без знака — код. */
function symbolOf(currency: Currency | null, code: string): string {
  if (currency?.unit) return currency.unit.name
  try {
    const parts = new Intl.NumberFormat('ru-RU', { style: 'currency', currency: code }).formatToParts(0)
    return parts.find((part) => part.type === 'currency')?.value ?? code
  } catch {
    return code
  }
}
