import { describe, expect, it } from 'vitest'
import type { Currency, Rate, Receipt, ReceiptLine } from '../../app/model.ts'
import {
  FREQUENT_MONTHS,
  FREQUENT_TOP,
  frequentProducts,
  monthBasket,
  priceChange,
  priceLines,
  spreadDiscount,
  type BasketContext,
  type OwnLines,
} from './basket.ts'

// Всё выдумано: магазины, товары, цены.

const RUB: Currency = { id: 'c-rub', updatedAt: '', code: 'RUB', name: 'Рубль', decimals: 2, order: 0 }
const USD: Currency = { id: 'c-usd', updatedAt: '', code: 'USD', name: 'Доллар', decimals: 2, order: 1 }
const RATE: Rate = { id: 'r1', updatedAt: '', date: '2026-09-01', from: 'USD', to: 'RUB', rate: 90, source: 'manual' }

const ctx = (rates: Rate[] = [RATE]): BasketContext => ({ base: 'RUB', currencies: [RUB, USD], rates })

const item = (over: Partial<ReceiptLine> = {}): ReceiptLine => ({ text: 'ТОВАР', qty: 1, unit: 'pcs', sum: 100_00, ...over })

let n = 0
const receipt = (over: Partial<Receipt> = {}): Receipt => {
  n++
  const lines = over.lines ?? [item()]
  return {
    id: `r${n}`,
    updatedAt: '',
    date: '2026-09-10',
    shop: 'Лавка',
    accountId: 'a1',
    total: { amount: lines.reduce((sum, line) => sum + (line.discount ? -line.sum : line.sum), 0), currency: 'RUB' },
    lines,
    ext: `x${n}`,
    ...over,
  }
}

describe('spreadDiscount — скидка на весь чек по строкам', () => {
  it('без скидки — суммы строк как есть', () => {
    const lines = [item({ sum: 300 }), item({ sum: 700 })]
    expect(spreadDiscount(lines).map((each) => each.net)).toEqual([300, 700])
  })

  it('пропорционально суммам; раскладка равна сумме строк минус скидка', () => {
    const lines = [item({ sum: 300 }), item({ sum: 700 }), item({ sum: 100, discount: true })]
    const spread = spreadDiscount(lines)
    expect(spread.map((each) => each.net)).toEqual([270, 630])
    expect(spread.reduce((sum, each) => sum + each.net, 0)).toBe(900)
  })

  it('остаток копеек — самой крупной строке', () => {
    const lines = [item({ sum: 100 }), item({ sum: 100 }), item({ sum: 101 }), item({ sum: 10, discount: true })]
    const spread = spreadDiscount(lines)
    // По 3 копейки каждой, одна лишняя — строке в 101.
    expect(spread.map((each) => each.net)).toEqual([97, 97, 97])
    expect(spread.reduce((sum, each) => sum + each.net, 0)).toBe(301 - 10)
  })

  it('строка-скидка в раскладку не попадает', () => {
    const spread = spreadDiscount([item({ sum: 50 }), item({ sum: 5, discount: true })])
    expect(spread).toHaveLength(1)
    expect(spread[0]?.net).toBe(45)
  })
})

