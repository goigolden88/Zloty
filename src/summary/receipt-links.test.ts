import { describe, expect, it } from 'vitest'
import type { Account, Category, Currency, Entry, Receipt } from '../app/model.ts'
import {
  createToWrite as createWith,
  entryChoices,
  entryFromReceipt,
  fitsReceipt,
  linkReceipts,
  linkToWrite as linkWith,
  madeByReceipt,
  quantityText,
  RECEIPT_DAYS,
  receiptHeadline,
  receiptOf,
  releaseNote,
  releaseReceipts,
  unlinkedReceipts,
  unlinkToWrite,
  waitingToWrite,
  withoutGoneEntries,
  type LinkInput,
} from './receipt-links.ts'

/** Всё выдумано: магазины, суммы, счета (CLAUDE.md, «Личные данные»). */
const NOW = '2026-12-19T10:00:00.000Z'

const RUB: Currency = { id: 'c-rub', updatedAt: NOW, code: 'RUB', name: 'Рубль', decimals: 2, order: 0 }
const CASH: Account = { id: 'cash', updatedAt: NOW, name: 'Наличные', currency: 'RUB', kind: 'savings', cash: true, order: 0 }
const BANK: Account = { id: 'bank', updatedAt: NOW, name: 'Синий банк', currency: 'RUB', kind: 'savings', order: 1 }
const FOOD: Category = { id: 'food', updatedAt: NOW, name: 'Продукты', side: 'expense', order: 0 }

/** Чеков, за которые платил другой, нет — если проверка не о них (Р-71). */
const NOBODY: ReadonlySet<string> = new Set()
const createToWrite = (fresh: Receipt | undefined, data: Parameters<typeof createWith>[1], id: string, now: string) =>
  createWith(fresh, data, id, NOBODY, now)
const linkToWrite = (fresh: Receipt, entryId: string, entries: Entry[], receipts: Receipt[], now: string) =>
  linkWith(fresh, entryId, entries, receipts, NOBODY, now)

function receipt(over: Partial<Receipt> = {}): Receipt {
  return {
    id: 'r1',
    updatedAt: NOW,
    date: '2026-12-18',
    time: '19:05',
    shop: 'Магазин у дома',
    accountId: 'bank',
    total: { amount: 40000, currency: 'RUB' },
    categoryId: 'food',
    lines: [{ text: 'МОЛОКО', qty: 1, unit: 'pcs', sum: 40000 }],
    ext: 'x1',
    ...over,
  }
}

function entry(over: Partial<Entry> = {}): Entry {
  return {
    id: 'e1',
    updatedAt: NOW,
    kind: 'expense',
    accountId: 'bank',
    money: { amount: 40000, currency: 'RUB' },
    date: '2026-12-19',
    categoryId: 'food',
    ...over,
  }
}

function input(over: Partial<LinkInput> = {}): LinkInput {
  let next = 0
  return {
    fresh: [],
    receipts: [],
    others: NOBODY,
    repeated: new Set(),
    entries: [],
    incoming: [],
    accounts: [CASH, BANK],
    currencies: [RUB],
    categories: [FOOD],
    newId: () => `new-${++next}`,
    now: NOW,
    ...over,
  }
}

describe('кандидат для чека', () => {
  it('тот же счёт, расход, та же валюта и сумма точно, дата в пределах дней', () => {
    expect(fitsReceipt(receipt(), entry())).toBe(true)
    expect(fitsReceipt(receipt(), entry({ accountId: 'cash' }))).toBe(false)
    expect(fitsReceipt(receipt(), entry({ kind: 'income' }))).toBe(false)
    expect(fitsReceipt(receipt(), entry({ money: { amount: 40001, currency: 'RUB' } }))).toBe(false)
    expect(fitsReceipt(receipt(), entry({ money: { amount: 40000, currency: 'USD' } }))).toBe(false)
    expect(fitsReceipt(receipt(), entry({ deleted: true }))).toBe(false)
  })

  it('граница дней включительно, дальше — нет', () => {
    expect(RECEIPT_DAYS).toBe(2)
    expect(fitsReceipt(receipt(), entry({ date: '2026-12-20' }))).toBe(true)
    expect(fitsReceipt(receipt(), entry({ date: '2026-12-16' }))).toBe(true)
    expect(fitsReceipt(receipt(), entry({ date: '2026-12-21' }))).toBe(false)
    expect(fitsReceipt(receipt(), entry({ date: '2026-12-15' }))).toBe(false)
  })

  it('итог периода — не кандидат: у него нет даты', () => {
    const total = entry({ date: undefined, period: { from: '2026-12-01', to: '2026-12-31' } })
    expect(fitsReceipt(receipt(), total)).toBe(false)
  })
})

