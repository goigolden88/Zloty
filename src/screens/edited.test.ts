import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { db } from '../app/core.ts'
import type { Account, Category, Currency, Entry, Rate, Recurring, RoomSpend } from '../app/model.ts'
import { updateSpend } from '../modules/debts/records.ts'
import { draftOf, editEntry, entryProblem, entryTogether, type EntryData, type EntryDraft } from '../modules/ledger/entries.ts'
import { accountProblem, accountToWrite, updateAccount, type AccountDraft } from '../modules/ledger/ledger.ts'
import { recurringRecordProblem, recurringToWrite } from '../modules/ledger/recurring.ts'
import { rateEditProblem, updateRate } from '../modules/money/rate-records.ts'
import { chosenInOrder, saveEdited, withOpened, type EditHow } from './edited.ts'

/** Правка поверх свежей записи (Р-102). Данные выдуманы: код публичный. */
const AT = '2026-09-20T10:00:00.000Z'

const RUB: Currency = { id: 'cur-1', updatedAt: AT, code: 'RUB', name: 'Рубль', decimals: 2, order: 0 }
const USD: Currency = { id: 'cur-2', updatedAt: AT, code: 'USD', name: 'Доллар', decimals: 2, order: 1 }
const BANK: Account = {
  id: 'acc-1',
  updatedAt: AT,
  name: 'Синий банк',
  currency: 'RUB',
  kind: 'savings',
  order: 0,
  loadedThrough: '2026-09-10',
}
const DOLLARS: Account = { id: 'acc-2', updatedAt: AT, name: 'Долларовый', currency: 'USD', kind: 'savings', order: 1 }
const FOOD: Category = { id: 'cat-1', updatedAt: AT, name: 'Еда', side: 'expense', order: 0 }
const TAXI: Category = { id: 'cat-2', updatedAt: AT, name: 'Такси', side: 'expense', order: 1 }
const LUNCH: Entry = {
  id: 'ent-1',
  updatedAt: AT,
  kind: 'expense',
  accountId: 'acc-1',
  money: { amount: 50000, currency: 'RUB' },
  date: '2026-09-12',
  time: '13:05',
  categoryId: 'cat-1',
  bankText: 'КАФЕ',
  ext: 'acc-1:2026-09-12:13:05:50000:кафе:0',
  refs: ['spend-1'],
  note: 'обед',
}

const DATA: EntryData = { accounts: [BANK, DOLLARS], currencies: [RUB, USD], categories: [FOOD, TAXI], entries: [] }

const plain = <T extends { updatedAt: string }>(record: T) => ({ ...record, updatedAt: '' })

function written<T>(made: { record: T } | { entry: T } | { problem: string }): T {
  if ('problem' in made) throw new Error(made.problem)
  return 'record' in made ? made.record : made.entry
}

const accountDraft = (record: Account): AccountDraft => ({
  name: record.name,
  currency: record.currency,
  kind: record.kind,
  ledgerOnly: record.ledgerOnly === true,
  cash: record.cash === true,
  paused: Boolean(record.pausedSince),
})

const ACCOUNT: EditHow<Account, AccountDraft> = {
  make: (draft, opened, fresh) => accountToWrite({ accounts: [], currencies: [RUB, USD] }, draft, opened, fresh),
  together: [['ledgerOnly', 'cash']],
  check: (merged, accounts) => accountProblem({ accounts, currencies: [RUB, USD] }, merged, merged.id),
}

const ENTRY: EditHow<Entry, EntryDraft> = {
  make(draft, opened) {
    const made = editEntry(opened, draft, DATA)
    return 'problem' in made ? made : { record: made.entry }
  },
  together: entryTogether,
  check: (merged, entries) => entryProblem(merged, { ...DATA, entries }),
}

