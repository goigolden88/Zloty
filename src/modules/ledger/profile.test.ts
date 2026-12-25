import { describe, expect, it } from 'vitest'
import type { Currency, Profile } from '../../app/model.ts'
import {
  baseCurrencyOf,
  extraProfiles,
  goalShown,
  mergeProfile,
  profileProblem,
  profileToWrite,
  profileWrites,
  readProfile,
  saveProfile,
} from './profile.ts'

const CURRENCIES = [{ code: 'RUB' }, { code: 'USD' }, { code: 'EUR', deleted: true }]

function profile(fields: Partial<Profile> & { id: string; updatedAt: string }): Profile {
  return { baseCurrency: 'RUB', ...fields }
}

describe('одна запись настроек', () => {
  it('нет записи — нет и догадки: null, а не выдуманный рубль', () => {
    expect(readProfile([])).toBeNull()
    expect(readProfile([profile({ id: 'a', updatedAt: '2026-09-01T00:00:00.000Z', deleted: true })])).toBeNull()
  })

  it('записей две — побеждает поздняя, тем же правилом, что у синхронизации', () => {
    const list = [
      profile({ id: 'a', updatedAt: '2026-09-01T00:00:00.000Z', baseCurrency: 'USD' }),
      profile({ id: 'b', updatedAt: '2026-09-20T00:00:00.000Z', baseCurrency: 'RUB' }),
    ]
    expect(readProfile(list)?.id).toBe('b')
    expect(extraProfiles(list).map((each) => each.id)).toEqual(['a'])
  })

  it('запись одна — убирать нечего', () => {
    expect(extraProfiles([profile({ id: 'a', updatedAt: '2026-09-01T00:00:00.000Z' })])).toEqual([])
  })

  it('правка не заводит вторую запись', () => {
    const was = profile({ id: 'a', updatedAt: '2026-09-01T00:00:00.000Z' })
    expect(saveProfile(was, { baseCurrency: 'USD' }).id).toBe('a')
  })
})

describe('в какой валюте считать итоги', () => {
  const AT = '2026-09-20T10:00:00.000Z'

  function currency(code: string, deleted?: true): Currency {
    return { id: `c-${code}`, updatedAt: AT, code, name: code, decimals: 2, order: 0, ...(deleted ? { deleted } : {}) }
  }

  it('настройки задают валюту прямо', () => {
    const chosen = profile({ id: 'a', updatedAt: AT, baseCurrency: 'USD' })
    expect(baseCurrencyOf(chosen, [currency('RUB'), currency('USD')])).toEqual({ code: 'USD', from: 'profile' })
  })

  it('настроек нет, а валюта одна — считаем в ней: выбирать не из чего', () => {
    expect(baseCurrencyOf(null, [currency('RUB')])).toEqual({ code: 'RUB', from: 'only' })
  })

  it('настроек нет, а валют несколько — первая заведённая, по порядку справочника (Р-41)', () => {
    const usd = { ...currency('USD'), order: 0 }
    const rub = { ...currency('RUB'), order: 1 }
    expect(baseCurrencyOf(null, [rub, usd])).toEqual({ code: 'USD', from: 'first' })
    expect(baseCurrencyOf(null, [{ ...rub, order: 0 }, { ...usd, order: 1 }])).toEqual({ code: 'RUB', from: 'first' })
  })

  it('валют нет вовсе — считать не в чем', () => {
    expect(baseCurrencyOf(null, [])).toEqual({ pick: [] })
  })

  it('удалённая валюта единственной не считается', () => {
    expect(baseCurrencyOf(null, [currency('RUB'), currency('USD', true)])).toEqual({ code: 'RUB', from: 'only' })
  })

  it('валюта настроек пропала из справочника — по ней считать нельзя', () => {
    const gone = profile({ id: 'a', updatedAt: AT, baseCurrency: 'EUR' })
    expect(baseCurrencyOf(gone, [currency('RUB')])).toEqual({ code: 'RUB', from: 'only' })
    expect(baseCurrencyOf(gone, [currency('RUB'), { ...currency('USD'), order: 1 }])).toEqual({ code: 'RUB', from: 'first' })
  })
})

describe('лишние записи настроек уходят надгробиями', () => {
  it('одна запись — писать только её', () => {
    const was = profile({ id: 'a', updatedAt: '2026-09-01T00:00:00.000Z' })
    const { records } = profileWrites([was], was, { baseCurrency: 'USD' })
    expect(records).toHaveLength(1)
    expect(records[0]?.deleted).toBeUndefined()
  })

  it('две записи с двух устройств — вторая уходит надгробием', () => {
    const mine = profile({ id: 'a', updatedAt: '2026-09-01T00:00:00.000Z' })
    const theirs = profile({ id: 'b', updatedAt: '2026-09-02T00:00:00.000Z', baseCurrency: 'USD' })
    const { saved, records } = profileWrites([mine, theirs], mine, { baseCurrency: 'RUB' })
    expect(saved.id).toBe('a')
    expect(records).toHaveLength(2)
    expect(records[1]).toMatchObject({ id: 'b', deleted: true })
  })

  it('надгробие второй раз не ставится', () => {
    const mine = profile({ id: 'a', updatedAt: '2026-09-01T00:00:00.000Z' })
    const gone = profile({ id: 'b', updatedAt: '2026-09-02T00:00:00.000Z', deleted: true })
    expect(profileWrites([mine, gone], mine, { baseCurrency: 'RUB' }).records).toHaveLength(1)
  })

  it('первой записи ещё нет — пишется только она', () => {
    expect(profileWrites([], null, { baseCurrency: 'RUB' }).records).toHaveLength(1)
  })
})