describe('привязка при загрузке чека', () => {
  it('ровно один кандидат в базе — чек привязывается, операций не создаётся', () => {
    const result = linkReceipts(input({ fresh: [receipt()], entries: [entry()] }))
    expect(result.receipts.map((each) => each.entryId)).toEqual(['e1'])
    expect(result.entries).toEqual([])
    expect(result.linked).toBe(0)
  })

  it('кандидат, пришедший этим же файлом, тоже годится', () => {
    const result = linkReceipts(input({ fresh: [receipt()], incoming: [entry()] }))
    expect(result.receipts[0]?.entryId).toBe('e1')
  })

  it('несколько кандидатов — не привязывается, заметка с числом', () => {
    const result = linkReceipts(input({ fresh: [receipt()], entries: [entry(), entry({ id: 'e2' })] }))
    expect(result.receipts[0]?.entryId).toBeUndefined()
    expect(result.notes).toEqual([
      { title: 'Магазин у дома, 18.12.2026', text: 'подходят 2 операции — привяжите на чеке' },
    ])
  })

  it('операция, занятая другим живым чеком, — не кандидат; занятая удалённым — кандидат', () => {
    const other = receipt({ id: 'r0', ext: 'x0', entryId: 'e1' })
    const busy = linkReceipts(input({ fresh: [receipt()], receipts: [other], entries: [entry()] }))
    expect(busy.receipts[0]?.entryId).toBeUndefined()
    const gone = linkReceipts(input({ fresh: [receipt()], receipts: [{ ...other, deleted: true }], entries: [entry()] }))
    expect(gone.receipts[0]?.entryId).toBe('e1')
  })

  it('ни одного у счёта без галочки — ждёт выписку, операции нет', () => {
    const result = linkReceipts(input({ fresh: [receipt()] }))
    expect(result.receipts[0]?.entryId).toBeUndefined()
    expect(result.entries).toEqual([])
    expect(result.notes).toEqual([])
  })

  it('счёт без выписок (без `loadedThrough`) и без галочки — тоже ждёт: наличные не угадываются', () => {
    const fresh: Account = { ...BANK, id: 'new-card', name: 'Новая карта' }
    const result = linkReceipts(input({ fresh: [receipt({ accountId: 'new-card' })], accounts: [CASH, fresh] }))
    expect(result.entries).toEqual([])
  })

  it('ни одного у счёта «Наличные» — операция по чеку: расход, сумма, дата, время, категория, заметка', () => {
    const result = linkReceipts(input({ fresh: [receipt({ accountId: 'cash' })] }))
    expect(result.entries).toHaveLength(1)
    const made = result.entries[0] as Entry
    expect(made).toMatchObject({
      id: 'new-1',
      updatedAt: NOW,
      kind: 'expense',
      accountId: 'cash',
      money: { amount: 40000, currency: 'RUB' },
      date: '2026-12-18',
      time: '19:05',
      categoryId: 'food',
      note: 'Магазин у дома · по чеку',
    })
    expect(made.ext).toBeUndefined()
    expect(result.receipts[0]?.entryId).toBe('new-1')
  })

  it('два одинаковых чека за наличные — две операции: созданная первым занята', () => {
    const result = linkReceipts(
      input({ fresh: [receipt({ accountId: 'cash' }), receipt({ id: 'r2', ext: 'x2', accountId: 'cash' })] }),
    )
    expect(result.entries).toHaveLength(2)
    expect(result.receipts.map((each) => each.entryId)).toEqual(['new-1', 'new-2'])
  })

  it('правила учёта: без категории — отказ, чек без операции, заметка с причиной', () => {
    const result = linkReceipts(input({ fresh: [receipt({ accountId: 'cash', categoryId: undefined })] }))
    expect(result.entries).toEqual([])
    expect(result.receipts[0]?.entryId).toBeUndefined()
    expect(result.notes[0]?.text).toBe('операция не создана: не выбрана категория — чек ждёт в «Чеках без операции»')
  })

  it('правила учёта: итог периода на счёте — «либо итог, либо операции», отказ', () => {
    const total = entry({ id: 't', accountId: 'cash', date: undefined, period: { from: '2026-12-01', to: '2026-12-31' } })
    const result = linkReceipts(input({ fresh: [receipt({ accountId: 'cash' })], entries: [total] }))
    expect(result.entries).toEqual([])
    expect(result.notes[0]?.text).toMatch(/^операция не создана: /)
  })
})

