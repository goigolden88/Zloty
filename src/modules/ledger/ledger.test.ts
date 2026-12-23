import { describe, expect, it } from 'vitest'
import type { Account, Category, Currency } from '../../app/model.ts'
import {
  accountProblem,
  accountToWrite,
  active,
  activeCategories,
  archived,
  canPause,
  categoryProblem,
  categoryToWrite,
  choicesWith,
  cleanName,
  createAccount,
  createCategory,
  createCurrency,
  currencyToWrite,
  perMajorOf,
  unitFromPerMajor,
  currencyDraftProblem,
  findByName,
  importableAccounts,
  moved,
  nameProblem,
  nextOrder,
  setArchived,
  sorted,
  updateAccount,
  updateCategory,
} from './ledger.ts'

/**
 * Названия банков в примерах выдуманы: код публичный, а по списку счетов
 * видно, где человек держит деньги (CLAUDE.md, «Личные данные»).
 */
const AT = '2026-09-20T10:00:00.000Z'

function currency(code: string, decimals = 2): Currency {
  return { id: `cur-${code}`, updatedAt: AT, code, name: code, decimals, order: 0 }
}

function account(fields: Partial<Account> & { id: string; name: string }): Account {
  return { updatedAt: AT, currency: 'RUB', kind: 'savings', order: 0, ...fields }
}

function category(fields: Partial<Category> & { id: string; name: string }): Category {
  return { updatedAt: AT, side: 'expense', order: 0, ...fields }
}

const RUB = [currency('RUB')]

describe('названия', () => {
  it('убирает пробелы по краям и двойные внутри', () => {
    expect(cleanName('  Синий   банк  ')).toBe('Синий банк')
  })

  it('находит по названию без учёта регистра и краёв — правилом ядра', () => {
    const list = [account({ id: 'a', name: 'Синий банк' })]
    expect(findByName(list, '  синий БАНК ')?.id).toBe('a')
  })

  it('надгробие названием не занимает: удалённое имя свободно', () => {
    const list = [account({ id: 'a', name: 'Синий банк', deleted: true })]
    expect(findByName(list, 'Синий банк')).toBeUndefined()
    expect(nameProblem(list, 'Синий банк')).toBeNull()
  })

  it('различает пустое, двойника и двойника в архиве', () => {
    const list = [
      account({ id: 'a', name: 'Синий банк' }),
      account({ id: 'b', name: 'Наличные', archived: true }),
    ]
    expect(nameProblem(list, '   ')).toBe('empty')
    expect(nameProblem(list, 'синий банк')).toBe('duplicate')
    expect(nameProblem(list, 'наличные')).toBe('archived')
  })

  it('при переименовании своё прежнее название не мешает', () => {
    const list = [account({ id: 'a', name: 'Синий банк' })]
    expect(nameProblem(list, 'Синий Банк', 'a')).toBeNull()
  })
})

describe('порядок и архив', () => {
  const list = [
    account({ id: 'b', name: 'Второй', order: 1 }),
    account({ id: 'a', name: 'Первый', order: 0 }),
    account({ id: 'c', name: 'Архивный', order: 2, archived: true }),
    account({ id: 'd', name: 'Удалённый', order: 3, deleted: true }),
  ]

  it('живые идут по порядку, удалённые не идут вовсе', () => {
    expect(sorted(list).map((each) => each.id)).toEqual(['a', 'b', 'c'])
  })

  it('архив отделён от того, чем пользуются сейчас', () => {
    expect(active(list).map((each) => each.id)).toEqual(['a', 'b'])
    expect(archived(list).map((each) => each.id)).toEqual(['c'])
  })

  it('новая запись встаёт в конец, а не в середину чужого порядка', () => {
    expect(nextOrder(list)).toBe(3)
    expect(nextOrder([])).toBe(0)
  })

  it('возврат из архива снимает пометку, а не ставит её в false', () => {
    const back = setArchived(account({ id: 'c', name: 'Архивный', archived: true }), false)
    expect('archived' in back).toBe(false)
  })

  it('перестановка пишет две записи, а не перенумеровывает список', () => {
    const two = moved(list, 'b', -1)
    expect(two.map((each) => [each.id, each.order])).toEqual([
      ['b', 0],
      ['a', 1],
    ])
  })

  it('двигать некуда — писать нечего', () => {
    expect(moved(list, 'a', -1)).toEqual([])
  })

  const WORDS = { deleted: 'удалён', missing: 'счёт не найден' }
  const names = (ownId: string | undefined) => choicesWith(active(list), list, ownId, WORDS).map((each) => each.name)

  it('в форме новой записи архивного нет', () => {
    expect(names(undefined)).toEqual(['Первый', 'Второй'])
  })

  it('в форме правки к действующим добавлено стоящее в записи — с пометкой', () => {
    expect(names('c')).toEqual(['Первый', 'Второй', 'Архивный · в архиве'])
    expect(names('d')).toEqual(['Первый', 'Второй', 'Удалённый · удалён'])
    expect(names('нет такого')).toEqual(['Первый', 'Второй', 'счёт не найден'])
  })

  it('действующее второй раз не добавляется', () => {
    expect(names('b')).toEqual(['Первый', 'Второй'])
  })
})

