import { describe, expect, it } from 'vitest'
import type { Note } from '../../app/model.ts'
import {
  canMarkOff,
  monthOff,
  OFF_REASON,
  offDeletedTitle,
  offMonths,
  offRemoval,
  offToWrite,
  offWords,
  skippedWords,
} from './month-off.ts'

describe('каких месяцев в числе нет (Р-109)', () => {
  it('один, подряд идущие парой, вразбивку, через год; нет таких — null', () => {
    expect(skippedWords([])).toBeNull()
    expect(skippedWords(['2026-11'])).toBe('не учитывается: ноябрь 2026')
    expect(skippedWords(['2026-12', '2026-11', '2026-08'])).toBe('не учитываются: август 2026, ноябрь 2026 — декабрь 2026')
    expect(skippedWords(['2026-12', '2027-01'])).toBe('не учитываются: декабрь 2026 — январь 2027')
  })

  it('с причинами — парой только месяцы с одной причиной; стёртая не пишется', () => {
    const reasons = new Map([['2026-09', ''], ['2026-10', 'отъезд'], ['2026-11', 'нет выписок'], ['2026-12', 'нет выписок']])
    expect(skippedWords([...reasons.keys()], { reasons })).toBe(
      'не учитываются: сентябрь 2026, октябрь 2026 (отъезд), ноябрь 2026 — декабрь 2026 (нет выписок)',
    )
  })
})

/** Причины выдуманы: код публичный (CLAUDE.md, «Личные данные»). */
const TODAY = '2026-12-28'
const EARLY = '2026-12-20T10:00:00.000Z'
const LATE = '2026-12-21T10:00:00.000Z'

const mark = (id: string, date: string, text: string, fields: Partial<Note> = {}): Note => ({
  id,
  updatedAt: EARLY,
  about: 'month',
  date,
  text,
  ...fields,
})

/** Записать, как экран: поправленная встаёт на место прежней, новая — рядом. */
function write(month: string, reason: string, notes: readonly Note[]): Note[] {
  const made = offToWrite(month, reason, notes, TODAY)
  if ('problem' in made) throw new Error(made.problem)
  return [...notes.filter((each) => each.id !== made.record.id), made.record]
}

