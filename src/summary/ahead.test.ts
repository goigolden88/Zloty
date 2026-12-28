import { describe, expect, it } from 'vitest'
import type { Ahead } from '../shared/core/ahead.ts'
import { buildSummary, checkSummary } from '../shared/core/summary.ts'
import type { Category, Entry, Note, Person, Recurring } from '../app/model.ts'
import { MONTHLY_KEY } from './ahead.ts'
import { summary, type SliceData } from './slice.ts'

/** Шаблоны, люди и суммы выдуманы: код публичный (CLAUDE.md, «Личные данные»). */
const AT = '2026-09-20T10:00:00.000Z'
const DAY = '2026-09-25'
const LINK = '/entries'

const HOME: Category = { id: 'home', updatedAt: AT, name: 'Дом', side: 'expense', order: 0 }
const HEALTH: Category = { id: 'health', updatedAt: AT, name: 'Здоровье', side: 'expense', order: 1 }

function template(id: string, name: string, months: number, from: string, fields: Partial<Recurring> = {}): Recurring {
  return {
    id,
    updatedAt: AT,
    name,
    categoryId: HOME.id,
    expected: { amount: 1234500, currency: 'RUB' },
    every: { months },
    from,
    order: 0,
    ...fields,
  }
}

/** Платёж, отмеченный шаблоном за месяц. */
function paid(recurringId: string, month: string, fields: Partial<Entry> = {}): Entry {
  return {
    id: `${recurringId}-${month}`,
    updatedAt: AT,
    kind: 'expense',
    accountId: 'blue',
    money: { amount: 1234500, currency: 'RUB' },
    date: `${month}-10`,
    categoryId: HOME.id,
    recurringId,
    for: month,
    ...fields,
  }
}

function person(name: string, fields: Partial<Person> = {}): Person {
  return { id: name, updatedAt: AT, name, ...fields }
}

/** Планы — как их увидит сосед: через сборку и проверку ядра, где кривой план пропал бы молча. */
function plans(over: Partial<SliceData>, day = DAY): Ahead[] {
  const data: SliceData = {
    accounts: [],
    categories: [HOME, HEALTH],
    recurring: [],
    entries: [],
    balances: [],
    people: [],
    notes: [],
    ...over,
  }
  const { ahead } = checkSummary(buildSummary(summary(data, day), data, day))
  if (!ahead) throw new Error('раздела ahead нет')
  return ahead.items
}

function names(over: Partial<SliceData>): string[] {
  return plans(over).map((each) => each.name)
}