describe('валюты', () => {
  it('код занят — вторую такую не заводим', () => {
    expect(currencyDraftProblem(RUB, { code: 'rub', name: 'Рубль', decimals: 2 })).toBe('валюта RUB уже заведена')
  })

  it('код приводится к верхнему регистру, название чистится', () => {
    const made = createCurrency([], { code: ' usdt ', name: '  Тезер ', decimals: 4 })
    expect(made.code).toBe('USDT')
    expect(made.name).toBe('Тезер')
  })

  it('знаков больше восьми не бывает — дальше не хватит точности чисел', () => {
    expect(currencyDraftProblem([], { code: 'XXX', name: 'Что-то', decimals: 9 })).toContain('от 0 до 8')
  })

  it('без кода и без названия не заводится', () => {
    expect(currencyDraftProblem([], { code: '', name: 'Рубль', decimals: 2 })).toBe('у валюты нет кода')
    expect(currencyDraftProblem([], { code: 'RUB', name: ' ', decimals: 2 })).toBe('у валюты нет названия')
  })
})

describe('счета', () => {
  it('валюты нет в справочнике — счёт не заводится', () => {
    const problem = accountProblem({ accounts: [], currencies: RUB }, { name: 'Кошелёк', currency: 'BTC', kind: 'savings' })
    expect(problem).toBe('валюты BTC нет в справочнике')
  })

  it('двойник в архиве — вернуть, а не заводить второй', () => {
    const accounts = [account({ id: 'a', name: 'Наличные', archived: true })]
    const problem = accountProblem({ accounts, currencies: RUB }, { name: 'наличные', currency: 'RUB', kind: 'savings' })
    expect(problem).toContain('в архиве')
  })

  it('счёт истории не годится для загрузки выписок (Р-12)', () => {
    const accounts = [
      account({ id: 'a', name: 'Синий банк' }),
      account({ id: 'b', name: 'Таблица', ledgerOnly: true }),
      account({ id: 'c', name: 'Старый банк', archived: true }),
    ]
    expect(importableAccounts(accounts).map((each) => each.id)).toEqual(['a'])
  })

  it('правка счёта не выносит его из архива молча', () => {
    const was = account({ id: 'a', name: 'Старый банк', archived: true })
    const now = updateAccount(was, { name: 'Синий банк', currency: 'RUB', kind: 'savings' })
    expect(now.archived).toBe(true)
    expect(now.name).toBe('Синий банк')
    expect(now.id).toBe('a')
  })

  // Отметку пишет только импорт (Р-26): правка названия её не стирает.
  it('правка счёта сохраняет «выписка доведена по»', () => {
    const was = account({ id: 'a', name: 'Синий банк', loadedThrough: '2026-10-03' })
    const now = updateAccount(was, { name: 'Синий', currency: 'RUB', kind: 'savings' })
    expect(now.loadedThrough).toBe('2026-10-03')
  })

  it('пауза начинается с дня загруженной выписки и при пересохранении не сдвигается (Р-62)', () => {
    const was = account({ id: 'a', name: 'Синий банк', loadedThrough: '2026-10-03' })
    const paused = updateAccount(was, { name: 'Синий банк', currency: 'RUB', kind: 'savings', paused: true })
    expect(paused.pausedSince).toBe('2026-10-03')
    const again = updateAccount({ ...paused, loadedThrough: '2026-10-05' }, { name: 'Синий', currency: 'RUB', kind: 'savings', paused: true })
    expect(again.pausedSince).toBe('2026-10-03')
    const off = updateAccount(paused, { name: 'Синий банк', currency: 'RUB', kind: 'savings' })
    expect('pausedSince' in off).toBe(false)
  })

  it('на паузу не ставится счёт без выписки, счёт истории и архивный (Р-62)', () => {
    const draft = { name: 'Наличные', currency: 'RUB', kind: 'savings' as const, paused: true }
    expect(updateAccount(account({ id: 'a', name: 'Наличные' }), draft).pausedSince).toBeUndefined()
    const history = account({ id: 'b', name: 'Таблица', loadedThrough: '2025-12-31' })
    expect(updateAccount(history, { ...draft, ledgerOnly: true }).pausedSince).toBeUndefined()
    expect(canPause(account({ id: 'c', name: 'Старый', loadedThrough: '2026-01-31', archived: true }))).toBe(false)
    expect(canPause(account({ id: 'd', name: 'Синий', loadedThrough: '2026-10-03' }))).toBe(true)
  })

  it('ledgerOnly не пишется ложью: его либо нет, либо true', () => {
    const made = createAccount([], { name: 'Синий банк', currency: 'RUB', kind: 'savings' })
    expect('ledgerOnly' in made).toBe(false)
  })

  it('cash не пишется ложью: его либо нет, либо true (Р-63)', () => {
    const made = createAccount([], { name: 'Синий банк', currency: 'RUB', kind: 'savings', cash: false })
    expect('cash' in made).toBe(false)
    const cash = createAccount([], { name: 'Кошелёк', currency: 'RUB', kind: 'savings', cash: true })
    expect(cash.cash).toBe(true)
  })

  it('у счёта истории галочка «Наличные» не ставится (Р-63)', () => {
    const made = createAccount([], { name: 'Таблица', currency: 'RUB', kind: 'savings', ledgerOnly: true, cash: true })
    expect(made.ledgerOnly).toBe(true)
    expect('cash' in made).toBe(false)
  })

  it('правка названия галочку «Наличные» не стирает, снятие — стирает (Р-63)', () => {
    const was = account({ id: 'a', name: 'Кошелёк', cash: true })
    const renamed = updateAccount(was, { name: 'Кошелёк дома', currency: 'RUB', kind: 'savings', cash: true })
    expect(renamed.cash).toBe(true)
    expect(renamed.name).toBe('Кошелёк дома')
    const off = updateAccount(renamed, { name: 'Кошелёк дома', currency: 'RUB', kind: 'savings', cash: false })
    expect('cash' in off).toBe(false)
  })
})