describe('сохранили без правки — запись та же', () => {
  it('операция: ключ импорта, строка выписки, связь и время на месте', () => {
    expect(plain(written(editEntry(LUNCH, draftOf(LUNCH, 2), DATA)))).toEqual(plain(LUNCH))
  })

  it('счёт — и на паузе, и в архиве, и без выписок', () => {
    for (const record of [BANK, { ...BANK, pausedSince: '2026-09-10' }, { ...BANK, archived: true }, { ...DOLLARS, cash: true }]) {
      expect(plain(updateAccount(record, accountDraft(record)))).toEqual(plain(record))
    }
  })

  it('трата комнаты: доли суммой, весом и поровну', () => {
    const { id, updatedAt, eventId, ...draft }: RoomSpend = {
      id: 'spend-1',
      updatedAt: AT,
      eventId: 'ev-1',
      date: '2026-09-12',
      title: 'Мячи',
      payerId: 'p1',
      amount: 100000,
      split: [{ personId: 'p1', share: 700 }, { personId: 'p2', weight: 2 }, { personId: 'p3' }],
    }
    expect(plain(updateSpend({ id, updatedAt, eventId, ...draft }, draft))).toEqual({ id, updatedAt: '', eventId, ...draft })
  })

  it('регулярная — со сроком и без счёта', () => {
    const record: Recurring = {
      id: 'rec-1',
      updatedAt: AT,
      name: 'Связь',
      categoryId: 'cat-1',
      expected: { amount: 60000, currency: 'RUB' },
      every: { months: 3 },
      from: '2026-01',
      to: '2026-12',
      order: 4,
    }
    const books = { recurring: [record], categories: [FOOD], accounts: [BANK], entries: [] }
    const made = written(recurringToWrite(books, { ...record, everyMonths: 3 }, record))
    expect(plain(made)).toEqual(plain(record))
    expect(recurringRecordProblem(books, record)).toBeNull()
  })

  it('курс: источник прежний; поправленный — «руками»', () => {
    const rate: Rate = { id: 'rate-1', updatedAt: AT, date: '2026-09-01', from: 'USD', to: 'RUB', rate: 90, source: 'import' }
    expect(updateRate(rate, 90)).toEqual(rate)
    expect(updateRate(rate, 91)).toMatchObject({ id: 'rate-1', rate: 91, source: 'manual' })
    // Пару на эту дату завели заново: возвращать прежнюю — вышло бы две.
    const again: Rate = { ...rate, id: 'rate-2' }
    expect(rateEditProblem([again], rate, true)).toContain('заново')
    expect(rateEditProblem([again, rate], rate, false)).toBeNull()
  })
})

describe('пауза и свежая выписка', () => {
  it('выписку загрузили, пока форма открыта, — пауза с её дня', () => {
    const fresh = { ...BANK, loadedThrough: '2026-09-25' }
    expect(updateAccount(BANK, { ...accountDraft(BANK), paused: true }, fresh).pausedSince).toBe('2026-09-25')
  })
})

describe('поля операции, верные вместе', () => {
  it('вид никто не менял — категория сумму за собой не тянет', () => {
    expect(entryTogether([LUNCH, { ...LUNCH, categoryId: 'cat-2' }, LUNCH]).some((group) => group.includes('kind'))).toBe(false)
  })

  it('вид сменили хоть где-то — берётся всё, что есть не у каждого вида', () => {
    const [group] = entryTogether([LUNCH, LUNCH, { ...LUNCH, kind: 'transfer' }])
    expect(group).toEqual(expect.arrayContaining(['kind', 'categoryId', 'special', 'toAccountId', 'toMoney', 'money', 'accountId']))
  })
})

