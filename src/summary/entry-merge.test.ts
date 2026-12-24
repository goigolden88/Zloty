import { describe, expect, it } from 'vitest'
import type { Currency, Entry, Receipt } from '../app/model.ts'
import {
  amountWarning,
  carriedText,
  entrySnippet,
  MERGE_DAYS,
  mergeCandidates,
  mergeEntries,
  SNIPPET_LENGTH,
  type MergePlan,
} from './entry-merge.ts'

/** Всё выдумано: магазины, суммы, счета (CLAUDE.md, «Личные данные»). */
const AT = '2026-12-01T10:00:00.000Z'
const NOW = '2026-12-19T10:00:00.000Z'

const RUB: Currency = { id: 'c-rub', updatedAt: AT, code: 'RUB', name: 'Рубль', decimals: 2, order: 0 }

/** Внесённая руками: своя категория и заметка, ключа импорта нет. */
function manual(over: Partial<Entry> = {}): Entry {
  return {
    id: 'hand',
    updatedAt: AT,
    kind: 'expense',
    accountId: 'bank',
    money: { amount: 124000, currency: 'RUB' },
    date: '2026-12-10',
    categoryId: 'gifts',
    note: 'подарок брату',
    ...over,
  }
}

/** Из выписки: ключ, описание банка, категория от беседы. */
function statement(over: Partial<Entry> = {}): Entry {
  return {
    id: 'bank-1',
    updatedAt: AT,
    kind: 'expense',
    accountId: 'bank',
    money: { amount: 124000, currency: 'RUB' },
    date: '2026-12-11',
    time: '14:20',
    categoryId: 'shops',
    bankText: 'ОПЛАТА МАГАЗИН ИГРУШЕК',
    ext: 'bank:2026-12-11:124000:0',
    ...over,
  }
}

function receipt(over: Partial<Receipt> = {}): Receipt {
  return {
    id: 'r1',
    updatedAt: AT,
    date: '2026-12-10',
    shop: 'Магазин игрушек',
    accountId: 'bank',
    total: { amount: 124000, currency: 'RUB' },
    lines: [{ text: 'КОНСТРУКТОР', qty: 1, unit: 'pcs', sum: 124000 }],
    ext: 'x1',
    entryId: 'hand',
    ...over,
  }
}

function plan(result: MergePlan | { problem: string }): MergePlan {
  if ('problem' in result) throw new Error(result.problem)
  return result
}

describe('кто остаётся', () => {
  it('нажали у ручной — остаётся запись выписки, со своим человека от ручной', () => {
    const made = plan(mergeEntries(manual(), statement(), [], NOW))
    expect(made.keptPressed).toBe(false)
    expect(made.keep).toMatchObject({
      id: 'bank-1',
      ext: 'bank:2026-12-11:124000:0',
      bankText: 'ОПЛАТА МАГАЗИН ИГРУШЕК',
      date: '2026-12-11',
      time: '14:20',
      categoryId: 'gifts',
      note: 'подарок брату',
      updatedAt: NOW,
    })
    expect(made.keep.deleted).toBeUndefined()
    expect(made.gone).toEqual({ ...manual(), deleted: true, movedTo: 'bank-1', updatedAt: NOW })
  })

  it('нажали у выписки — то же самое: выписка остаётся, ручная уходит', () => {
    const made = plan(mergeEntries(statement(), manual(), [], NOW))
    expect(made.keptPressed).toBe(true)
    expect(made.keep.id).toBe('bank-1')
    expect(made.keep.categoryId).toBe('gifts')
    expect(made.keep.note).toBe('подарок брату')
    expect(made.gone.id).toBe('hand')
    expect(made.gone.deleted).toBe(true)
  })

  it('две ручные — остаётся та, у которой нажали, и её категория', () => {
    const other = manual({ id: 'hand-2', categoryId: 'shops', note: undefined, date: '2026-12-12' })
    const made = plan(mergeEntries(manual(), other, [], NOW))
    expect(made.keptPressed).toBe(true)
    expect(made.keep.id).toBe('hand')
    expect(made.keep.categoryId).toBe('gifts')
    expect(made.keep.date).toBe('2026-12-10')
    expect(made.gone.id).toBe('hand-2')
  })

  it('две из выписки — остаётся та, у которой нажали; надгробие второй держит её ключ', () => {
    const other = statement({ id: 'bank-2', ext: 'bank:other' })
    const made = plan(mergeEntries(statement(), other, [], NOW))
    expect(made.keep.id).toBe('bank-1')
    expect(made.gone.ext).toBe('bank:other')
  })
})