describe('monthBasket — месяц по товарным категориям', () => {
  it('чеки месяца, суммы по категориям, по убыванию, с долей', () => {
    const list = [
      receipt({
        lines: [
          item({ sum: 300_00, goodsCategoryId: 'milk' }),
          item({ sum: 100_00, goodsCategoryId: 'bread' }),
          item({ sum: 100_00, goodsCategoryId: 'milk' }),
        ],
      }),
      receipt({ lines: [item({ sum: 500_00 })] }),
      receipt({ date: '2026-08-31', lines: [item({ sum: 999_00, goodsCategoryId: 'bread' })] }),
    ]
    const basket = monthBasket(list, '2026-09', ctx())
    expect(basket.receipts).toBe(2)
    expect(basket.total).toBe(1000_00)
    expect(basket.rows).toEqual([
      { goodsCategoryId: null, amount: 500_00, share: 0.5 },
      { goodsCategoryId: 'milk', amount: 400_00, share: 0.4 },
      { goodsCategoryId: 'bread', amount: 100_00, share: 0.1 },
    ])
  })

  it('скидка на весь чек раскладывается по категориям', () => {
    const list = [
      receipt({
        lines: [
          item({ sum: 300, goodsCategoryId: 'milk' }),
          item({ sum: 700, goodsCategoryId: 'meat' }),
          item({ sum: 100, discount: true, goodsCategoryId: 'other' }),
        ],
      }),
    ]
    const basket = monthBasket(list, '2026-09', ctx())
    expect(basket.total).toBe(900)
    expect(basket.rows.map((row) => [row.goodsCategoryId, row.amount])).toEqual([
      ['meat', 630],
      ['milk', 270],
    ])
  })

  it('чек в другой валюте — по курсу на дату чека; нет курса — не в сумме и назван', () => {
    const dollars = receipt({ lines: [item({ sum: 10_00, goodsCategoryId: 'milk' })] })
    dollars.total = { amount: 10_00, currency: 'USD' }
    const rubles = receipt({ lines: [item({ sum: 100_00, goodsCategoryId: 'milk' })] })

    const withRate = monthBasket([dollars, rubles], '2026-09', ctx())
    expect(withRate.total).toBe(900_00 + 100_00)
    expect(withRate.noRate).toBe(0)

    const noRate = monthBasket([dollars, rubles], '2026-09', ctx([]))
    expect(noRate.total).toBe(100_00)
    expect(noRate.receipts).toBe(1)
    expect(noRate.noRate).toBe(1)
  })

  it('надгробия не считаются; чеков нет — пусто, без деления на ноль', () => {
    const basket = monthBasket([receipt({ deleted: true })], '2026-09', ctx())
    expect(basket).toEqual({ rows: [], total: 0, receipts: 0, noRate: 0, shared: 0, notMine: 0 })
  })
})

describe('разделённый чек — только своя доля (Р-70)', () => {
  const soup = item({ product: 'Суп', sum: 300_00, goodsCategoryId: 'ready' })
  const cake = item({ product: 'Торт', sum: 200_00, goodsCategoryId: 'sweet' })
  const cafe = () => receipt({ lines: [soup, cake] })
  const shop = () => receipt({ lines: [item({ product: 'Суп', sum: 100_00, goodsCategoryId: 'ready' })] })

  it('в категории и в сумму идут переданные доли строк, чек считается разделённым', () => {
    const [split, whole] = [cafe(), shop()]
    const own: OwnLines = new Map([[split.id, [{ line: soup, net: 150_00 }]]])
    const basket = monthBasket([split, whole], '2026-09', ctx(), own)
    expect(basket).toEqual({
      rows: [{ goodsCategoryId: 'ready', amount: 250_00, share: 1 }],
      total: 250_00,
      receipts: 2,
      noRate: 0,
      shared: 1,
      notMine: 0,
    })
  })

  it('своего в чеке нет — ни в сумме, ни в счёте чеков, ни среди «без курса»', () => {
    const [split, whole] = [cafe(), shop()]
    const own: OwnLines = new Map([[split.id, []]])
    expect(monthBasket([split, whole], '2026-09', ctx(), own)).toMatchObject({ total: 100_00, receipts: 1, shared: 0, notMine: 1 })
    expect(frequentProducts([split, whole], '2026-09', ctx(), own)).toMatchObject({ receipts: 1, shared: 0 })

    split.total = { amount: 500_00, currency: 'USD' }
    expect(monthBasket([split], '2026-09', ctx([]), own)).toMatchObject({ receipts: 0, noRate: 0, notMine: 1 })
    expect(frequentProducts([split], '2026-09', ctx([]), own).noRate).toBe(0)
  })

  it('частые товары: покупка — где от товара есть своя часть, сумма — своя', () => {
    const [split, whole] = [cafe(), shop()]
    const own: OwnLines = new Map([[split.id, [{ line: soup, net: 150_00 }]]])
    const frequent = frequentProducts([split, whole], '2026-09', ctx(), own)
    expect(frequent.items).toEqual([{ product: 'Суп', times: 2, amount: 250_00 }])
    expect(frequent).toMatchObject({ receipts: 2, shared: 1 })
  })

  it('своя доля чека в другой валюте — по курсу; нет курса — чек назван', () => {
    const split = cafe()
    split.total = { amount: 500_00, currency: 'USD' }
    const own: OwnLines = new Map([[split.id, [{ line: soup, net: 1_00 }]]])
    expect(monthBasket([split], '2026-09', ctx(), own)).toMatchObject({ total: 90_00, shared: 1 })
    expect(monthBasket([split], '2026-09', ctx([]), own)).toMatchObject({ receipts: 0, noRate: 1, shared: 0 })
  })

  it('разделённых чеков нет — те же числа, что без долей', () => {
    const list = [cafe(), shop()]
    const own: OwnLines = new Map([['другой чек', []]])
    expect(monthBasket(list, '2026-09', ctx(), own)).toEqual(monthBasket(list, '2026-09', ctx()))
    expect(frequentProducts(list, '2026-09', ctx(), own)).toEqual(frequentProducts(list, '2026-09', ctx()))
    expect(monthBasket(list, '2026-09', ctx(), own)).toMatchObject({ total: 600_00, receipts: 2, shared: 0, notMine: 0 })
  })
})