describe('«Сохранить» — поверх того, что лежит в базе', () => {
  beforeEach(async () => {
    // Каждый тест — с открытой записью в базе, какой бы её ни оставил прежний.
    for (const store of ['accounts', 'entries'] as const) {
      for (const each of await db.getAll(store)) await db.remove(store, each.id)
    }
    await db.put('accounts', BANK)
    await db.put('accounts', DOLLARS)
    await db.put('entries', LUNCH)
  })

  const saveAccount = (draft: AccountDraft, revive = false) =>
    saveEdited('accounts', { opened: BANK, start: accountDraft(BANK), draft, revive }, ACCOUNT)
  const saveEntry = (draft: EntryDraft, revive = false) =>
    saveEdited('entries', { opened: LUNCH, start: draftOf(LUNCH, 2), draft, revive }, ENTRY)

  it('счёт: там «загружено по», здесь название — в базе оба', async () => {
    await db.put('accounts', { ...BANK, loadedThrough: '2026-09-25', archived: true })
    await saveAccount({ ...accountDraft(BANK), name: 'Синий' })
    expect(await db.get('accounts', BANK.id)).toMatchObject({ name: 'Синий', loadedThrough: '2026-09-25', archived: true })
  })

  it('операция: там сумма, здесь заметка — оба', async () => {
    await db.put('entries', { ...LUNCH, money: { amount: 70000, currency: 'RUB' } })
    const done = await saveEntry({ ...draftOf(LUNCH, 2), note: 'обед с Аней' })
    expect(done).toMatchObject({ saved: { kind: 'saved' } })
    expect(await db.get('entries', LUNCH.id)).toMatchObject({ money: { amount: 70000 }, note: 'обед с Аней', ext: LUNCH.ext })
  })

  it('там счёт в другой валюте, здесь сумма — вместе, запись верна, и об этом сказано', async () => {
    await db.put('entries', { ...LUNCH, accountId: 'acc-2', money: { amount: 700, currency: 'USD' } })
    const done = await saveEntry({ ...draftOf(LUNCH, 2), amount: '600' })
    expect(done).toMatchObject({ saved: { kind: 'over', fields: expect.arrayContaining(['accountId', 'money']) } })
    expect(await db.get('entries', LUNCH.id)).toMatchObject({ accountId: 'acc-1', money: { amount: 60000, currency: 'RUB' } })
  })

  it('без правки — не пишется ничего, время прежнее', async () => {
    const before = await db.get('entries', LUNCH.id)
    expect(await saveEntry(draftOf(LUNCH, 2))).toMatchObject({ saved: { kind: 'saved' } })
    expect(await db.get('entries', LUNCH.id)).toEqual(before)
  })

  it('удалили там — не записано ничего; «вернуть» — та же запись с правкой', async () => {
    await db.remove('entries', LUNCH.id)
    const draft = { ...draftOf(LUNCH, 2), note: 'поправил' }
    expect(await saveEntry(draft)).toMatchObject({ saved: { kind: 'gone' } })
    expect((await db.getAll('entries')).length).toBe(0)

    await saveEntry(draft, true)
    const live = await db.getAll('entries')
    expect(live.map((each) => [each.id, each.note])).toEqual([[LUNCH.id, 'поправил']])
  })

  it('двойник — по тому, что выйдет: занятое имя отвергнуто, чужое переименование — нет', async () => {
    expect(await saveAccount({ ...accountDraft(BANK), name: 'долларовый' })).toEqual({ problem: 'счёт «долларовый» уже есть' })

    // Там этот счёт переименовали, а прежнее имя заняли другим. Здесь меняют не имя.
    await db.put('accounts', { ...BANK, name: 'Зелёный' })
    await db.put('accounts', { ...DOLLARS, id: 'acc-3', name: BANK.name })
    await saveAccount({ ...accountDraft(BANK), kind: 'investment' })
    expect(await db.get('accounts', BANK.id)).toMatchObject({ name: 'Зелёный', kind: 'investment' })
    await db.remove('accounts', 'acc-3')
  })

  it('порознь верно, вместе нет — не пишется, и сказано, что дело в другом окне', async () => {
    // Там операцию перенесли на 1 августа, здесь её делают особой, а за август уже есть итог особых.
    await db.put('entries', { ...LUNCH, date: '2026-08-01' })
    await db.put('entries', {
      id: 'ent-2',
      updatedAt: AT,
      kind: 'expense',
      accountId: 'acc-1',
      money: { amount: 900000, currency: 'RUB' },
      period: { from: '2026-08-01', to: '2026-08-31' },
      special: true,
    })
    const done = await saveEntry({ ...draftOf(LUNCH, 2), special: true })
    expect('problem' in done && done.problem).toContain('в другом окне')
    expect((await db.get('entries', LUNCH.id))?.special).toBeUndefined()
  })
})

describe('строка с открытой формой', () => {
  const row = (id: string, more = {}) => ({ id, updatedAt: AT, name: id, ...more })

  it('удалённая и убранная в архив там остаётся на своём месте, живая — свежая', () => {
    const rows = [row('a'), row('b', { deleted: true }), row('c', { archived: true }), row('d', { name: 'новое' })]
    expect(withOpened(rows, [row('b'), row('c'), row('d')])).toEqual([row('a'), row('b'), row('c'), row('d', { name: 'новое' })])
  })

  it('список без надгробий — открытая встаёт по порядку', () => {
    expect(withOpened([row('a'), row('c')], [row('b')]).map((each) => each.id)).toEqual(['a', 'b', 'c'])
  })
})

describe('состав без порядка нажатий', () => {
  it('снял и вернул галочку — список прежний; новый — в конец', () => {
    expect(chosenInOrder(['z', 'a', 'm'], ['a', 'm', 'z'])).toEqual(['z', 'a', 'm'])
    expect(chosenInOrder(['z', 'a'], ['n', 'b', 'a'])).toEqual(['a', 'b', 'n'])
  })
})
