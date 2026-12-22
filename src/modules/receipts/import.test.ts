import { describe, expect, it } from 'vitest'
import type { Account, Category, Currency, GoodsCategory, Receipt } from '../../app/model.ts'
import { GOODS_CATEGORIES, OTHER_GOODS, goodsChoices, starterGoodsId } from './goods.ts'
import {
  importReceipts,
  receiptMismatch,
  receiptsImportSpec,
  receiptsSpecs,
  type ReceiptsImportData,
} from './import.ts'

/** Примеры выдуманные: ни магазинов, ни сумм из настоящих чеков. */

const NOW = '2026-12-19T10:00:00.000Z'

function ctx() {
  let next = 0
  return { newId: () => `id-${++next}`, now: NOW }
}

const RUB: Currency = { id: 'c-rub', updatedAt: NOW, code: 'RUB', name: 'Рубль', decimals: 2, order: 0 }
const USD: Currency = { id: 'c-usd', updatedAt: NOW, code: 'USD', name: 'Доллар', decimals: 2, order: 1 }
const CASH: Account = { id: 'a-cash', updatedAt: NOW, name: 'Наличные', currency: 'RUB', kind: 'savings', cash: true, order: 0 }
const BANK: Account = { id: 'a-bank', updatedAt: NOW, name: 'Синий банк', currency: 'RUB', kind: 'savings', order: 1 }
const HISTORY: Account = { id: 'a-hist', updatedAt: NOW, name: 'Таблица', currency: 'RUB', kind: 'savings', ledgerOnly: true, order: 2 }
const FOOD: Category = { id: 'cat-food', updatedAt: NOW, name: 'Продукты', side: 'expense', order: 0 }

function data(over: Partial<ReceiptsImportData> = {}): ReceiptsImportData {
  return {
    currencies: [RUB, USD],
    accounts: [CASH, BANK, HISTORY],
    categories: [FOOD],
    goodsCategories: [],
    receipts: [],
    ...over,
  }
}

/** Чек на три строки: 100 + 250,50 + 49,50 = 400. */
function receipt(over: Record<string, unknown> = {}) {
  return {
    shop: 'Магазин у дома',
    date: '2026-12-18',
    time: '19:05',
    account: 'Наличные',
    total: 400,
    lines: [
      { text: 'МОЛОКО 2,5%', qty: 1, unit: 'шт', price: 100, sum: 100, goods: 'Молочное и яйца' },
      { text: 'СЫР ВЕС', qty: 0.334, unit: 'кг', price: 750, sum: 250.5, goods: 'Молочное и яйца' },
      { text: 'БАТОН', sum: 49.5, goods: 'Хлеб и выпечка' },
    ],
    ...over,
  }
}

describe('промпт раздела чеков', () => {
  it('пример промпта проходит свою проверку: загрузится без отказов и заметок', () => {
    const plan = importReceipts(receiptsImportSpec.example, data(), ctx())
    expect(plan.issues).toEqual([])
    expect(plan.notes).toEqual([])
    expect(plan.writes.receipts).toHaveLength(1)
    const made = plan.writes.receipts?.[0] as Receipt
    expect(receiptMismatch(made)).toBeNull()
    expect(made.lines.some((line) => line.discount)).toBe(true)
  })

  it('промпт называет стартовые товарные категории и «Прочее» последней', () => {
    const [spec] = receiptsSpecs(data())
    for (const name of GOODS_CATEGORIES) expect(spec?.about).toContain(`«${name}»`)
    const list = goodsChoices([])
    expect(list.at(-1)?.name).toBe(OTHER_GOODS)
    expect(list).toHaveLength(GOODS_CATEGORIES.length)
  })

  it('промпт: заплатил другой — счёт всё равно мой карточный, а не наличные (Р-71)', () => {
    const field = receiptsImportSpec.fields.find((each) => each.startsWith('"account"'))
    expect(field).toContain('Заплатил не я')
    expect(field).toContain('мой карточный, а не наличные')
  })

  it('с адресом приложения — абзац о ссылке на чек; без адреса его нет (Р-65)', () => {
    const address = 'https://example.org/Zloty/'
    const [withLink] = receiptsSpecs(data(), address)
    expect(withLink?.about).toContain(`'${address}#/receipt/'`)
    expect(withLink?.about).toContain('Если можешь запускать код')
    const [plain] = receiptsSpecs(data())
    expect(plain?.about).not.toContain('Если можешь запускать код')
  })

  it('переименованная и архивная стартовые уходят из списка, своя живая — в нём', () => {
    const renamed: GoodsCategory = { id: starterGoodsId('Бакалея'), updatedAt: NOW, name: 'Крупы', order: 4 }
    const archived: GoodsCategory = { id: starterGoodsId('Алкоголь'), updatedAt: NOW, name: 'Алкоголь', order: 8, archived: true }
    const names = goodsChoices([renamed, archived]).map((each) => each.name)
    expect(names).not.toContain('Бакалея')
    expect(names).not.toContain('Алкоголь')
    expect(names).toContain('Крупы')
  })
})

