import { useCallback, useEffect, useState } from 'react'
import type { StoreRecord } from '../app/model.ts'
import type { Edited } from '../shared/core/edited.ts'
import type { Base } from '../shared/core/model.ts'
import { differs } from '../shared/ui/leave.ts'
import { saveEdited, withOpened, type EditHow, type Store } from './edited.ts'
import { useTyped } from './typed.ts'

/**
 * Форма правки, которая пишет только изменённое (Р-102; рецепт — «Правка поверх
 * свежей записи» ядра). Одна на все формы: открытая запись и нетронутый черновик
 * помнятся с первого показа, сколько бы запись ни менялась под формой.
 *
 * `record` — null: форма новой записи. Пишет её сама форма, отсюда ей нужно
 * только «есть несохранённое».
 */
export function useEdited<S extends Store, D>(
  form: string,
  store: S,
  record: StoreRecord[S] | null,
  draft: D,
  onDone: () => void,
) {
  const [opened, setOpened] = useState(record)
  const [start, setStart] = useState(draft)
  const [result, setResult] = useState<Edited<StoreRecord[S]> | null>(null)
  const dirty = differs(start, draft)
  useTyped(form, dirty)

  /**
   * Записать и закрыть форму; изменили или удалили там — форма остаётся
   * с ответом (`result`). Записать нельзя — вернёт почему. `wrote` — после
   * записи: какой она легла и какой была.
   */
  async function save(
    how: EditHow<StoreRecord[S], D> & {
      wrote?: (record: StoreRecord[S], before: StoreRecord[S] | undefined) => void | Promise<void>
    },
    revive = false,
  ): Promise<{ problem: string } | { kind: Edited<StoreRecord[S]>['kind'] }> {
    if (!opened) throw new Error('правка без открытой записи')
    setResult(null)
    const made = await saveEdited(store, { opened, start, draft, revive }, how)
    if ('problem' in made) return made

    const { saved, before } = made
    if (saved.kind === 'saved') onDone()
    else setResult(saved)
    if (saved.kind === 'over') {
      setOpened(saved.opened)
      setStart(draft)
    }
    if (saved.kind !== 'gone') await how.wrote?.(saved.record, before)
    return { kind: saved.kind }
  }

  return {
    opened,
    result,
    save,
    /** «Понятно» и «Оставить удалённой». После ответа дописали — форма остаётся. */
    close: () => (result?.kind === 'over' && dirty ? setResult(null) : onDone()),
  }
}

/**
 * Список, в строках которого открываются формы. Строка с открытой формой
 * остаётся, даже если её запись удалили в другом окне; `hold` — её форме,
 * `drop` — когда удалили здесь же.
 */
export function useOpenedRows<T extends Base & { archived?: boolean }>(rows: readonly T[]) {
  const [held, setHeld] = useState<readonly T[]>([])
  const hold = useCallback((record: T) => {
    setHeld((was) => [...was, record])
    return () => setHeld((was) => was.filter((each) => each !== record))
  }, [])
  const drop = useCallback((id: string) => setHeld((was) => was.filter((each) => each.id !== id)), [])
  return { rows: withOpened(rows, held), hold, drop }
}

/** Держать строку, пока форма на экране. Запись — та, с которой форму открыли. */
export function useHold(hold: (() => () => void) | undefined): void {
  // Один раз, при открытии: дальше запись меняется, а держать нужно открытую.
  useEffect(() => hold?.(), [])
}