describe('frequentProducts — частые товары', () => {
  it(`за последние ${FREQUENT_MONTHS} месяца: сколько раз и на сколько; без названия — не считается`, () => {
    const list = [
      receipt({ date: '2026-09-02', lines: [item({ product: 'Молоко', sum: 90_00 }), item({ sum: 10_00 })] }),
      receipt({ date: '2026-08-02', lines: [item({ product: 'Молоко', sum: 95_00 }), item({ product: 'Хлеб', sum: 40_00 })] }),
      receipt({ date: '2026-07-02', lines: [item({ product: 'Хлеб', sum: 45_00 })] }),
      // Вне окна: четвёртый месяц назад и будущий.
      receipt({ date: '2026-06-30', lines: [item({ product: 'Хлеб', sum: 45_00 })] }),
      receipt({ date: '2026-10-01', lines: [item({ product: 'Хлеб', sum: 45_00 })] }),
    ]
    const frequent = frequentProducts(list, '2026-09', ctx())
    expect(frequent.from).toBe('2026-07')
    expect(frequent.receipts).toBe(3)
    expect(frequent.items).toEqual([
      { product: 'Молоко', times: 2, amount: 185_00 },
      { product: 'Хлеб', times: 2, amount: 85_00 },
    ])
  })

  it('две строки одного товара в чеке — одна покупка, суммы складываются', () => {
    const list = [receipt({ lines: [item({ product: 'Кефир', sum: 50 }), item({ product: 'Кефир', sum: 60 })] })]
    expect(frequentProducts(list, '2026-09', ctx()).items).toEqual([{ product: 'Кефир', times: 1, amount: 110 }])
  })

  it(`равные по числу — по сумме; показываются первые ${FREQUENT_TOP}`, () => {
    const lines = Array.from({ length: FREQUENT_TOP + 2 }, (_, at) => item({ product: `Товар ${at}`, sum: 100 + at }))
    const frequent = frequentProducts([receipt({ lines })], '2026-09', ctx())
    expect(frequent.items).toHaveLength(FREQUENT_TOP)
    expect(frequent.items[0]?.product).toBe(`Товар ${FREQUENT_TOP + 1}`)
  })
})

