import { db } from '../app/core.ts'
import type { StoreRecord } from '../app/model.ts'
import { applyEdit, sameValue, type Edited, type FieldOf } from '../shared/core/edited.ts'
import type { Base } from '../shared/core/model.ts'

/**
 * «Сохранить» в форме правки — поверх свежей записи (Р-102; Я-68 «FamilyCore»).
 *
 * Что взять из формы, а что из базы, решает ядро (`db.putEdited`). Здесь —
 * своё: запись проверяется такой, какой она выйдет после слияния, и по базе,
 * а не по черновику и экрану (Р-60).
 */

export type Store = keyof StoreRecord

/** Поля, верные только вместе. */
export type Group<T> = readonly FieldOf<T>[]

export type Made<T> = { record: T } | { problem: string }

export type EditHow<T, D> = {
  /**
   * Запись из набранного — поверх открытой. Двойников не ищет: их ищет `check`.
   * `fresh` — что лежит в базе: от него считается только то, чего нет на форме.
   */
  make: (draft: D, opened: T, fresh: T) => Made<T>
  /** Функция — когда группа зависит от записи: `[открытая, набранная, лежащая]`. */
  together?: readonly Group<T>[] | ((versions: readonly T[]) => readonly Group<T>[])
  /** Почему такую запись хранить нельзя. `live` — живые записи хранилища, `lying` — эта же, какой лежит. */
  check?: (merged: T, live: readonly T[], lying: T | undefined) => string | null | Promise<string | null>
}

export type EditTurn<T, D> = {
  /** Запись, с которой форму открыли. */
  opened: T
  /** Черновик, которого ещё не трогали. */
  start: D
  draft: D
  /** Человек ответил «вернуть удалённую». */
  revive?: boolean
}

/**
 * Проверка и запись — две транзакции: `putEdited` своей проверки не берёт.
 * Между ними миллисекунды, и слияние он всё равно считает заново.
 */
export async function saveEdited<S extends Store, D>(
  store: S,
  { opened, start, draft, revive = false }: EditTurn<StoreRecord[S], D>,
  { make, together = [], check }: EditHow<StoreRecord[S], D>,
): Promise<{ problem: string } | { saved: Edited<StoreRecord[S]>; before: StoreRecord[S] | undefined }> {
  const all = await db.getAll(store, { includeDeleted: true })
  const before = all.find((each) => each.id === opened.id)
  const fresh = before ?? opened

  const made = make(draft, opened, fresh)
  if ('problem' in made) return made
  const clean = make(start, opened, fresh)
  const options = {
    untouched: 'record' in clean ? clean.record : undefined,
    together: typeof together === 'function' ? together([opened, made.record, fresh]) : together,
    revive,
  }

  const would = applyEdit(before, opened, made.record, options)
  // Менять нечего — и проверять нечего: запись останется какой была.
  if (check && would.kind !== 'gone' && !sameValue(would.record, before)) {
    const live = all.filter((each) => !each.deleted)
    const problem = await check(would.record, live, before)
    if (problem) {
      // Набранное само по себе верно — не сошлось с тем, что изменили там.
      const mixed =
        !sameValue({ ...would.record, updatedAt: '' }, { ...made.record, updatedAt: '' }) &&
        (await check(made.record, live, before)) === null
      return { problem: mixed ? `вместе с тем, что изменили в другом окне или на другом устройстве, не сходится: ${problem}` : problem }
    }
  }

  return { saved: await db.putEdited(store, opened, made.record, options), before }
}

type Row = Base & { archived?: boolean }

/**
 * Строки списка вместе с теми, у которых открыта форма: удалённая или убранная
 * в архив в другом окне не уходит из списка вместе с набранным. Порядок — по
 * `id`, как отдаёт база: строка остаётся на своём месте.
 */
export function withOpened<T extends Row>(rows: readonly T[], held: readonly T[]): T[] {
  if (held.length === 0) return [...rows]
  const kept = new Map(held.map((each) => [each.id, each]))
  const known = new Set(rows.map((each) => each.id))
  const next = rows.map((each) => (each.deleted || each.archived ? (kept.get(each.id) ?? each) : each))
  const missing = [...kept.values()].filter((each) => !known.has(each.id))
  if (missing.length === 0) return next
  return [...next, ...missing].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

/**
 * Состав без оглядки на то, в каком порядке ставили галочки: кто был — на своих
 * местах, новые — после. Просто по `id` нельзя: первый в событии подставляется
 * плательщиком новой траты, а первому в долях достаётся остаток от деления (Р-32).
 */
export function chosenInOrder(was: readonly string[], chosen: readonly string[]): string[] {
  return [...was.filter((id) => chosen.includes(id)), ...chosen.filter((id) => !was.includes(id)).sort()]
}
