/**
 * Курс, внесённый руками (Р-04, п. 3): завести, поправить, убрать.
 *
 * Естественный ключ курса — дата и пара валют. Курс на ту же дату и пару
 * второй записью не заводится — прежняя правится: две записи одной пары на
 * один день спорили бы, какая из них «курс на дату». Курс той же пары,
 * записанный в обратную сторону, — тот же курс: его правят там, где он есть.
 */

import type { CurrencyCode, Rate } from '../../app/model.ts'
import { nowIso } from '../../shared/core/dates.ts'
import { ulid } from '../../shared/core/id.ts'

export type RateDraft = { date: string; from: CurrencyCode; to: CurrencyCode; rate: number }

/** Почему курс нельзя записать; `null` — можно. */
export function rateProblem(list: readonly Rate[], draft: RateDraft, selfId?: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.date)) return 'у курса нет даты'
  if (!draft.from || !draft.to) return 'нужны обе валюты'
  if (draft.from === draft.to) return 'курс валюты к самой себе — всегда единица, вносить его не нужно'
  if (!Number.isFinite(draft.rate) || draft.rate <= 0) return 'курс — число больше нуля'
  const inverse = list.find(
    (each) => !each.deleted && each.id !== selfId && each.date === draft.date && each.from === draft.to && each.to === draft.from,
  )
  if (inverse) return `на эту дату уже есть курс ${inverse.from}→${inverse.to} — поправьте его, а не заводите обратный`
  return null
}

/** Записать курс руками: такая пара на эту дату уже есть — правится она. */
export function rateWrite(list: readonly Rate[], draft: RateDraft): Rate {
  const same = list.find((each) => !each.deleted && each.date === draft.date && each.from === draft.from && each.to === draft.to)
  const base = same ?? { id: ulid() }
  return { ...base, updatedAt: nowIso(), date: draft.date, from: draft.from, to: draft.to, rate: draft.rate, source: 'manual' }
}

/**
 * Курс руками по тапу — или почему нельзя (Р-60). Список — свежее чтение
 * базы: по списку экрана второй быстрый тап не видит записи первого
 * и заводит пару на дату второй раз.
 */
export function rateToWrite(list: readonly Rate[], draft: RateDraft, selfId?: string): { record: Rate } | { problem: string } {
  const problem = rateProblem(list, draft, selfId)
  return problem ? { problem } : { record: rateWrite(list, draft) }
}

/**
 * Правка записанного курса (Р-102): поправленный руками — «внесён руками»,
 * а нетронутый остаётся со своим источником. Новой записи, в отличие
 * от `rateWrite`, не заводит: удалённый в другом окне курс не воскресает.
 */
export function updateRate(record: Rate, rate: number): Rate {
  return rate === record.rate ? record : { ...record, updatedAt: nowIso(), rate, source: 'manual' }
}

/**
 * Почему поправленный курс хранить нельзя; `null` — можно. `revived` — его
 * возвращают после удаления, а пару на эту дату за это время могли завести заново.
 */
export function rateEditProblem(list: readonly Rate[], record: Rate, revived: boolean): string | null {
  const twin = list.some(
    (each) => !each.deleted && each.id !== record.id && each.date === record.date && each.from === record.from && each.to === record.to,
  )
  if (revived && twin) return 'на эту дату такой курс уже записан заново — поправьте его'
  return rateProblem(list, record, record.id)
}

/** Живые курсы на дату, по паре — чтобы список на экране не прыгал. */
export function ratesOn(list: readonly Rate[], date: string): Rate[] {
  return list
    .filter((each) => !each.deleted && each.date === date)
    .sort((a, b) => `${a.from}${a.to}`.localeCompare(`${b.from}${b.to}`))
}