describe('priceLines — цена товара по сетям', () => {
  const milk = (sum: number, over: Partial<ReceiptLine> = {}) =>
    item({ product: 'Молоко', qty: 2, unit: 'pcs', pack: 0.93, sum, ...over })

  it('по паре «товар + сеть»; цена за кг или л упаковки; по дате', () => {
    const list = [
      receipt({ date: '2026-09-03', chain: 'Ромашка', lines: [milk(186_00)] }),
      receipt({ date: '2026-08-03', chain: 'Ромашка', lines: [milk(167_40)] }),
      receipt({ date: '2026-09-07', chain: 'Васильки', lines: [milk(204_60)] }),
    ]
    const lines = priceLines(list, 'Молоко', ctx())
    expect(lines.map((line) => [line.chain, line.purchases])).toEqual([
      ['Ромашка', 2],
      ['Васильки', 1],
    ])
    const [romashka] = lines
    expect(romashka?.unit).toBe('pack')
    expect(romashka?.points.map((point) => [point.date, Math.round(point.price)])).toEqual([
      ['2026-08-03', 9000],
      ['2026-09-03', 10000],
    ])
    expect(priceChange(romashka?.points ?? [])?.share).toBeCloseTo(1 / 9)
  })

  it('без сети — своя группа, последней', () => {
    const list = [
      receipt({ chain: undefined, lines: [milk(100)] }),
      receipt({ chain: undefined, lines: [milk(100)] }),
      receipt({ chain: 'Ромашка', lines: [milk(100)] }),
      receipt({ chain: 'Ромашка', lines: [milk(100)] }),
    ]
    expect(priceLines(list, 'Молоко', ctx()).map((line) => line.chain)).toEqual(['Ромашка', null])
  })

  it('без упаковки — за штуку или за кг; единица большинства, остальные названы', () => {
    const list = [
      receipt({ date: '2026-09-01', lines: [item({ product: 'Яблоки', qty: 1.5, unit: 'kg', sum: 150_00 })] }),
      receipt({ date: '2026-09-02', lines: [item({ product: 'Яблоки', qty: 2, unit: 'kg', sum: 220_00 })] }),
      receipt({ date: '2026-09-03', lines: [item({ product: 'Яблоки', qty: 3, unit: 'pcs', sum: 90_00 })] }),
    ]
    const [line] = priceLines(list, 'Яблоки', ctx())
    expect(line?.unit).toBe('kg')
    expect(line?.points.map((point) => point.price)).toEqual([100_00, 110_00])
    expect(line?.otherUnit).toBe(1)
    expect(line?.inLine).toBe(2)
  })

  it('покупки в один день — одна точка, средняя по количеству', () => {
    const list = [
      receipt({ lines: [item({ product: 'Хлеб', qty: 1, sum: 40_00 })] }),
      receipt({ lines: [item({ product: 'Хлеб', qty: 3, sum: 150_00 })] }),
    ]
    const [line] = priceLines(list, 'Хлеб', ctx())
    expect(line?.points).toEqual([{ date: '2026-09-10', price: 47_50, purchases: 2 }])
    expect(priceChange(line?.points ?? [])).toBeNull()
  })

  it('другое название — другой товар; скидка и надгробие не считаются', () => {
    const list = [
      receipt({ lines: [item({ product: 'Молоко 3,2%', sum: 100 }), item({ product: 'Молоко', sum: 10, discount: true })] }),
      receipt({ deleted: true, lines: [item({ product: 'Молоко', sum: 100 })] }),
    ]
    expect(priceLines(list, 'Молоко', ctx())).toEqual([])
  })

  it('чек в другой валюте — по курсу; нет курса — покупка названа, не на линии', () => {
    const dollars = receipt({ chain: 'Ромашка', lines: [item({ product: 'Сыр', sum: 2_00 })] })
    dollars.total = { amount: 2_00, currency: 'USD' }
    const [withRate] = priceLines([dollars], 'Сыр', ctx())
    expect(withRate?.points[0]?.price).toBe(180_00)
    const [noRate] = priceLines([dollars], 'Сыр', ctx([]))
    expect(noRate?.points).toEqual([])
    expect(noRate?.noRate).toBe(1)
  })
})