describe('своё человека', () => {
  it('категории нет на оставшейся — берётся со второй', () => {
    const made = plan(mergeEntries(manual({ categoryId: 'gifts' }), statement({ categoryId: undefined }), [], NOW))
    expect(made.keep.categoryId).toBe('gifts')
    expect(made.carried).toContain('категория')
  })

  it('заметки разные у обеих — через « · », одинаковые — одна', () => {
    const both = plan(mergeEntries(manual(), statement({ note: 'по карте' }), [], NOW))
    expect(both.keep.note).toBe('по карте · подарок брату')
    const same = plan(mergeEntries(manual(), statement({ note: 'подарок брату' }), [], NOW))
    expect(same.keep.note).toBe('подарок брату')
    expect(same.carried).not.toContain('заметка')
  })

  it('особая, регулярная и «за какой месяц» переходят, если на оставшейся их нет', () => {
    const made = plan(mergeEntries(manual({ special: true, recurringId: 'rent', for: '2026-11' }), statement(), [], NOW))
    expect(made.keep).toMatchObject({ special: true, recurringId: 'rent', for: '2026-11' })
  })

  it('связь с одной стороны — переходит на оставшуюся', () => {
    const made = plan(mergeEntries(manual({ refs: ['room-spend'] }), statement(), [], NOW))
    expect(made.keep.refs).toEqual(['room-spend'])
    expect(made.carried).toContain('связь')
  })

  it('одна и та же связь у обеих — не отказ', () => {
    const made = plan(mergeEntries(manual({ refs: ['debt-1'] }), statement({ refs: ['debt-1'] }), [], NOW))
    expect(made.keep.refs).toEqual(['debt-1'])
  })

  it('сумма, дата, время и счёт — от оставшейся, даже если у второй другие', () => {
    const made = plan(mergeEntries(manual({ money: { amount: 123450, currency: 'RUB' } }), statement(), [], NOW))
    expect(made.keep.money).toEqual({ amount: 124000, currency: 'RUB' })
    expect(made.keep.time).toBe('14:20')
  })
})

describe('«сколько пришло» при слиянии не теряется (Р-79)', () => {
  const arrived = { amount: 10000, currency: 'USD' }
  const hand = (over: Partial<Entry> = {}) =>
    manual({ kind: 'transfer', categoryId: undefined, toAccountId: 'usd', toMoney: arrived, ...over })
  const bank = (over: Partial<Entry> = {}) => statement({ kind: 'transfer', categoryId: undefined, toAccountId: 'usd', ...over })

  it('выписка отправителя его не знает — берётся с ручной', () => {
    const made = plan(mergeEntries(hand(), bank(), [], NOW))
    expect(made.keep).toMatchObject({ id: 'bank-1', toAccountId: 'usd', toMoney: arrived })
    expect(made.carried).toContain('«сколько пришло»')
  })

  it('второй счёт в выписке не указан — переходит вместе с суммой', () => {
    const made = plan(mergeEntries(hand(), bank({ toAccountId: undefined }), [], NOW))
    expect(made.keep).toMatchObject({ toAccountId: 'usd', toMoney: arrived })
    expect(made.carried).toContain('второй счёт')
  })

  it('своё у оставшейся главнее, а сумма чужого счёта не берётся', () => {
    const own = { amount: 9900, currency: 'USD' }
    expect(plan(mergeEntries(hand(), bank({ toMoney: own }), [], NOW)).keep.toMoney).toEqual(own)
    const other = plan(mergeEntries(hand(), bank({ toAccountId: 'eur' }), [], NOW))
    expect(other.keep.toMoney).toBeUndefined()
    expect(other.keep.toAccountId).toBe('eur')
  })
})