describe('разбор чека', () => {
  it('сумма сходится — чек ложится без заметок, стартовые категории заводятся', () => {
    const plan = importReceipts([receipt({ category: 'Продукты' })], data(), ctx())
    expect(plan.issues).toEqual([])
    expect(plan.notes).toEqual([])
    const made = plan.writes.receipts?.[0] as Receipt
    expect(made.total).toEqual({ amount: 40000, currency: 'RUB' })
    expect(made.accountId).toBe('a-cash')
    expect(made.categoryId).toBe('cat-food')
    expect(made.entryId).toBeUndefined()
    expect(made.lines[1]).toMatchObject({ qty: 0.334, unit: 'kg', price: 75000, sum: 25050 })
    expect(made.lines[2]).toMatchObject({ qty: 1, unit: 'pcs', sum: 4950 })
    expect(plan.added).toEqual([
      { count: 1, forms: ['чек', 'чека', 'чеков'] },
      { count: 2, forms: ['товарная категория', 'товарные категории', 'товарных категорий'] },
    ])
  })

  it('сумма не сходится — чек загружается, заметка называет обе суммы', () => {
    const plan = importReceipts([receipt({ total: 412.4 })], data(), ctx())
    expect(plan.issues).toEqual([])
    expect(plan.writes.receipts).toHaveLength(1)
    const shown = plan.notes?.map((each) => `${each.title}: ${each.text}`).join('\n') ?? ''
    expect(shown).toMatch(/^Магазин у дома, 18\.12\.2026: строки 400,00\s₽ ≠ итог 412,40\s₽$/)
  })

  it('скидка-строка вычитается из суммы строк', () => {
    const lines = [
      { text: 'МОЛОКО', sum: 100 },
      { text: 'СКИДКА', sum: 15, discount: true },
    ]
    const plan = importReceipts([receipt({ total: 85, lines })], data(), ctx())
    expect(plan.notes).toEqual([])
    const made = plan.writes.receipts?.[0] as Receipt
    expect(made.lines[1]?.discount).toBe(true)
    expect(receiptMismatch(made)).toBeNull()
  })

  it('чужая товарная категория — в «Прочее» с заметкой', () => {
    const lines = [{ text: 'ГВОЗДИ', sum: 400, goods: 'Стройка' }]
    const plan = importReceipts([receipt({ lines })], data(), ctx())
    const made = plan.writes.receipts?.[0] as Receipt
    expect(made.lines[0]?.goodsCategoryId).toBe(starterGoodsId(OTHER_GOODS))
    expect(plan.notes?.map((each) => each.text)).toContain('товарная категория «Стройка» не из списка — в «Прочее»')
  })

  it('стартовая категория заводится один раз на файл и не дублирует уже лежащую', () => {
    const second = receipt({ date: '2026-12-19', total: 100, lines: [{ text: 'МОЛОКО', sum: 100, goods: 'молочное и яйца' }] })
    const once = importReceipts([receipt(), second], data(), ctx())
    expect(once.writes.goodsCategories?.map((each) => each.id)).toEqual([
      starterGoodsId('Молочное и яйца'),
      starterGoodsId('Хлеб и выпечка'),
    ])

    const lying: GoodsCategory = { id: starterGoodsId('Молочное и яйца'), updatedAt: NOW, name: 'Молочное и яйца', order: 2 }
    const again = importReceipts([second], data({ goodsCategories: [lying] }), ctx())
    expect(again.writes.goodsCategories).toEqual([])
    expect((again.writes.receipts?.[0] as Receipt).lines[0]?.goodsCategoryId).toBe(lying.id)
  })

  it('категория учёта не заведена — чек ложится, заметка: операция без категории не создастся', () => {
    const plan = importReceipts([receipt({ category: 'Хозтовары' })], data(), ctx())
    expect(plan.writes.receipts).toHaveLength(1)
    expect((plan.writes.receipts?.[0] as Receipt).categoryId).toBeUndefined()
    expect(plan.notes?.map((each) => each.text)).toContain(
      'категория учёта «Хозтовары» не заведена — чек ложится без неё, операцию без категории приложение не создаст',
    )
  })

  it('валюта чека не валюта счёта — запись с заметкой', () => {
    const plan = importReceipts([receipt({ currency: 'usd' })], data(), ctx())
    expect((plan.writes.receipts?.[0] as Receipt).total.currency).toBe('USD')
    expect(plan.notes?.map((each) => each.text).join('\n')).toContain('валюта чека USD')
  })
})