describe('проверка настроек', () => {
  it('валюта обязательна и обязана быть в справочнике', () => {
    expect(profileProblem({ baseCurrency: '' }, CURRENCIES)).toContain('не выбрана валюта')
    expect(profileProblem({ baseCurrency: 'BTC' }, CURRENCIES)).toBe('валюты BTC нет в справочнике')
  })

  it('удалённая валюта справочником не считается', () => {
    expect(profileProblem({ baseCurrency: 'EUR' }, CURRENCIES)).toBe('валюты EUR нет в справочнике')
  })

  it('вторая валюта не совпадает с основной', () => {
    expect(profileProblem({ baseCurrency: 'RUB', showCurrency: 'RUB' }, CURRENCIES)).toContain('совпадает')
    expect(profileProblem({ baseCurrency: 'RUB', showCurrency: 'USD' }, CURRENCIES)).toBeNull()
  })

  it('цель — доля, а не проценты: 20 вместо 0,2 не проходит', () => {
    expect(profileProblem({ baseCurrency: 'RUB', savingsGoal: 0.2 }, CURRENCIES)).toBeNull()
    expect(profileProblem({ baseCurrency: 'RUB', savingsGoal: 20 }, CURRENCIES)).toContain('доля дохода')
    expect(profileProblem({ baseCurrency: 'RUB', savingsGoal: 1 }, CURRENCIES)).not.toBeNull()
    expect(profileProblem({ baseCurrency: 'RUB', savingsGoal: 0 }, CURRENCIES)).toBeNull()
  })
})

describe('тронутое — поверх записи (Р-100)', () => {
  const live = profile({ id: 'a', updatedAt: '2026-09-20T00:00:00.000Z', baseCurrency: 'USD', savingsGoal: 0.07 })

  const written = (list: Profile[], edit: Parameters<typeof profileToWrite>[2]) => {
    const made = profileToWrite(list, CURRENCIES, edit)
    if ('problem' in made) throw new Error(made.problem)
    return made.records
  }

  it('тронута одна цель — валюты те, что в записи сейчас', () => {
    expect(mergeProfile({ ...live, showCurrency: 'RUB' }, { savingsGoal: 0.2 })).toEqual({ baseCurrency: 'USD', showCurrency: 'RUB', savingsGoal: 0.2 })
    expect(written([live], { savingsGoal: 0.2 })).toMatchObject([{ id: 'a', baseCurrency: 'USD', savingsGoal: 0.2 }])
  })

  it('тронута одна валюта — цель прежняя, ровно как записана', () => {
    expect(written([{ ...live, savingsGoal: 0.07000000000000001 }], { baseCurrency: 'RUB' })).toMatchObject([
      { baseCurrency: 'RUB', savingsGoal: 0.07000000000000001 },
    ])
  })

  it('тронуто всё — записано вписанное; убранное из записи уходит', () => {
    const all = { baseCurrency: 'RUB', showCurrency: 'USD', savingsGoal: 0.125 }
    expect(mergeProfile(live, all)).toEqual(all)
    expect(mergeProfile({ ...live, showCurrency: 'RUB' }, { showCurrency: '', savingsGoal: null })).toEqual({ baseCurrency: 'USD' })
  })

  it('не тронуто ничего — не пишется ничего; настроек ещё нет — просит валюту', () => {
    expect(mergeProfile(live, {})).toEqual({ baseCurrency: 'USD', savingsGoal: 0.07 })
    expect(written([live], {})).toEqual([])
    expect(profileToWrite([], CURRENCIES, {})).toEqual({ problem: expect.stringContaining('не выбрана валюта') })
  })

  it('записей две — правится поздняя из базы, другая уходит надгробием', () => {
    const old = profile({ id: 'b', updatedAt: '2026-09-01T00:00:00.000Z' })
    expect(written([old, live], { savingsGoal: 0.1 })).toMatchObject([
      { id: 'a', baseCurrency: 'USD', savingsGoal: 0.1 },
      { id: 'b', deleted: true },
    ])
  })

  it('валюты разошлись с тем, что записано сейчас, — отказ, а не пара одинаковых', () => {
    expect(profileToWrite([live], CURRENCIES, { showCurrency: 'USD' })).toEqual({ problem: expect.stringContaining('совпадает') })
  })
})

describe('цель в поле', () => {
  it('без хвоста счёта: 7, а не 7.000000000000001; дробная — дробная, нет цели — пусто', () => {
    expect([0.07, 7 / 100, 0.125, 0.29, 0.2, 0].map(goalShown)).toEqual(['7', '7', '12,5', '29', '20', '0'])
    expect(goalShown(undefined)).toBe('')
  })
})

describe('запись настроек', () => {
  it('пустые поля не пишутся вовсе, а не пишутся пустыми', () => {
    const saved = saveProfile(null, { baseCurrency: 'RUB' })
    expect(Object.keys(saved).sort()).toEqual(['baseCurrency', 'id', 'updatedAt'])
  })

  it('старая запись с днём начала месяца читается, а сохранение её число не несёт (Р-78)', () => {
    const old = profile({ id: 'a', updatedAt: '2026-09-01T00:00:00.000Z', showCurrency: 'USD', savingsGoal: 0.2, periodStartDay: 10 })
    const read = readProfile([old])
    expect(read).toMatchObject({ id: 'a', baseCurrency: 'RUB', showCurrency: 'USD', savingsGoal: 0.2 })

    // Черновик — вся прежняя запись, вместе с числом: оно обязано потеряться здесь.
    const { saved, records } = profileWrites([old], read, { ...old })
    expect(records).toHaveLength(1)
    expect(saved).toMatchObject({ id: 'a', baseCurrency: 'RUB', showCurrency: 'USD', savingsGoal: 0.2 })
    expect('periodStartDay' in saved).toBe(false)
  })
})
