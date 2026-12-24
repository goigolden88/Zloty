import { describe, expect, it } from 'vitest'
import type { Account, Category, Entry, Recurring } from '../../app/model.ts'
import {
  callsOn,
  missingMonth,
  MONTH_RING_DAYS,
  monthHasEntries,
  monthNotice,
  monthRecords,
  RECURRING_FROM_DAY,
  RECURRING_RING_DAYS,
  recurringNotice,
  REMIND_FROM_DAY,
  ringDaysText,
  waitingRecurring,
} from './remind.ts'
import type { RecurringData } from './recurring.ts'

/** Суммы и названия выдуманы: код публичный (CLAUDE.md, «Личные данные»). */
const AT = '2026-09-20T10:00:00.000Z'

const BANK: Account = { id: 'acc', updatedAt: AT, name: 'Синий банк', currency: 'RUB', kind: 'savings', order: 0 }
const LINK: Category = { id: 'cat', updatedAt: AT, name: 'Связь', side: 'expense', order: 0 }

function entry(fields: Partial<Entry> = {}): Entry {
  return {
    id: 'e',
    updatedAt: AT,
    kind: 'expense',
    accountId: BANK.id,
    money: { amount: 1000, currency: 'RUB' },
    date: '2026-08-10',
    ...fields,
  }
}

function template(fields: Partial<Recurring> = {}): Recurring {
  return {
    id: 'r',
    updatedAt: AT,
    name: 'Связь',
    categoryId: LINK.id,
    accountId: BANK.id,
    expected: { amount: 60000, currency: 'RUB' },
    every: { months: 1 },
    from: '2026-01',
    order: 0,
    ...fields,
  }
}

function data(over: Partial<RecurringData> = {}): RecurringData {
  return { recurring: [template()], categories: [LINK], accounts: [BANK], entries: [], ...over }
}

describe('«пора внести месяц»', () => {
  it('молчит, пока прошлый месяц внесён', () => {
    expect(monthNotice([entry()], '2026-09-20')).toBeNull()
  })

  it('говорит, когда за прошлый месяц нет ни одной записи', () => {
    const onlyThis = [entry({ date: '2026-09-05' })]
    expect(monthNotice(onlyThis, '2026-09-20')?.body).toContain('август')
  })

  it('молчит первого и второго числа: выписка ещё не готова', () => {
    const onlyThis = [entry({ date: '2026-09-05' })]
    expect(monthNotice(onlyThis, '2026-09-01')).toBeNull()
    expect(monthNotice(onlyThis, `2026-09-0${REMIND_FROM_DAY}`)).not.toBeNull()
  })

  it('молчит на пустой базе: новому человеку показывают приветствие', () => {
    expect(monthNotice([], '2026-09-20')).toBeNull()
    expect(monthNotice([entry({ deleted: true })], '2026-09-20')).toBeNull()
  })

  it('итог периода закрывает месяц, который он накрывает', () => {
    const total = [entry({ date: undefined, period: { from: '2026-07-20', to: '2026-09-05' } })]
    expect(monthHasEntries(total, '2026-08')).toBe(true)
    expect(monthNotice(total, '2026-09-20')).toBeNull()
  })

  it('через новый год месяц считается верно', () => {
    const onlyJanuary = [entry({ date: '2027-01-05' })]
    expect(monthNotice(onlyJanuary, '2027-01-20')?.body).toContain('декабрь')
  })
})

describe('«регулярные не внесены»', () => {
  it('говорит про те, которых ещё нет', () => {
    const notice = recurringNotice(data(), '2026-09-20')
    expect(notice?.title).toContain('Регулярная')
    expect(notice?.body).toContain('Связь')
  })

  it('молчит, когда всё внесено', () => {
    const paid = entry({ date: '2026-09-05', recurringId: 'r' })
    expect(recurringNotice(data({ entries: [paid] }), '2026-09-20')).toBeNull()
  })

  it('молчит в начале месяца: платить ещё рано', () => {
    expect(recurringNotice(data(), '2026-09-05')).toBeNull()
    expect(recurringNotice(data(), `2026-09-${RECURRING_FROM_DAY}`)).not.toBeNull()
  })

  it('молчит, когда регулярных нет вовсе', () => {
    expect(recurringNotice(data({ recurring: [] }), '2026-09-20')).toBeNull()
  })

  it('несколько невнесённых — заголовок во множественном числе, и все названы', () => {
    const two = [template(), template({ id: 'r2', name: 'Интернет', order: 1 })]
    const notice = recurringNotice(data({ recurring: two }), '2026-09-20')
    expect(notice?.title).toBe('Регулярные не внесены')
    expect(notice?.body).toContain('Связь, Интернет')
  })
})

describe('реже — когда напоминает звонок (Р-77)', () => {
  it('без звонка — каждый день, со звонком — только в свои числа', () => {
    for (const day of ['2026-09-03', '2026-09-04', '2026-09-21']) expect(callsOn(day, false, MONTH_RING_DAYS)).toBe(true)
    expect(callsOn('2026-09-03', true, MONTH_RING_DAYS)).toBe(true)
    expect(callsOn('2026-09-04', true, MONTH_RING_DAYS)).toBe(false)
    expect(callsOn('2026-09-03', true, RECURRING_RING_DAYS)).toBe(false)
  })

  it('числа словами', () => {
    expect(ringDaysText(MONTH_RING_DAYS)).toBe('3‑го, 10‑го и 20‑го')
    expect(ringDaysText(RECURRING_RING_DAYS)).toBe('10‑го и 20‑го')
  })
})

describe('правила напоминаний — общие со срезом итогов (Р-50)', () => {
  it('записи месяца: операции по дате, итоги — накрывающие месяц; удалённые не считаются', () => {
    const entries = [
      entry({ id: 'a', date: '2026-08-10' }),
      entry({ id: 'b', date: '2026-08-31' }),
      entry({ id: 'c', date: '2026-08-12', deleted: true }),
      entry({ id: 'd', date: undefined, period: { from: '2026-07-20', to: '2026-08-05' } }),
      entry({ id: 'e', date: '2026-09-01' }),
    ]
    expect(monthRecords(entries, '2026-08')).toEqual({ operations: 2, totals: 1 })
    expect(monthRecords(entries, '2026-10')).toEqual({ operations: 0, totals: 0 })
  })

  it('за какой месяц звать — тот же ответ, что у текста напоминания', () => {
    const entries = [entry({ date: '2026-07-10' })]
    const day = `2026-09-0${REMIND_FROM_DAY}`
    expect(missingMonth(entries, day)).toBe('2026-08')
    expect(monthNotice(entries, day)).not.toBeNull()
    expect(missingMonth(entries, `2026-09-0${REMIND_FROM_DAY - 1}`)).toBeNull()
    expect(missingMonth([], day)).toBeNull()
  })

  it('регулярные ждут — с того же числа, что и напоминание', () => {
    expect(waitingRecurring(data(), `2026-09-${RECURRING_FROM_DAY}`)).toHaveLength(1)
    expect(waitingRecurring(data(), `2026-09-0${RECURRING_FROM_DAY - 1}`)).toEqual([])
  })
})