describe('отказы', () => {
  it('разные связи у обеих — уберите связь у одной', () => {
    const result = mergeEntries(manual({ refs: ['debt-1'] }), statement({ refs: ['debt-2'] }), [], NOW)
    expect(result).toEqual({ problem: 'обе связаны с разными тратами или долгами — уберите связь у одной' })
  })

  it('разные регулярные у обеих', () => {
    const result = mergeEntries(manual({ recurringId: 'a' }), statement({ recurringId: 'b' }), [], NOW)
    expect('problem' in result).toBe(true)
  })

  it('разные счета, вид, валюта', () => {
    expect(mergeEntries(manual(), statement({ accountId: 'other' }), [], NOW)).toEqual({ problem: 'записи с разных счетов' })
    expect(mergeEntries(manual(), statement({ kind: 'income' }), [], NOW)).toEqual({ problem: 'записи разного вида' })
    expect(mergeEntries(manual(), statement({ money: { amount: 124000, currency: 'USD' } }), [], NOW)).toEqual({
      problem: 'записи в разных валютах',
    })
  })

  it('одна и та же запись', () => {
    expect(mergeEntries(manual(), manual(), [], NOW)).toEqual({ problem: 'это одна и та же запись' })
  })

  it('вторая уже надгробие — «уже слито», двойной тап ничего не пишет', () => {
    expect(mergeEntries(manual(), statement({ deleted: true }), [], NOW)).toEqual({ problem: 'уже слито' })
    expect(mergeEntries(manual({ deleted: true }), statement(), [], NOW)).toEqual({ problem: 'уже слито' })
  })

  it('записи нет в базе', () => {
    expect(mergeEntries(manual(), undefined, [], NOW)).toEqual({ problem: 'операции больше нет' })
  })

  it('у обеих по чеку — отвяжите один', () => {
    const receipts = [receipt(), receipt({ id: 'r2', ext: 'x2', entryId: 'bank-1' })]
    expect(mergeEntries(manual(), statement(), receipts, NOW)).toEqual({ problem: 'у обеих есть чек — отвяжите чек у одной' })
  })
})

describe('чеки', () => {
  it('чек второй переезжает на оставшуюся с новым updatedAt', () => {
    const made = plan(mergeEntries(manual(), statement(), [receipt()], NOW))
    expect(made.receipts).toEqual([{ ...receipt(), entryId: 'bank-1', updatedAt: NOW }])
    expect(made.carried).toContain('чек')
  })

  it('чек оставшейся и чужие чеки не трогаются; надгробие чека не считается', () => {
    const receipts = [
      receipt({ entryId: 'bank-1' }),
      receipt({ id: 'r2', ext: 'x2', entryId: 'elsewhere' }),
      receipt({ id: 'r3', ext: 'x3', entryId: 'hand', deleted: true }),
    ]
    const made = plan(mergeEntries(manual(), statement(), receipts, NOW))
    expect(made.receipts).toEqual([])
  })
})

describe('кандидаты', () => {
  const entries = [
    statement(),
    statement({ id: 'far', ext: 'f', date: '2026-12-30' }),
    statement({ id: 'edge', ext: 'e', date: '2026-12-17' }),
    statement({ id: 'income', ext: 'i', kind: 'income' }),
    statement({ id: 'other', ext: 'o', accountId: 'other' }),
    statement({ id: 'gone', ext: 'g', deleted: true }),
    statement({ id: 'total', ext: undefined, date: undefined, period: { from: '2026-12-01', to: '2026-12-31' } }),
    manual(),
  ]

  it(`живые, того же счёта и вида, в пределах ${MERGE_DAYS} дней, ближайшие первыми`, () => {
    expect(mergeCandidates(manual(), entries).map((each) => each.id)).toEqual(['bank-1', 'edge'])
  })

  it('у итога периода кандидатов нет', () => {
    const total = entries.find((each) => each.id === 'total')
    expect(total && mergeCandidates(total, entries)).toEqual([])
  })

  it('строка кандидата — начало описания выписки, иначе заметки', () => {
    expect(entrySnippet(statement())).toBe('ОПЛАТА МАГАЗИН ИГРУШЕК')
    expect(entrySnippet(manual())).toBe('подарок брату')
    expect(entrySnippet({ bankText: 'Ж'.repeat(SNIPPET_LENGTH + 5) })).toBe(`${'Ж'.repeat(SNIPPET_LENGTH)}…`)
  })
})

describe('слова предпросмотра', () => {
  it('суммы разные — называются обе, остаётся сумма выписки', () => {
    const made = plan(mergeEntries(manual({ money: { amount: 123450, currency: 'RUB' } }), statement(), [], NOW))
    const warning = amountWarning(made, RUB)
    expect(warning).toMatch(/^суммы разные: 1\s240,00.* и 1\s234,50.* — останется сумма выписки$/)
  })

  it('суммы равны — предупреждения нет', () => {
    expect(amountWarning(plan(mergeEntries(manual(), statement(), [], NOW)), RUB)).toBeNull()
  })

  it('что переходит — списком, нечему — так и сказано', () => {
    expect(carriedText({ carried: ['категория', 'заметка'] })).toBe('Перейдёт на оставшуюся: категория, заметка')
    expect(carriedText({ carried: [] })).toMatch(/нечему/)
  })
})
