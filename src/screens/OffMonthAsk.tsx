import { useState } from 'react'
import { db } from '../app/core.ts'
import type { Note } from '../app/model.ts'
import { monthOff, offRemoval } from '../modules/ledger/month-off.ts'
import { formatMonth } from '../shared/core/dates.ts'
import { notSaved, useOnce } from '../shared/ui/once.ts'

/**
 * Загрузка принесла записи месяца, отмеченного «не учитываю» (Р-108), — вопрос
 * по каждому такому месяцу, вернуть ли. Живёт, пока открыт итог загрузки;
 * без ответа месяц остаётся отмеченным. `notes` — нынешние: месяц вернули
 * на другом устройстве — спрашивать больше не о чем.
 */
export function OffMonthsAsk({ months, notes }: { months: readonly string[]; notes: readonly Note[] }) {
  const [answered, setAnswered] = useState<readonly string[]>([])

  return months
    .filter((month) => !answered.includes(month) && monthOff(notes, month) !== null)
    .map((month) => (
      <OffMonthAsk key={month} month={month} onAnswered={() => setAnswered((was) => [...was, month])} />
    ))
}

function OffMonthAsk({ month, onAnswered }: { month: string; onAnswered: () => void }) {
  const [error, setError] = useState('')
  const { busy, once } = useOnce()
  const name = formatMonth(month)
  const question = `${name.charAt(0).toUpperCase()}${name.slice(1)} отмечен «не учитывается». Вернуть?`

  // Отметки — той же транзакцией, что и запись: вторую могло принести обменом.
  async function bring() {
    setError('')
    await once(async () => {
      await db.updateMany('notes', (fresh) => offRemoval(fresh, month))
      onAnswered()
    }).catch((failure: unknown) => setError(notSaved(failure)))
  }

  return (
    <div className="month-ask" role="group" aria-label={question}>
      <p>{question}</p>
      <div className="row">
        <button type="button" className="btn" disabled={busy} onClick={() => void bring()}>
          Вернуть
        </button>
        <button type="button" className="btn" disabled={busy} onClick={onAnswered}>
          Оставить
        </button>
      </div>
      {error && <p className="error">{error}</p>}
    </div>
  )
}
