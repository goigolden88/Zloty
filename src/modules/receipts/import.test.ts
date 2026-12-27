import { describe, expect, it } from 'vitest'
import type { Account, Category, Currency, GoodsCategory, Receipt } from '../../app/model.ts'
import { GOODS_CATEGORIES, OTHER_GOODS, goodsChoices, starterGoodsId } from './goods.ts'
import {
  importReceipts,
  RECEIPT_OLD_DAYS,
  receiptKeys,
  receiptMismatch,
  receiptsImportSpec,
  receiptsOnlySpec,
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
const ILS: Currency = { id: 'c-ils', updatedAt: NOW, code: 'ILS', name: 'Шекель', decimals: 2, order: 2 }
const EUR: Currency = { id: 'c-eur', updatedAt: NOW, code: 'EUR', name: 'Евро', decimals: 2, order: 3 }
const SHEKELS: Account = { id: 'a-ils', updatedAt: NOW, name: 'Карта ₪', currency: 'ILS', kind: 'savings', order: 3 }
const CASH: Account ={ id: 'a-cash', updatedAt: NOW, name: 'Наличные', currency: 'RUB', kind: 'savings', cash: true, order: 0 }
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
    // День чека примера: позже заметку даст его дата, а не разбор.
    const { date } = receiptsImportSpec.example[0] as { date: string }
    const plan = importReceipts(receiptsImportSpec.example, data(), { ...ctx(), now: `${date}T12:00:00.000Z` })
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

  it('чек на чужом языке: что по-русски, что как напечатано, и чего строкой не писать (Р-105)', () => {
    const field = (name: string) => receiptsImportSpec.fields.find((each) => each.trim().startsWith(`"${name}"`))
    expect(field('product')).toContain('всегда по-русски')
    expect(field('chain')).toContain('по-русски')
    expect(field('text')).toContain('как напечатано, на языке чека')
    expect(field('shop')).toContain('как напечатано, на языке чека')
    expect(field('date')).toContain('вне США — первый: 05/12/26 — это 5 декабря')
    // Оба промпта — общий и экрана «Чек» — говорят одно.
    for (const spec of [receiptsImportSpec, receiptsOnlySpec(data())]) {
      expect(spec.fields).toBe(receiptsImportSpec.fields)
      for (const rule of [
        'НДС, уже входящий в цены, строкой не пиши',
        'Залог за бутылку — своей строкой',
        'Округление наличных — строкой, вниз — с "discount": true',
        'Чаевые, если я их заплатил, — строкой «Чаевые» и в "total"',
        'полная сумма покупки, а не первый платёж',
        'без разделителя тысяч, дробная часть через точку: 1234.5',
      ]) {
        expect(spec.about).toContain(rule)
      }
    }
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

describe('непривычная строка чек не хоронит (Р-105)', () => {
  /** Чек из таких строк: сам он, заметки текстом. */
  function load(lines: unknown[], total: number, over: Record<string, unknown> = {}) {
    const plan = importReceipts([receipt({ lines, total, ...over })], data(), ctx())
    expect(plan.issues).toEqual([])
    expect(plan.writes.receipts).toHaveLength(1)
    return { made: plan.writes.receipts?.[0] as Receipt, notes: plan.notes?.map((each) => each.text) ?? [] }
  }

  it('сумма ноль или её нет — строка пропущена, заметка — сколько таких', () => {
    const { made, notes } = load(
      [{ text: 'СОК', sum: 100 }, { text: 'СОК 1+1', sum: 0 }, { text: 'ПОДАРОК', sum: '0,00', qty: 0 }, { text: 'ПАКЕТ' }],
      100,
    )
    expect(made.lines).toEqual([{ text: 'СОК', qty: 1, unit: 'pcs', sum: 10000 }])
    expect(notes).toEqual(['пропущено строк без суммы: 3'])
  })

  it('минус — строка-скидка с суммой без знака; без `discount` — с заметкой, какая', () => {
    const { made, notes } = load(
      [
        { text: 'ВОДА', sum: 100 },
        { text: 'ЗАЛОГ', sum: -10, qty: -2, price: -5 },
        { text: 'КУПОН', sum: '−15,50', discount: true },
        { text: 'АКЦИЯ', sum: '4.50-', discount: true },
      ],
      70,
    )
    expect(made.lines.slice(1)).toEqual([
      { text: 'ЗАЛОГ', qty: 2, unit: 'pcs', price: 500, sum: 1000, discount: true },
      { text: 'КУПОН', qty: 1, unit: 'pcs', sum: 1550, discount: true },
      { text: 'АКЦИЯ', qty: 1, unit: 'pcs', sum: 450, discount: true },
    ])
    expect(receiptMismatch(made)).toBeNull()
    expect(notes).toEqual(['строка 2 «ЗАЛОГ» — с минусом, записана скидкой'])
  })

  it('граммы и миллилитры — в кг и л; ни цены за единицу, ни упаковки: вес уже в количестве', () => {
    const { made, notes } = load(
      [
        { text: 'ОЛИВКИ', qty: 334, unit: 'г', price: 0.3, pack: 0.334, sum: 60 },
        { text: 'СОК', qty: 750, unit: 'мл.', price: 0, sum: 40 },
      ],
      100,
    )
    expect(made.lines).toEqual([
      { text: 'ОЛИВКИ', qty: 0.334, unit: 'kg', sum: 6000 },
      { text: 'СОК', qty: 0.75, unit: 'l', sum: 4000 },
    ])
    expect(notes).toEqual([])
  })

  it('незнакомая единица — одна штука без цены и упаковки, с заметкой; сумма цела', () => {
    const { made, notes } = load(
      [
        { text: 'ЯЙЦА', qty: 2, unit: 'лоток', price: 30, pack: 0.6, sum: 60 },
        { text: 'СПЕЦИИ', unit: 'г', sum: 40 },
      ],
      100,
    )
    expect(made.lines).toEqual([
      { text: 'ЯЙЦА', qty: 1, unit: 'pcs', sum: 6000 },
      { text: 'СПЕЦИИ', qty: 1, unit: 'pcs', sum: 4000 },
    ])
    expect(notes).toEqual([
      'строка 1: единица «лоток» — не шт, кг, л; записана одной штукой, без цены и упаковки',
      'строка 2: единица «г» — без количества; записана одной штукой, без цены и упаковки',
    ])
  })
})

describe('валюта знаком или местным сокращением (Р-105)', () => {
  const books = data({ currencies: [RUB, USD, ILS, EUR], accounts: [CASH, SHEKELS] })
  const codeOf = (currency: string, base = books) =>
    (importReceipts([receipt({ account: SHEKELS.name, currency })], base, ctx()).writes.receipts?.[0] as Receipt | undefined)?.total.currency

  it('₪, NIS и ש"ח — ILS; ₽, $, € — RUB, USD, EUR', () => {
    for (const written of ['₪', 'NIS', 'nis', 'ש"ח', 'ש״ח', "ש''ח", 'ILS']) expect(codeOf(written), written).toBe('ILS')
    expect(['₽', '$', '€'].map((each) => codeOf(each))).toEqual(['RUB', 'USD', 'EUR'])
  })

  it('валюты знака нет в справочнике — отказ; своя «NIS» главнее сокращения', () => {
    const plan = importReceipts([receipt({ currency: '₪' })], data(), ctx())
    expect(plan.issues.map((each) => each.reason)).toEqual(['валюты ILS нет в справочнике'])
    expect(codeOf('NIS', { ...books, currencies: [...books.currencies, { ...ILS, id: 'c-nis', code: 'NIS' }] })).toBe('NIS')
  })
})

describe('дата чека под вопросом (Р-105)', () => {
  const notesOn = (date: string) => {
    const plan = importReceipts([receipt({ date })], data(), ctx())
    expect(plan.writes.receipts).toHaveLength(1)
    return plan.notes?.map((each) => each.text)
  }

  it('из будущего или старше порога — заметка; сегодня и ровно на пороге — нет', () => {
    expect(RECEIPT_OLD_DAYS).toBe(60)
    expect(notesOn('2026-12-20')).toEqual(['дата ещё не наступила — проверьте: день и месяц могли поменяться местами'])
    expect(notesOn('2026-12-19')).toEqual([])
    expect(notesOn('2026-10-20')).toEqual([])
    expect(notesOn('2026-10-19')).toEqual(['чеку больше 60 дней — проверьте: день и месяц могли поменяться местами'])
  })
})

describe('повтор чека, где магазин записан иначе (Р-105)', () => {
  const HEBREW = 'שופרסל דיל'
  const LATIN = 'Shufersal Deal'
  const first = (over: Record<string, unknown> = {}) =>
    importReceipts([receipt({ shop: HEBREW, ...over })], data(), ctx()).writes.receipts?.[0] as Receipt
  const again = (base: Receipt[], over: Record<string, unknown> = {}) => {
    const raw = [receipt({ shop: LATIN, ...over })]
    const plan = importReceipts(raw, data({ receipts: base }), ctx())
    return {
      created: plan.writes.receipts ?? [],
      skipped: plan.skipped,
      notes: plan.notes?.map((each) => each.text),
      keys: [...receiptKeys(raw, data({ receipts: base }))],
    }
  }

  it('счёт, дата, время и итог те же — «Уже есть», и операцию ищет чек из базы — по своему ключу', () => {
    const made = first()
    const { created, skipped, keys } = again([made])
    expect(created).toEqual([])
    expect(skipped).toBe(1)
    expect(keys).toEqual([made.ext])
  })

  it('внутри одного файла — тоже', () => {
    const plan = importReceipts([receipt({ shop: HEBREW }), receipt({ shop: LATIN })], data(), ctx())
    expect(plan.writes.receipts).toHaveLength(1)
    expect(plan.skipped).toBe(1)
  })

  it('удалённый чек сам не возвращается — и по одному ключу надгробия', () => {
    const made = first()
    const bare = { id: made.id, updatedAt: NOW, deleted: true, ext: made.ext } as unknown as Receipt
    for (const tomb of [{ ...made, deleted: true }, bare]) {
      expect(again([tomb])).toMatchObject({ created: [], skipped: 1, keys: [made.ext] })
    }
  })

  it('время есть только у одного — загружается с заметкой, с какой стороны ни смотри', () => {
    const timed = again([first()], { time: undefined })
    expect(timed.created).toHaveLength(1)
    expect(timed.notes).toEqual([`похож на уже загруженный: 18.12.2026 19:05, ${HEBREW}`])
    const untimed = again([first({ time: undefined })])
    expect(untimed.created).toHaveLength(1)
    expect(untimed.notes).toEqual([`похож на уже загруженный: 18.12.2026, ${HEBREW}`])
  })

  it('времени нет у обоих — решает магазин: тот же — повтор, другой — заметка', () => {
    const base = [first({ time: undefined })]
    expect(again(base, { time: undefined, shop: HEBREW })).toMatchObject({ created: [], skipped: 1 })
    const other = again(base, { time: undefined })
    expect(other.created).toHaveLength(1)
    expect(other.notes).toEqual([`похож на уже загруженный: 18.12.2026, ${HEBREW}`])
  })

  it('другое время, итог, счёт или валюта — вторая покупка, без заметки', () => {
    const base = [first()]
    for (const over of [{ time: '19:06' }, { account: 'Синий банк' }, { date: '2026-12-17' }]) {
      expect(again(base, over)).toMatchObject({ skipped: 0, notes: [], created: [{ shop: LATIN }] })
    }
    expect(again(base, { currency: 'USD' })).toMatchObject({ skipped: 0, created: [{ shop: LATIN }] })
    expect(again(base, { total: 401 })).toMatchObject({ skipped: 0, created: [{ shop: LATIN }] })
  })

  it('фискальные данные полны хотя бы у одного — прежний ключ: ни повтора, ни заметки', () => {
    const fiscal = { fn: '1', fd: '2', fp: '3' }
    expect(again([first({ fiscal })])).toMatchObject({ skipped: 0, notes: [], created: [{ shop: LATIN }] })
    expect(again([first()], { fiscal })).toMatchObject({ skipped: 0, notes: [], created: [{ ext: 'fiscal:1:2:3' }] })
  })

  it('ключи прежние: счёт, дата, время, итог и магазин', () => {
    expect(first().ext).toBe(`a-cash:2026-12-18:19:05:40000:${HEBREW}`)
    expect(first({ time: undefined }).ext).toBe(`a-cash:2026-12-18::40000:${HEBREW}`)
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
    expect(reasons([receipt({ lines: [{ text: 'ПОДАРОК', sum: 0 }] })])).toEqual(['нет строк ("lines") — у всех сумма ноль'])
  })

  it('минус в итоге; сумма строки — не число', () => {
    expect(reasons([receipt({ total: '-400' })])[0]).toContain('итог «-400»')
    expect(reasons([receipt({ lines: [{ text: 'МОЛОКО', sum: 'сто' }] })])).toEqual(['строка 1: сумма «сто» — не число'])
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
