import { describe, expect, it } from 'vitest'
import type { Account, Currency, GoodsCategory, Receipt } from '../../app/model.ts'
import {
  GOODS_CATEGORIES,
  OTHER_GOODS,
  OTHER_GOODS_ID,
  archivedGoods,
  goodsArchiveToWrite,
  goodsChoices,
  goodsProblem,
  goodsToWrite,
  starterGoodsId,
  type GoodsWrite,
} from './goods.ts'
import { importReceipts, receiptsSpecs } from './import.ts'

/** Примеры выдуманные. */

const NOW = '2026-12-19T10:00:00.000Z'

function written(made: GoodsWrite): GoodsCategory {
  if ('problem' in made) throw new Error(made.problem)
  return made.record
}

function problem(made: GoodsWrite): string {
  return 'problem' in made ? made.problem : ''
}

const names = (list: readonly GoodsCategory[]) => goodsChoices(list).map((each) => each.name)

describe('список товарных категорий', () => {
  it('стартовые — по порядку константы, свои — после, «Прочее» — последней', () => {
    const coffee = written(goodsToWrite([], 'Кофе'))
    const list = names([coffee])
    expect(list.at(-1)).toBe(OTHER_GOODS)
    expect(list.at(-2)).toBe('Кофе')
    expect(list.slice(0, -2)).toEqual(GOODS_CATEGORIES.filter((each) => each !== OTHER_GOODS))
  })

  it('переименованная стартовая остаётся на своём месте — новым именем', () => {
    const renamed = written(goodsToWrite([], 'Сладости', starterGoodsId('Сладкое')))
    const list = names([renamed])
    expect(list).not.toContain('Сладкое')
    expect(list.indexOf('Сладости')).toBe(GOODS_CATEGORIES.indexOf('Сладкое'))
  })

  it('архив — отдельным списком: из выбора ушла, запись осталась', () => {
    const gone = written(goodsArchiveToWrite([], starterGoodsId('Алкоголь'), true))
    expect(names([gone])).not.toContain('Алкоголь')
    expect(archivedGoods([gone]).map((each) => each.name)).toEqual(['Алкоголь'])
  })
})

describe('правила товарных категорий', () => {
  it('пустое название — отказ', () => {
    expect(goodsProblem([], '   ')).toBe('у товарной категории нет названия')
  })

  it('совпадение со стартовой без записи и со своей — отказ «уже есть»', () => {
    expect(goodsProblem([], ' бакалея ')).toBe('товарная категория «бакалея» уже есть')
    const coffee = written(goodsToWrite([], 'Кофе'))
    expect(problem(goodsToWrite([coffee], 'КОФЕ'))).toBe('товарная категория «КОФЕ» уже есть')
  })

  it('совпадение с архивной — вернуть её, а не заводить вторую', () => {
    const gone = written(goodsArchiveToWrite([], starterGoodsId('Алкоголь'), true))
    expect(goodsProblem([gone], 'Алкоголь')).toContain('лежит в архиве')
  })

  it('своя — запись со случайным id и следующим порядком, после стартовых', () => {
    const first = written(goodsToWrite([], '  Детское  '))
    expect(first.name).toBe('Детское')
    expect(first.id).not.toBe(starterGoodsId('Детское'))
    expect(first.order).toBe(GOODS_CATEGORIES.length)
    const second = written(goodsToWrite([first], 'Кофе'))
    expect(second.order).toBe(first.order + 1)
  })

  it('двойной тап «Добавить»: второй видит первую запись в свежем чтении — отказ', () => {
    const first = written(goodsToWrite([], 'Кофе'))
    expect(problem(goodsToWrite([first], 'Кофе'))).toBe('товарная категория «Кофе» уже есть')
  })

  it('переименование стартовой без записи заводит запись с id из названия — второе устройство напишет ту же', () => {
    const one = written(goodsToWrite([], 'Сладости', starterGoodsId('Сладкое')))
    const two = written(goodsToWrite([], 'Сладости', starterGoodsId('Сладкое')))
    expect(one).toMatchObject({ id: starterGoodsId('Сладкое'), name: 'Сладости', order: GOODS_CATEGORIES.indexOf('Сладкое') })
    expect(two.id).toBe(one.id)
  })

  it('переименование берёт запись из базы: архив и порядок не теряются', () => {
    const coffee: GoodsCategory = { id: 'own-1', updatedAt: NOW, name: 'Кофе', order: 20 }
    const made = written(goodsToWrite([coffee], 'Кофе и чай', coffee.id))
    expect(made).toMatchObject({ id: 'own-1', name: 'Кофе и чай', order: 20 })
    expect(goodsProblem([coffee], 'кофе', coffee.id)).toBeNull()
  })

  it('в архив стартовую без записи — запись с id из названия и archived', () => {
    const made = written(goodsArchiveToWrite([], starterGoodsId('Заморозка'), true))
    expect(made).toMatchObject({ id: starterGoodsId('Заморозка'), name: 'Заморозка', archived: true })
  })

  it('«Вернуть» снимает архив; живая с тем же названием — отказ', () => {
    const coffee: GoodsCategory = { id: 'own-1', updatedAt: NOW, name: 'Кофе', order: 20, archived: true }
    const back = written(goodsArchiveToWrite([coffee], coffee.id, false))
    expect(back.archived).toBeUndefined()
    expect(names([back])).toContain('Кофе')
    const twin: GoodsCategory = { id: 'own-2', updatedAt: NOW, name: 'кофе', order: 21 }
    expect(problem(goodsArchiveToWrite([coffee, twin], coffee.id, false))).toContain('уже есть')
  })

  it('«Прочее» не переименовывается и не уходит в архив', () => {
    expect(problem(goodsToWrite([], 'Разное', OTHER_GOODS_ID))).toContain('её не переименовать')
    expect(problem(goodsArchiveToWrite([], OTHER_GOODS_ID, true))).toContain('её не переименовать')
  })
})

