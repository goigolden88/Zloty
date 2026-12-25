import { describe, expect, it } from 'vitest'
import { entryDateQuestion, snapshotDateQuestion } from './odd-date.ts'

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