describe('привязка при загрузке выписки', () => {
  it('чек базы без операции цепляется к пришедшей — «Изменится»', () => {
    const waiting = receipt()
    const result = linkReceipts(input({ receipts: [waiting], incoming: [entry()] }))
    expect(result.linked).toBe(1)
    expect(result.receipts).toEqual([{ ...waiting, entryId: 'e1', updatedAt: NOW }])
  })

  it('прежние операции базы чек базы не перебирает: их он уже видел', () => {
    const result = linkReceipts(input({ receipts: [receipt()], entries: [entry()] }))
    expect(result.linked).toBe(0)
    expect(result.receipts).toEqual([])
  })

  it('удалённый и привязанный чеки базы не ищут', () => {
    const result = linkReceipts(
      input({
        receipts: [receipt({ deleted: true }), receipt({ id: 'r2', ext: 'x2', entryId: 'old' })],
        incoming: [entry()],
      }),
    )
    expect(result.linked).toBe(0)
  })

  it('неоднозначно — заметкой, чек остаётся ждать', () => {
    const result = linkReceipts(input({ receipts: [receipt()], incoming: [entry(), entry({ id: 'e2' })] }))
    expect(result.linked).toBe(0)
    expect(result.notes).toHaveLength(1)
  })

  it('надгробия итогов среди пришедших не в счёт', () => {
    const result = linkReceipts(input({ receipts: [receipt()], incoming: [entry({ deleted: true })] }))
    expect(result.linked).toBe(0)
  })
})

describe('операция по чеку', () => {
  const data = { accounts: [CASH, BANK], currencies: [RUB], categories: [FOOD], entries: [] }

  it('заметка — сеть, нет её — магазин; хвост « · по чеку» узнаётся (Р-105)', () => {
    const noteOf = (over: Partial<Receipt>) => {
      const made = entryFromReceipt(receipt(over), data, 'id', NOW)
      if ('problem' in made) throw new Error(made.problem)
      expect(madeByReceipt(made.entry)).toBe(true)
      return made.entry.note
    }
    expect(noteOf({ shop: 'שופרסל דיל', chain: 'Шуферсаль' })).toBe('Шуферсаль · по чеку')
    expect(noteOf({ shop: 'Киоск' })).toBe('Киоск · по чеку')
  })

  it('сумма переносится без двоичной дроби', () => {
    const made = entryFromReceipt(receipt({ total: { amount: 26890, currency: 'RUB' } }), data, 'id', NOW)
    expect('entry' in made && made.entry.money.amount).toBe(26890)
  })

  it('валюта чека не валюта счёта — отказ', () => {
    const made = entryFromReceipt(receipt({ total: { amount: 100, currency: 'USD' } }), data, 'id', NOW)
    expect(made).toEqual({ problem: 'валюта чека USD, а счёта «Синий банк» — RUB' })
  })
})

