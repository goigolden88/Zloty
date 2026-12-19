/**
 * Чеки и товарные категории из базы (Р-63).
 *
 * Отдельным хуком, как особые периоды: чеки нужны «Операциям» (строки чека
 * у операции) и «Месяцу» («Чеки без операции»). Надгробия не читаются:
 * удалённый чек операцию не держит и в «без операции» не висит.
 */

import { useEffect, useState } from 'react'
import { db } from '../../app/core.ts'
import type { GoodsCategory, Receipt } from '../../app/model.ts'

export type Receipts = {
  status: 'loading' | 'ready' | 'failed'
  error: string
  all: Receipt[]
  goods: GoodsCategory[]
}

export function useReceipts(): Receipts {
  const [state, setState] = useState<Receipts>({ status: 'loading', error: '', all: [], goods: [] })

  useEffect(() => {
    let alive = true

    async function load() {
      try {
        await db.ready()
        const [all, goods] = await Promise.all([db.getAll('receipts'), db.getAll('goodsCategories')])
        if (alive) setState({ status: 'ready', error: '', all, goods })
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
      if (event.store === 'receipts' || event.store === 'goodsCategories') void load()
    })
    return () => {
      alive = false
      off()
    }
  }, [])

  return state
}