describe('регулярные вперёд — реже раза в месяц', () => {
  it('раз в год — своей строкой, ближайшим своим месяцем', () => {
    expect(plans({ recurring: [template('ins', 'Страховка', 12, '2026-03')] })).toEqual([
      { key: 'recurring.ins', name: 'Страховка', when: '2027-03', link: LINK },
    ])
  })

  it('раз в три месяца — одной строкой: нынешний месяц, а внесена — следующий её', () => {
    const recurring = [template('water', 'Вода', 3, '2026-06')]
    expect(plans({ recurring }).map((each) => each.when)).toEqual(['2026-09'])
    expect(plans({ recurring, entries: [paid('water', '2026-09')] }).map((each) => each.when)).toEqual(['2026-12'])
  })

  it('внесена вперёд — ждёт следующего своего месяца; удалённая запись не в счёт', () => {
    const recurring = [template('water', 'Вода', 3, '2026-06')]
    const ahead = [paid('water', '2026-09'), paid('water', '2026-12', { date: '2026-09-12' })]
    expect(plans({ recurring, entries: ahead }).map((each) => each.when)).toEqual(['2027-03'])
    const gone = [paid('water', '2026-09', { deleted: true })]
    expect(plans({ recurring, entries: gone }).map((each) => each.when)).toEqual(['2026-09'])
  })

  it('шестой месяц — ещё идёт, за ним — нет', () => {
    const recurring = [template('near', 'Взнос', 12, '2026-03'), template('far', 'Членство', 12, '2026-04')]
    expect(names({ recurring })).toEqual(['Взнос'])
  })

  it('заведена на будущее — первым своим месяцем', () => {
    expect(plans({ recurring: [template('new', 'Взнос', 6, '2026-11')] }).map((each) => each.when)).toEqual(['2026-11'])
  })

  it('«до» прошло, удалён, кривой шаг — не идут', () => {
    const recurring = [
      template('closed', 'Закрытая', 3, '2026-03', { to: '2026-08' }),
      template('last', 'Последняя', 3, '2026-06', { to: '2026-11' }),
      template('deleted', 'Удалённая', 3, '2026-06', { deleted: true }),
      template('zero', 'Нулевая', 0, '2026-06'),
      template('half', 'Дробная', 1.5, '2026-06'),
    ]
    expect(names({ recurring })).toEqual(['Последняя'])
    // Последний её месяц внесён, а следующий уже за «до».
    expect(names({ recurring, entries: [paid('last', '2026-09')] })).toEqual([])
  })

  it('конец года: из декабря — в январь', () => {
    const recurring = [template('tax', 'Взнос', 12, '2026-01'), template('net', 'Интернет', 1, '2026-01')]
    expect(plans({ recurring, entries: [paid('net', '2026-12')] }, '2026-12-31')).toEqual([
      { key: MONTHLY_KEY, name: 'Ежемесячные: 1', when: '2027-01', link: LINK },
      { key: 'recurring.tax', name: 'Взнос', when: '2027-01', link: LINK },
    ])
  })
})

describe('регулярные вперёд — ежемесячные одной строкой', () => {
  const recurring = [
    template('net', 'Интернет', 1, '2026-01'),
    template('phone', 'Связь', 1, '2026-01'),
    template('rent', 'Аренда', 1, '2026-01'),
  ]

  function monthly(entries: Entry[], list = recurring): Ahead[] {
    return plans({ recurring: list, entries })
  }

  it('ни одной не внесено — все, нынешним месяцем', () => {
    expect(monthly([])).toEqual([{ key: MONTHLY_KEY, name: 'Ежемесячные: 3', when: '2026-09', link: LINK }])
  })

  it('часть внесена — сколько ещё ждут', () => {
    expect(monthly([paid('net', '2026-09')])).toEqual([
      { key: MONTHLY_KEY, name: 'Ежемесячные: 2', when: '2026-09', link: LINK },
    ])
  })

  it('внесены все — следующий месяц и сколько ждут там', () => {
    const entries = recurring.map((each) => paid(each.id, '2026-09'))
    const ending = recurring.map((each) => (each.id === 'rent' ? { ...each, to: '2026-09' } : each))
    expect(monthly(entries)).toEqual([{ key: MONTHLY_KEY, name: 'Ежемесячные: 3', when: '2026-10', link: LINK }])
    expect(monthly(entries, ending)).toEqual([
      { key: MONTHLY_KEY, name: 'Ежемесячные: 2', when: '2026-10', link: LINK },
    ])
  })
})

describe('регулярные вперёд — месяц отмечен «не учитываю» (Р-108)', () => {
  const off = (month: string, fields: Partial<Note> = {}): Note => ({
    id: `off-${month}`,
    updatedAt: AT,
    about: 'month',
    date: `${month}-01`,
    text: 'выписок не будет',
    ...fields,
  })
  const recurring = [template('water', 'Вода', 3, '2026-06'), template('net', 'Интернет', 1, '2026-01')]
  const months = (notes: Note[]) => plans({ recurring, notes }).map(({ key, when }) => `${key} ${when}`)

  it('из отмеченного месяца не идёт ничего — каждую называет следующий её месяц', () => {
    expect(months([])).toEqual([`${MONTHLY_KEY} 2026-09`, 'recurring.water 2026-09'])
    expect(months([off('2026-09')])).toEqual([`${MONTHLY_KEY} 2026-10`, 'recurring.water 2026-12'])
  })

  it('отмечены два подряд — оба мимо; отметка снята — как раньше', () => {
    expect(months([off('2026-09'), off('2026-10')])).toEqual([`${MONTHLY_KEY} 2026-11`, 'recurring.water 2026-12'])
    expect(months([off('2026-09', { deleted: true })])).toEqual(months([]))
  })
})