describe('руками — что записать (Р-60)', () => {
  const data = { accounts: [CASH, BANK], currencies: [RUB], categories: [FOOD], entries: [] }

  it('«Создать операцию сейчас»: чек и операция; второй тап по свежему чеку — ничего', () => {
    const first = createToWrite(receipt(), data, 'made', NOW)
    expect('receipt' in first && first.receipt.entryId).toBe('made')
    expect('receipt' in first && first.entry?.id).toBe('made')
    const fresh = 'receipt' in first ? first.receipt : undefined
    expect(createToWrite(fresh, data, 'again', NOW)).toEqual({ problem: 'уже привязан' })
  })

  it('«Привязать»: второй тап — «уже привязан»; занятая другим чеком — отказ', () => {
    const one = linkToWrite(receipt(), 'e1', [entry()], [], NOW)
    expect('receipt' in one && one.receipt.entryId).toBe('e1')
    if (!('receipt' in one)) throw new Error('не привязан')
    const fresh = one.receipt
    expect(linkToWrite(fresh, 'e1', [entry()], [], NOW)).toEqual({ problem: 'уже привязан' })
    const other = receipt({ id: 'r0', ext: 'x0', entryId: 'e1' })
    expect(linkToWrite(receipt(), 'e1', [entry()], [other], NOW)).toEqual({
      problem: 'операция уже привязана к другому чеку',
    })
  })

  it('удалённый чек — ничего не пишется', () => {
    expect(linkToWrite(receipt({ deleted: true }), 'e1', [entry()], [], NOW)).toEqual({ problem: 'чека больше нет' })
    expect(createToWrite(undefined, data, 'id', NOW)).toEqual({ problem: 'чека больше нет' })
  })

  it('«Отвязать»: чек без операции, операция не трогается', () => {
    const made = unlinkToWrite(receipt({ entryId: 'e1' }), NOW)
    expect('receipt' in made && 'entryId' in made.receipt).toBe(false)
    expect('receipt' in made && made.entry).toBeUndefined()
    expect(unlinkToWrite(receipt(), NOW)).toEqual({ problem: 'уже отвязан' })
  })
})

describe('чек, за который платил другой (Р-71)', () => {
  const others = new Set(['r1'])

  it('не ждёт операции: в «Чеках без операции» его нет', () => {
    expect(unlinkedReceipts([receipt(), receipt({ id: 'r2', ext: 'x2' })], others).map((each) => each.id)).toEqual(['r2'])
  })

  it('при загрузке выписки не привязывается и операцию другому чеку не занимает', () => {
    const own = receipt({ id: 'r2', ext: 'x2' })
    const alone = linkReceipts(input({ receipts: [receipt()], others, incoming: [entry()] }))
    expect(alone.linked).toBe(0)
    expect(alone.receipts).toEqual([])
    const both = linkReceipts(input({ receipts: [receipt(), own], others, incoming: [entry()] }))
    expect(both.receipts.map((each) => [each.id, each.entryId])).toEqual([['r2', 'e1']])
    // Две похожие операции — ему и заметки не нужно: он их не ищет.
    expect(linkReceipts(input({ receipts: [receipt()], others, incoming: [entry(), entry({ id: 'e2' })] })).notes).toEqual([])
  })

  it('руками по устаревшему экрану — отказ: ни привязать, ни создать операцию', () => {
    const problem = 'за чек платил другой — операции по нему не будет'
    expect(linkWith(receipt(), 'e1', [entry()], [], others, NOW)).toEqual({ problem })
    const data = { accounts: [CASH, BANK], currencies: [RUB], categories: [FOOD], entries: [] }
    expect(createWith(receipt(), data, 'id', others, NOW)).toEqual({ problem })
  })
})

