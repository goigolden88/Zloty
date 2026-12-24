import { describe, expect, it } from 'vitest'
import type { Category, Entry } from '../../app/model.ts'
import { isUnsorted, payeeKey, payeeMemory, payeeName } from './payee.ts'

/** Строки выписок выдуманы: настоящих в репозитории нет (CLAUDE.md, «Личные данные»). */
const AT = '2026-09-20T10:00:00.000Z'

describe('ключ получателя (Р-81)', () => {
  it.each([
    // Сумма, валюта, «ё» и регистр
    ['ПЯТЁРОЧКА 349.90 RUB', 'пятерочка'],
    ['Пятерочка 77 RUB', 'пятерочка'],
    ['ПЯТЁРОЧКА 1 349,90₽', 'пятерочка'],
    ['Пятёрочка 349,90 р.', 'пятерочка'],
    ['Перекрёсток 349.90 RUB', 'перекресток'],
    // Дата, время, номера карт и операций
    ['Покупка ООО «Ромашка» 14.09.2026 12:05 карта *1234', 'покупка ооо ромашка карта'],
    ['Покупка ООО "РОМАШКА", 2026-10-02 карта *5678', 'покупка ооо ромашка карта'],
    ['ИП Иванов 14 сентября 2026 № 77-120', 'ип иванов'],
    ['OBLAKO.EXAMPLE 1200 TRY', 'oblako example'],
    // Цифра имени теряется, буквы — нет
    ['Магазин 24', 'магазин'],
    ['Аптека 8 Марта', 'аптека марта'],
    ['TRY COFFEE 250.00 RUB', 'try coffee'],
    ['КИОСК12А', 'киоск а'],
    ['Перевод Ивану И.', 'перевод ивану и'],
  ])('«%s» → «%s»', (text, key) => {
    expect(payeeKey(text)).toBe(key)
  })

  it.each(['', '   ', '349.90 RUB', 'ОК', 'Перевод', 'ОПЛАТА 120.00 RUB', 'Покупка по карте *1234', 'Пополнение', 'Перевод по СБП 14.09.2026', 'Оплата XXXX1234'])(
    '«%s» — слишком общее, ключа нет',
    (text) => {
      expect(payeeKey(text)).toBeNull()
    },
  )

  it('строки выписки нет — ключа нет', () => {
    expect(payeeKey(undefined)).toBeNull()
  })

  it('имя для человека — как в выписке, без сумм и знаков', () => {
    expect(payeeName('ООО «Ромашка», 349.90 RUB')).toBe('ООО Ромашка')
  })

  it('«й» и «ё», записанные двумя знаками, — те же буквы', () => {
    expect(payeeKey('Чайный дом'.normalize('NFD'))).toBe(payeeKey('Чайный дом'))
    expect(payeeKey('Пятёрочка'.normalize('NFD'))).toBe('пятерочка')
  })
})

describe('метки «разобрать потом»', () => {
  it('узнаются по названию без регистра; переименованная — уже не метка', () => {
    expect(['прочее', ' Прочее ', 'НЕРАЗОБРАННЫЕ ПОСТУПЛЕНИЯ'].every(isUnsorted)).toBe(true)
    expect(isUnsorted('Прочие траты')).toBe(false)
  })
})

describe('память о получателе (Р-81)', () => {
  const category = (id: string, name: string, side: Category['side'] = 'expense', over: Partial<Category> = {}): Category => ({
    id,
    updatedAt: AT,
    name,
    side,
    order: 0,
    ...over,
  })
  const BEAUTY = category('beauty', 'Красота')
  const FOOD = category('food', 'Продукты')
  const OTHER = category('other', 'Прочее')
  const GIFTS = category('gifts', 'Подарки', 'income')
  const ALL = [BEAUTY, FOOD, OTHER, GIFTS]

  let n = 0
  const op = (categoryId: string, over: Partial<Entry> = {}): Entry => ({
    id: `e-${++n}`,
    updatedAt: AT,
    kind: 'expense',
    accountId: 'bank',
    money: { amount: 100, currency: 'RUB' },
    date: '2026-09-14',
    categoryId,
    bankText: `ИП Иванов ${n}.00 RUB`,
    ...over,
  })
  const recall = (entries: readonly Entry[], categories: readonly Category[] = ALL, side: Category['side'] = 'expense') =>
    payeeMemory(entries, categories).recall(side, 'ИП ИВАНОВ 500.00 RUB')?.name ?? null

  it('две операции в одной категории — известен', () => {
    expect(recall([op('beauty'), op('beauty')])).toBe('Красота')
  })

  it('одна операция — ещё нет', () => {
    expect(recall([op('beauty')])).toBeNull()
  })

  it('«Прочее» голосом не считается: ни за, ни против', () => {
    expect(recall([op('beauty'), op('other')])).toBeNull()
    expect(recall([op('beauty'), op('beauty'), op('other')])).toBe('Красота')
  })

  it('разные категории — спорный, памяти нет', () => {
    expect(recall([op('beauty'), op('beauty'), op('beauty'), op('food')])).toBeNull()
  })

  it('архивная и удалённая категории не подставляются', () => {
    const entries = [op('beauty'), op('beauty')]
    expect(recall(entries, [{ ...BEAUTY, archived: true }, FOOD, OTHER])).toBeNull()
    expect(recall(entries, [{ ...BEAUTY, deleted: true }, FOOD, OTHER])).toBeNull()
  })

  it('сторона — своя: расход не подсказывает доходу', () => {
    const entries = [op('beauty'), op('beauty')]
    expect(recall(entries, ALL, 'income')).toBeNull()
    expect(recall([op('gifts', { kind: 'income' }), op('gifts', { kind: 'income' })], ALL, 'income')).toBe('Подарки')
  })

  it('удалённые, итоги периодов и внесённые руками в память не идут', () => {
    const { date: _, ...total } = op('beauty', { period: { from: '2026-09-01', to: '2026-09-30' } })
    const { bankText: __, ...manual } = op('beauty')
    expect(recall([op('beauty'), op('beauty', { deleted: true }), total, manual])).toBeNull()
  })

  it('поправили категорию — память уже знает новую', () => {
    const was = [op('beauty'), op('beauty')]
    expect(recall(was.map((each) => ({ ...each, categoryId: 'food' })))).toBe('Продукты')
  })
})