describe('повтор чека', () => {
  it('по фискальным данным: ФН, ФД, ФП — только цифры', () => {
    const fiscal = { fn: '7380 0000 0000 0001', fd: '123', fp: '456' }
    const first = importReceipts([receipt({ fiscal })], data(), ctx())
    const made = first.writes.receipts?.[0] as Receipt
    expect(made.ext).toBe('fiscal:7380000000000001:123:456')

    // Другое время и магазин, те же фискальные — тот же чек.
    const again = importReceipts([receipt({ fiscal, shop: 'Другой', time: '20:00' })], data({ receipts: [made] }), ctx())
    expect(again.writes.receipts).toEqual([])
    expect(again.skipped).toBe(1)
  })

  it('без фискальных — по счёту, дате, времени, итогу и магазину; в том же файле тоже', () => {
    const plan = importReceipts([receipt(), receipt({ shop: '  магазин   У дома ' })], data(), ctx())
    expect(plan.writes.receipts).toHaveLength(1)
    expect(plan.skipped).toBe(1)

    const made = plan.writes.receipts?.[0] as Receipt
    const tomb = { id: made.id, updatedAt: NOW, deleted: true, ext: made.ext } as unknown as Receipt
    const again = importReceipts([receipt()], data({ receipts: [tomb] }), ctx())
    expect(again.writes.receipts).toEqual([])
    expect(again.skipped).toBe(1)
  })
})

describe('не разобрано', () => {
  function reasons(raw: unknown[]): string[] {
    const plan = importReceipts(raw, data(), ctx())
    expect(plan.writes.receipts).toEqual([])
    return plan.issues.map((each) => each.reason)
  }

  it('нет счёта или счёт не найден', () => {
    expect(reasons([receipt({ account: undefined })])).toEqual(['нет счёта ("account")'])
    expect(reasons([receipt({ account: 'Красный банк' })])[0]).toContain('счёта «Красный банк» нет')
  })

  it('счёт истории чеков не принимает', () => {
    expect(reasons([receipt({ account: 'Таблица' })])[0]).toContain('счёт истории')
  })

  it('нет строк', () => {
    expect(reasons([receipt({ lines: [] })])).toEqual(['нет строк ("lines")'])
    expect(reasons([receipt({ lines: undefined })])).toEqual(['нет строк ("lines")'])
  })

  it('минус в сумме строки или итога', () => {
    expect(reasons([receipt({ lines: [{ text: 'МОЛОКО', sum: -100 }] })])[0]).toContain('строка 1: сумма «-100»')
    expect(reasons([receipt({ total: '-400' })])[0]).toContain('итог «-400»')
  })

  it('валюта не заведена, нет магазина или даты', () => {
    expect(reasons([receipt({ currency: 'EUR' })])).toEqual(['валюты EUR нет в справочнике'])
    expect(reasons([receipt({ shop: '' })])).toEqual(['нет магазина ("shop")'])
    expect(reasons([receipt({ date: '18.12.2026' })])[0]).toContain('не ГГГГ-ММ-ДД')
  })

  it('количество — положительное число, дробное законно', () => {
    expect(reasons([receipt({ lines: [{ text: 'МОЛОКО', sum: 100, qty: 0 }] })])[0]).toContain('количество')
  })
})