describe('операцию чека удалили — чек снова ждёт', () => {
  const lost = receipt({ entryId: 'gone' })
  const gone = entry({ id: 'gone', deleted: true })
  const data = { accounts: [CASH, BANK], currencies: [RUB], categories: [FOOD], entries: [gone] }
  const waiting = (entries: Entry[]) => unlinkedReceipts(withoutGoneEntries([lost], entries), NOBODY).map((each) => each.id)

  it('есть в базе и удалена — в ждущих; жива или в базе нет вовсе — не в ждущих', () => {
    expect(waiting([gone])).toEqual(['r1'])
    expect(waiting([entry({ id: 'gone' })])).toEqual([])
    // Не доехала синхронизацией: чек по-прежнему привязан.
    expect(waiting([])).toEqual([])
    expect(waiting([entry({ id: 'other', deleted: true })])).toEqual([])
  })

  it('сама запись чека не меняется', () => {
    withoutGoneEntries([lost], [gone])
    expect(lost.entryId).toBe('gone')
  })

  it('выписка с той же покупкой его привязывает; операции в базе нет — нет', () => {
    const result = linkReceipts(input({ receipts: [lost], entries: [gone], incoming: [entry()] }))
    expect(result.linked).toBe(1)
    expect(result.receipts).toEqual([{ ...lost, entryId: 'e1', updatedAt: NOW }])
    expect(linkReceipts(input({ receipts: [lost], incoming: [entry()] })).linked).toBe(0)
  })

  it('повторная загрузка чека ищет и среди прежних операций, но за наличные новую не создаёт', () => {
    const repeated = new Set([lost.ext])
    const found = linkReceipts(input({ receipts: [lost], repeated, entries: [gone, entry()] }))
    expect(found.receipts.map((each) => each.entryId)).toEqual(['e1'])
    expect(linkReceipts(input({ receipts: [lost], entries: [gone, entry()] })).linked).toBe(0)
    const cash = linkReceipts(input({ receipts: [{ ...lost, accountId: 'cash' }], repeated, entries: [gone] }))
    expect(cash.receipts).toEqual([])
    expect(cash.entries).toEqual([])
  })

  it('«Привязать к…» и «Создать операцию сейчас» дают запись, а не «уже привязан»', () => {
    const linked = linkToWrite(lost, 'e1', [gone, entry()], [lost], NOW)
    expect('receipt' in linked && linked.receipt.entryId).toBe('e1')
    const made = createToWrite(lost, data, 'made', NOW)
    expect('receipt' in made && [made.receipt.entryId, made.entry?.id]).toEqual(['made', 'made'])
    // Второй тап: операция уже есть и жива.
    const again = 'receipt' in made ? made.receipt : undefined
    expect(createToWrite(again, { ...data, entries: [gone, entry({ id: 'made' })] }, 'twice', NOW)).toEqual({ problem: 'уже привязан' })
    // Операции в базе нет вовсе — чек занят.
    expect(createToWrite(lost, { ...data, entries: [] }, 'id', NOW)).toEqual({ problem: 'уже привязан' })
  })

  it('«Точно удалить»: её живые чеки — без операции, чужие не трогаются, второй тап — ничего', () => {
    const own = receipt({ entryId: 'e1' })
    const { entryId: _entryId, ...bare } = own
    const list = [own, receipt({ id: 'r2', ext: 'x2', entryId: 'e2' }), receipt({ id: 'r3', ext: 'x3', entryId: 'e1', deleted: true })]
    const later = '2026-12-20T10:00:00.000Z'
    const released = releaseReceipts('e1', list, later)
    expect(released).toEqual([{ ...bare, updatedAt: later }])
    expect('entryId' in (released[0] ?? {})).toBe(false)
    expect(releaseReceipts('e1', released, later)).toEqual([])
  })

  it('до нажатия сказано, где чек останется', () => {
    expect(releaseNote(receipt(), NOBODY)).toBe(
      'Чек «Магазин у дома, 18.12.2026» останется — он вернётся в «Чеки без операции»',
    )
    expect(releaseNote(receipt(), new Set(['r1']))).toBe('Чек «Магазин у дома, 18.12.2026» останется в комнате «Долгов»')
  })
})