describe('категории', () => {
  it('одноимённые в разных сторонах законны: «Подарки» бывают и расходом, и доходом', () => {
    const list = [category({ id: 'a', name: 'Подарки', side: 'expense' })]
    expect(categoryProblem(list, { name: 'Подарки', side: 'income' })).toBeNull()
    expect(categoryProblem(list, { name: 'подарки', side: 'expense' })).toContain('уже есть')
  })

  it('порядок считается внутри своей стороны', () => {
    const list = [
      category({ id: 'a', name: 'Еда', side: 'expense', order: 0 }),
      category({ id: 'b', name: 'Транспорт', side: 'expense', order: 1 }),
    ]
    expect(createCategory(list, { name: 'Зарплата', side: 'income' }).order).toBe(0)
    expect(createCategory(list, { name: 'Связь', side: 'expense' }).order).toBe(2)
  })

  it('в выбор идут только живые категории своей стороны', () => {
    const list = [
      category({ id: 'a', name: 'Еда', side: 'expense' }),
      category({ id: 'b', name: 'Зарплата', side: 'income' }),
      category({ id: 'c', name: 'Старое', side: 'expense', archived: true }),
    ]
    expect(activeCategories(list, 'expense').map((each) => each.id)).toEqual(['a'])
    expect(activeCategories(list, 'income').map((each) => each.id)).toEqual(['b'])
  })

  it('перенос категории в другую сторону сохраняет id: история к ней привязана', () => {
    const was = category({ id: 'a', name: 'Подарки', side: 'expense' })
    const now = updateCategory(was, { name: 'Подарки', side: 'income' })
    expect(now.id).toBe('a')
    expect(now.side).toBe('income')
  })
})