describe('регулярные вперёд — чего сосед не узнает', () => {
  it('здоровье — ни по названию, ни по категории, ни счётом', () => {
    const recurring = [
      template('dentist', 'Стоматолог', 6, '2026-10'),
      template('dms', 'Страховка', 12, '2026-10', { categoryId: HEALTH.id }),
      template('pills', 'Витамины', 1, '2026-01'),
      template('car', 'Страховка машины', 12, '2026-10'),
      template('net', 'Интернет', 1, '2026-01'),
    ]
    expect(names({ recurring })).toEqual(['Ежемесячные: 1', 'Страховка машины'])
  })

  /** Уходит ли название, когда в «Долгах» есть этот человек. */
  function goes(name: string, who: Person): boolean {
    return names({ recurring: [template('t', name, 3, '2026-09')], people: [who] }).length > 0
  }

  it('имя человека — как есть и в падеже, без регистра и «ё»', () => {
    for (const name of ['Петя', 'Тариф Пети', 'Кружок с Петей', 'связь ПЕТЕ', 'Кружок (Петю)']) {
      expect(goes(name, person('Петя')), name).toBe(false)
    }
    expect(goes('Тариф Алены', person('Алёна'))).toBe(false)
    expect(goes('Тариф Алёны', person('Алена'))).toBe(false)
    expect(goes('Секция с Иваном', person('Иван'))).toBe(false)
  })

  it('имена на «й» и «ь» — тоже в падеже', () => {
    expect(goes('Тариф Сергея', person('Сергей'))).toBe(false)
    expect(goes('Тариф Игоря', person('Игорь'))).toBe(false)
  })

  it('имя из нескольких слов узнаётся каждым', () => {
    expect(goes('Тариф Пети', person('Петя Иванов'))).toBe(false)
    expect(goes('Аренда у Иванова', person('Петя Иванов'))).toBe(false)
  })

  it('похожее слово — идёт', () => {
    expect(goes('Яндекс', person('Яна'))).toBe(true)
    expect(goes('Тариф Яны', person('Яна'))).toBe(false)
    expect(goes('Мойка машины', person('Маша'))).toBe(true)
    expect(goes('Вода и свет', person('Ия'))).toBe(true)
  })

  it('человек в архиве — тоже человек, а «я» — нет', () => {
    expect(goes('Тариф Пети', person('Петя', { archived: true }))).toBe(false)
    expect(goes('Тариф Пети', person('Петя', { self: true }))).toBe(true)
  })

  it('ежемесячная с именем не идёт и счётом', () => {
    const recurring = [template('phone', 'Тариф Пети', 1, '2026-01'), template('net', 'Интернет', 1, '2026-01')]
    expect(names({ recurring, people: [person('Петя')] })).toEqual(['Ежемесячные: 1'])
  })

  it('сумм нет — ни ожидаемой, ни внесённой, ни валюты', () => {
    const recurring = [template('ins', 'Страховка', 3, '2026-06'), template('net', 'Интернет', 1, '2026-01')]
    const items = plans({ recurring, entries: [paid('ins', '2026-09')] })
    expect(items).toHaveLength(2)
    for (const item of items) expect(Object.keys(item).sort()).toEqual(['key', 'link', 'name', 'when'])
    expect(JSON.stringify(items)).not.toMatch(/12345|RUB|₽/)
  })
})