describe('месяц «не учитываю» (Р-107)', () => {
  it('отметка — заметка вида month на первое число, причина без лишних пробелов', () => {
    const made = offToWrite('2026-11', '  выписок не будет ', [], TODAY)
    expect(made).toMatchObject({ record: { about: 'month', date: '2026-11-01', text: 'выписок не будет' } })
    const notes = write('2026-11', OFF_REASON, [])
    expect(monthOff(notes, '2026-11')?.text).toBe(OFF_REASON)
    expect(monthOff(notes, '2026-10')).toBeNull()
  })

  it('повторная отметка правит имеющуюся, второй не заводит', () => {
    const once = write('2026-11', OFF_REASON, [])
    const twice = write('2026-11', 'был в отъезде', once)
    expect(twice).toHaveLength(1)
    expect(twice[0]?.id).toBe(once[0]?.id)
    expect(monthOff(twice, '2026-11')?.text).toBe('был в отъезде')
  })

  it('разные месяцы с двух устройств — отмечены оба', () => {
    const notes = [mark('a', '2026-11-01', 'раз'), mark('b', '2026-12-01', 'два')]
    expect(monthOff(notes, '2026-11')?.id).toBe('a')
    expect(monthOff(notes, '2026-12')?.id).toBe('b')
  })

  it('все отмеченные — по порядку и без повторов; снятые, испорченные и заметки к капиталу не в счёт', () => {
    const notes = [
      mark('a', '2026-12-01', 'раз'),
      mark('b', '2026-11-01', 'два'),
      mark('c', '2026-12-01', 'с телефона'),
      mark('d', '2026-10-01', 'снята', { deleted: true }),
      mark('e', '2026-13-01', 'криво'),
      mark('f', '2026-09-01', 'рынок просел', { about: 'capital' }),
    ]
    expect(offMonths(notes)).toEqual(['2026-11', '2026-12'])
  })

  it('две отметки одного месяца:причина поздней, правится она же, порядок записей не важен', () => {
    const notes = [mark('b', '2026-11-01', 'раньше'), mark('a', '2026-11-01', 'позже', { updatedAt: LATE })]
    expect(monthOff(notes, '2026-11')?.text).toBe('позже')
    expect(monthOff([...notes].reverse(), '2026-11')?.text).toBe('позже')
    expect(offToWrite('2026-11', 'третья', notes, TODAY)).toMatchObject({ record: { id: 'a', text: 'третья' } })
  })

  it('время одно — причина той, что заведена позже: на всех устройствах одна', () => {
    const notes = [mark('b', '2026-11-01', 'вторая'), mark('a', '2026-11-01', 'первая')]
    expect(monthOff(notes, '2026-11')?.text).toBe('вторая')
    expect(monthOff([...notes].reverse(), '2026-11')?.text).toBe('вторая')
  })

  it('«Вернуть» по свежей базе снимает все живые отметки месяца — и ту, которой на экране не было', () => {
    const own = mark('a', '2026-11-01', 'своя')
    const arrived = mark('b', '2026-11-01', 'с телефона', { updatedAt: LATE })
    const other = mark('c', '2026-12-01', 'декабрь')
    const capital = mark('d', '2026-11-01', 'рынок просел', { about: 'capital' })
    const gone = mark('e', '2026-11-01', 'прежняя', { deleted: true })
    const fresh = [own, arrived, other, capital, gone]
    const removed = offRemoval(fresh, '2026-11')
    expect(removed.map((each) => each.id).sort()).toEqual(['a', 'b'])
    expect(removed.every((each) => each.deleted === true)).toBe(true)
    const after = fresh.map((each) => removed.find((one) => one.id === each.id) ?? each)
    expect(monthOff(after, '2026-11')).toBeNull()
    expect(monthOff(after, '2026-12')?.id).toBe('c')
    expect(offRemoval(after, '2026-11')).toEqual([])
  })

  it('снятая отметка не оживает: отметили заново — новая запись', () => {
    const gone = mark('a', '2026-11-01', 'прежняя', { deleted: true })
    const made = offToWrite('2026-11', 'снова', [gone], TODAY)
    expect('record' in made && made.record.id).not.toBe('a')
  })

  it('испорченная дата ничего не отмечает и не роняет', () => {
    const broken = ['', '2026-13-01', '2026-11', 'ноябрь'].map((date, at) => mark(String(at), date, 'криво'))
    const missing = { ...mark('x', '', 'без даты'), date: undefined as unknown as string }
    const notes = [...broken, missing]
    for (const month of ['2026-11', '2026-12', '2026-13']) expect(monthOff(notes, month)).toBeNull()
    expect(offRemoval(notes, '2026-11')).toEqual([])
    expect(offDeletedTitle(broken[1] as Note, notes)).toBe('Месяц не учитывается: 2026-13-01 — криво')
  })

  it('отметить можно прошлый и идущий с первого числа, будущий — нельзя', () => {
    expect(canMarkOff('2026-11', TODAY)).toBe(true)
    expect(canMarkOff('2026-12', '2026-12-01')).toBe(true)
    expect(canMarkOff('2027-01', TODAY)).toBe(false)
    expect(offToWrite('2027-01', OFF_REASON, [], TODAY)).toEqual({ problem: 'месяц ещё не начался' })
  })

  it('отметка на будущий месяц, приехавшая с другого устройства, видна и снимается', () => {
    const notes = [mark('a', '2027-01-01', 'часы забежали')]
    expect(monthOff(notes, '2027-01')?.id).toBe('a')
    expect(offRemoval(notes, '2027-01')).toHaveLength(1)
  })

  it('заметка к капиталу на то же число месяц не отмечает и под «Отметить» не попадает', () => {
    const capital = mark('d', '2026-11-01', 'рынок просел', { about: 'capital' })
    expect(monthOff([capital], '2026-11')).toBeNull()
    const notes = write('2026-11', OFF_REASON, [capital])
    expect(notes).toHaveLength(2)
    expect(notes[0]).toEqual(capital)
  })

  it('слова: с причиной — через двоеточие, без неё — без двоеточия', () => {
    expect(offWords(mark('a', '2026-11-01', OFF_REASON))).toBe('не учитывается: выписок не будет')
    expect(offWords(mark('a', '2026-11-01', '  '))).toBe('не учитывается')
  })
})