/** Что с записью, которую дал `*ToWrite`: в тестах отказ — провал. */
function written<T>(made: { record: T } | { problem: string }): T {
  if ('problem' in made) throw new Error(made.problem)
  return made.record
}

// Второй быстрый тап видит в свежем чтении базы запись первого (Р-60):
// двойника он не заводит, а говорит, что такое уже есть.
describe('двойной тап: справочники по свежему чтению базы', () => {
  it('категория: второй тап — «уже есть», а не вторая запись', () => {
    const draft = { name: 'Связь', side: 'expense' as const }
    const first = written(categoryToWrite([], draft))
    expect(first.name).toBe('Связь')
    expect(categoryToWrite([first], draft)).toEqual({ problem: 'категория «Связь» уже есть' })
  })

  it('категория: переименование сохраняет id и с собой не сравнивается', () => {
    const was = category({ id: 'a', name: 'Связь' })
    expect(written(categoryToWrite([was], { name: 'Связь', side: 'expense' }, was)).id).toBe('a')
    expect(written(categoryToWrite([was], { name: 'Телефон', side: 'expense' }, was))).toMatchObject({ id: 'a', name: 'Телефон' })
  })

  it('валюта: второй тап — «уже заведена»', () => {
    const draft = { code: 'usd', name: 'Доллар', decimals: 2 }
    const first = written(currencyToWrite(RUB, draft))
    expect(first.code).toBe('USD')
    expect(currencyToWrite([...RUB, first], draft)).toEqual({ problem: 'валюта USD уже заведена' })
  })

  it('счёт: второй тап — «уже есть»; правка пишет тот же id', () => {
    const draft = { name: 'Синий банк', currency: 'RUB', kind: 'savings' as const }
    const first = written(accountToWrite({ accounts: [], currencies: RUB }, draft, null))
    expect(accountToWrite({ accounts: [first], currencies: RUB }, draft, null)).toEqual({ problem: 'счёт «Синий банк» уже есть' })
    const edited = written(accountToWrite({ accounts: [first], currencies: RUB }, { ...draft, kind: 'investment' }, first))
    expect(edited).toMatchObject({ id: first.id, kind: 'investment' })
  })
})

describe('единица показа — словами человека', () => {
  it('«в одном BTC — 1000 mBTC» даёт множитель в сатоши', () => {
    expect(unitFromPerMajor(8, 'mBTC', 1000)).toEqual({ unit: { name: 'mBTC', factor: 100000 } })
  })

  it('без имени единицы нет — и это не ошибка', () => {
    expect(unitFromPerMajor(8, '  ', 1000)).toEqual({ unit: null })
  })

  it('единица мельче минимальной или делящая её не нацело — отказ', () => {
    expect(unitFromPerMajor(2, 'мкр', 1000)).toHaveProperty('problem')
    expect(unitFromPerMajor(8, 'треть', 3)).toHaveProperty('problem')
    expect(unitFromPerMajor(8, 'mBTC', 0)).toHaveProperty('problem')
  })

  it('обратно в поле формы: у mBTC — 1000, без единицы — пусто', () => {
    const btc: Currency = { id: 'b', updatedAt: '', code: 'BTC', name: 'Биткойн', decimals: 8, unit: { name: 'mBTC', factor: 100000 }, order: 0 }
    expect(perMajorOf(btc)).toBe(1000)
    expect(perMajorOf({ ...btc, unit: undefined })).toBeNull()
  })
})
