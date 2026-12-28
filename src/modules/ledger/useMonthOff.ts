/**
 * Заметки из базы — ради отметок «месяц не учитывается» (Р-107). Хук свой,
 * а не «Капитала»: модули друг про друга не знают. Какой месяц отмечен,
 * отвечает `monthOff`; заметки к капиталу он не замечает.
 */

import { useEffect, useState } from 'react'
import { db } from '../../app/core.ts'
import type { Note } from '../../app/model.ts'

export type MonthOffNotes = {
  status: 'loading' | 'ready' | 'failed'
  error: string
  all: Note[]
}

export function useMonthOff(): MonthOffNotes {
  const [state, setState] = useState<MonthOffNotes>({ status: 'loading', error: '', all: [] })

  useEffect(() => {
    let alive = true

    async function load() {
      try {
        await db.ready()
        const all = await db.getAll('notes')
        if (alive) setState({ status: 'ready', error: '', all })
      } catch (failure) {
        if (alive) {
          setState((was) => ({
            ...was,
            status: 'failed',
            error: failure instanceof Error ? failure.message : 'Неизвестная ошибка',
          }))
        }
      }
    }

    void load()
    const off = db.onChange((event) => {
      if (event.store === 'notes') void load()
    })
    return () => {
      alive = false
      off()
    }
  }, [])

  return state
}