describe('пометку «Выписок не будет» включили, а чеки уже ждут (Р-73)', () => {
  const data = { accounts: [CASH, BANK], currencies: [RUB], categories: [FOOD], entries: [] as Entry[] }
  const write = (receipts: Receipt[], entries: Entry[] = [], others: ReadonlySet<string> = NOBODY) => {
    let next = 0
    return waitingToWrite(receipts.map((each) => each.id), receipts, { ...data, entries }, others, () => `new-${++next}`, NOW)
  }

  it('каждому ждущему — своя операция, и двум одинаковым тоже', () => {
    const made = write([receipt(), receipt({ id: 'r2', ext: 'x2' })])
    expect(made.entries.map((each) => [each.id, each.accountId, each.money.amount])).toEqual([
      ['new-1', 'bank', 40000],
      ['new-2', 'bank', 40000],
    ])
    expect(made.receipts.map((each) => [each.id, each.entryId])).toEqual([
      ['r1', 'new-1'],
      ['r2', 'new-2'],
    ])
    expect(made.skipped).toEqual([])
  })

  it('второй тап по записанному — ничего', () => {
    const first = write([receipt()])
    const again = write(first.receipts, first.entries)
    expect(again.entries).toEqual([])
    expect(again.receipts).toEqual([])
    expect(again.skipped).toEqual([{ title: 'Магазин у дома, 18.12.2026', reason: 'уже привязан' }])
  })

  it('привязан на другом устройстве — пропущен и назван, остальные записаны', () => {
    const made = write([receipt({ entryId: 'e1' }), receipt({ id: 'r2', ext: 'x2', shop: 'Киоск' })], [entry()])
    expect(made.receipts.map((each) => each.id)).toEqual(['r2'])
    expect(made.skipped).toEqual([{ title: 'Магазин у дома, 18.12.2026', reason: 'уже привязан' }])
  })

  it('подходящая операция уже внесена — дубля нет, чек назван', () => {
    const made = write([receipt()], [entry()])
    expect(made.entries).toEqual([])
    expect(made.skipped[0]?.reason).toContain('уже есть подходящая')
  })

  it('операцию не собрать или платил другой — назван с причиной; удалённого чека нет', () => {
    const made = write(
      [receipt({ categoryId: undefined }), receipt({ id: 'r2', ext: 'x2' }), receipt({ id: 'r3', ext: 'x3', deleted: true })],
      [],
      new Set(['r2']),
    )
    expect(made.entries).toEqual([])
    expect(made.skipped.map((each) => each.reason)).toEqual([
      'не выбрана категория',
      'за чек платил другой — операции по нему не будет',
    ])
  })

  it('операцию чека удалили — он снова ждёт и получает новую', () => {
    expect(write([receipt({ entryId: 'gone' })], [entry({ id: 'gone', deleted: true })]).entries).toHaveLength(1)
  })
})

describe('внесена рукой или чеком (Р-73)', () => {
  it('созданная чеком узнаётся; внесённая рукой и привязанная к чеку — рука', () => {
    const made = entryFromReceipt(receipt(), { accounts: [BANK], currencies: [RUB], categories: [FOOD], entries: [] }, 'id', NOW)
    expect('entry' in made && madeByReceipt(made.entry)).toBe(true)
    expect(madeByReceipt(entry())).toBe(false)
    expect(madeByReceipt(entry({ note: 'обед' }))).toBe(false)
  })
})

describe('списки экранов', () => {
  it('«Привязать к…» — расходы счёта чека, ближайшие по дате первыми, занятые помечены', () => {
    const entries = [
      entry({ id: 'far', date: '2026-12-01' }),
      entry({ id: 'near', date: '2026-12-18' }),
      entry({ id: 'other', accountId: 'cash' }),
      entry({ id: 'income', kind: 'income' }),
      entry({ id: 'busy', date: '2026-12-17' }),
    ]
    const choices = entryChoices(receipt(), entries, [receipt({ id: 'r0', ext: 'x0', entryId: 'busy' })])
    expect(choices.map((each) => [each.entry.id, each.taken])).toEqual([
      ['near', false],
      ['busy', true],
      ['far', false],
    ])
  })

  it('строка у операции: сеть, нет её — магазин; скидка позицией не считается', () => {
    const lines: Receipt['lines'] = [
      { text: 'А', qty: 1, unit: 'pcs', sum: 100 },
      { text: 'Б', qty: 0.334, unit: 'kg', sum: 200 },
      { text: 'СКИДКА', qty: 1, unit: 'pcs', sum: 10, discount: true },
    ]
    expect(receiptHeadline(receipt({ lines }))).toBe('чек · Магазин у дома · 2 позиции')
    expect(receiptHeadline(receipt({ lines, chain: 'Ромашка' }))).toBe('чек · Ромашка · 2 позиции')
    expect(quantityText({ qty: 0.334, unit: 'kg' })).toBe('0,334 кг')
  })

  it('чеки без операции — живые, свежие сверху; чек операции — живой', () => {
    const list = [
      receipt({ id: 'a', date: '2026-12-01' }),
      receipt({ id: 'b', date: '2026-12-10' }),
      receipt({ id: 'c', entryId: 'e1' }),
      receipt({ id: 'd', deleted: true }),
    ]
    expect(unlinkedReceipts(list, NOBODY).map((each) => each.id)).toEqual(['b', 'a'])
    expect(receiptOf('e1', list)?.id).toBe('c')
    expect(receiptOf('e1', [receipt({ entryId: 'e1', deleted: true })])).toBeNull()
  })
})
