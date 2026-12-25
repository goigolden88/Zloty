import { describe, expect, it } from 'vitest'
import { entryDateQuestion, periodDateQuestion, snapshotDateQuestion } from './odd-date.ts'

const TODAY = '2026-12-25'

describe('о какой дате спрашивать (Р-99)', () => {
  it.each([
    ['сегодня', '2026-12-25', false, false],
    ['вчера', '2026-12-24', false, false],
    ['давно, но в этом веке', '2000-01-01', false, false],
    ['завтра', '2026-12-26', true, false],
    ['следующий месяц', '2027-01-25', true, false],
    ['ровно год вперёд', '2027-12-25', true, false],
    ['год и день вперёд', '2027-12-26', true, true],
    ['2062', '2062-12-24', true, true],
    ['1999', '1999-12-31', true, true],
    ['1026', '1026-12-24', true, true],
    ['год двумя цифрами', '0026-12-24', true, true],
    ['дата не заполнена', '', false, false],
  ])('%s', (_name, day, snapshot, entry) => {
    expect(snapshotDateQuestion(day, TODAY) !== null).toBe(snapshot)
    expect(entryDateQuestion(day, TODAY) !== null).toBe(entry)
  })

  it('29 февраля: через год — по 28-е включительно и не дальше', () => {
    expect(entryDateQuestion('2029-02-28', '2028-02-29')).toBeNull()
    expect(entryDateQuestion('2029-03-01', '2028-02-29')).not.toBeNull()
  })

  it('вопрос называет дату и что будет', () => {
    expect(snapshotDateQuestion('2062-12-24', TODAY)?.text).toContain('«Капитал» будет открываться на 24.12.2062')
    expect(entryDateQuestion('2062-12-24', TODAY)?.text).toContain('декабрь 2062')
    expect(snapshotDateQuestion('1026-12-24', TODAY)?.text).toContain('24.12.1026: это раньше 2000 года')
  })

  it('записать можно любую читаемую дату; год двумя цифрами — нет', () => {
    for (const ask of [snapshotDateQuestion, entryDateQuestion]) {
      expect(ask('2062-12-24', TODAY)?.writable).toBe(true)
      expect(ask('1026-12-24', TODAY)?.writable).toBe(true)
      expect(ask('0026-12-24', TODAY)).toMatchObject({ writable: false, text: expect.stringContaining('24.12.0026') })
    }
  })
})

describe('о каком периоде итога спрашивать (Р-101)', () => {
  it.each([
    ['обычный месяц', '2026-12-01', '2026-12-31'],
    ['история прежней таблицы', '2000-01-01', '2000-01-31'],
    ['конец ровно через год', '2026-12-01', '2027-12-25'],
    ['начало не заполнено', '', '2062-12-31'],
    ['конец не заполнен', '1999-12-01', ''],
  ])('%s — без вопроса', (_name, from, to) => {
    expect(periodDateQuestion(from, to, TODAY)).toBeNull()
  })

  it('начало раньше порога — вопрос о начале', () => {
    expect(periodDateQuestion('1026-12-01', '2026-12-31', TODAY)).toEqual({
      text: 'Период итога начинается 01.12.1026: это раньше 2000 года, похоже на опечатку.',
      writable: true,
      field: 'from',
    })
  })

  it('конец больше чем на год вперёд — вопрос о конце', () => {
    expect(periodDateQuestion('2026-12-01', '2027-12-26', TODAY)?.field).toBe('to')
    expect(periodDateQuestion('2026-12-01', '2062-12-31', TODAY)).toEqual({
      text: 'Период итога кончается 31.12.2062, это больше чем на год вперёд. Итог ляжет на каждый месяц периода, по декабрь 2062.',
      writable: true,
      field: 'to',
    })
  })

  it('необычны обе даты — названы обе: запишутся они разом', () => {
    const both = periodDateQuestion('1999-12-01', '2062-12-31', TODAY)
    expect(both).toMatchObject({ writable: true, field: 'from' })
    expect(both?.text).toContain('01.12.1999')
    expect(both?.text).toContain('31.12.2062')
  })

  it('год двумя цифрами — отказ, какой бы ни был конец', () => {
    for (const to of ['0026-12-31', '2026-12-31', '2062-12-31']) {
      expect(periodDateQuestion('0026-12-01', to, TODAY)).toMatchObject({
        writable: false,
        field: 'from',
        text: expect.stringContaining('01.12.0026. Такого года приложение не читает'),
      })
    }
  })
})