describe('промпт и разбор по одному списку', () => {
  const RUB: Currency = { id: 'c-rub', updatedAt: NOW, code: 'RUB', name: 'Рубль', decimals: 2, order: 0 }
  const CASH: Account = { id: 'a-cash', updatedAt: NOW, name: 'Наличные', currency: 'RUB', kind: 'savings', cash: true, order: 0 }
  const renamed: GoodsCategory = { id: starterGoodsId('Сладкое'), updatedAt: NOW, name: 'Сладости', order: 7 }
  const gone: GoodsCategory = { id: starterGoodsId('Алкоголь'), updatedAt: NOW, name: 'Алкоголь', order: 8, archived: true }
  const coffee: GoodsCategory = { id: 'own-1', updatedAt: NOW, name: 'Кофе', order: 15 }
  const goods = [renamed, gone, coffee]

  it('в промпте переименованная — новым именем, своя есть, архивной нет', () => {
    const about = receiptsSpecs({ goodsCategories: goods })[0]?.about ?? ''
    expect(about).toContain('«Сладости»')
    expect(about).toContain('«Кофе»')
    expect(about).not.toContain('«Сладкое»')
    expect(about).not.toContain('«Алкоголь»')
  })

  it('строка чека с архивной — в «Прочее» с заметкой; своя — своя', () => {
    let next = 0
    const ctx = { newId: () => `id-${++next}`, now: NOW }
    const file = [
      {
        shop: 'Магазин у дома',
        date: '2026-12-18',
        account: 'Наличные',
        total: 300,
        lines: [
          { text: 'ВИНО', sum: 200, goods: 'Алкоголь' },
          { text: 'КОФЕ МОЛОТЫЙ', sum: 100, goods: 'Кофе' },
        ],
      },
    ]
    const plan = importReceipts(file, { currencies: [RUB], accounts: [CASH], categories: [], goodsCategories: goods, receipts: [] }, ctx)
    const made = plan.writes.receipts?.[0] as Receipt
    expect(made.lines.map((line) => line.goodsCategoryId)).toEqual([OTHER_GOODS_ID, 'own-1'])
    expect(plan.notes?.map((each) => each.text)).toContain(`товарная категория «Алкоголь» не из списка — в «${OTHER_GOODS}»`)
  })
})
