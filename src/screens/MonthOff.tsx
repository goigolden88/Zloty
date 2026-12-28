import { useState } from 'react'
import { db } from '../app/core.ts'
import type { Note } from '../app/model.ts'
import { canMarkOff, OFF_REASON, offRemoval, offToWrite, offWords } from '../modules/ledger/month-off.ts'
import { today } from '../shared/core/dates.ts'
import { differs } from '../shared/ui/leave.ts'
import { notSaved, useOnce } from '../shared/ui/once.ts'
import { FORM, useTyped } from './typed.ts'

/**
 * «Не учитывать месяц» под «Отложено», а у отмеченного — серый блок вместо
 * него (Р-107). Открытая форма переживает отметку, приехавшую с другого
 * устройства: набранное не пропадает, «Отметить» правит ту же отметку.
 */
export function MonthOff({ month, mark, now }: { month: string; mark: Note | null; now: string }) {
  const [asking, setAsking] = useState(false)
  const [error, setError] = useState('')
  const { busy, once } = useOnce()

  if (asking) return <OffForm month={month} onDone={() => setAsking(false)} />

  if (mark === null) {
    if (!canMarkOff(month, now)) return null
    return (
      <div className="row">
        <button type="button" className="btn" onClick={() => setAsking(true)}>
          Не учитывать месяц
        </button>
      </div>
    )
  }

  // Отметки — той же транзакцией, что и запись: вторую могло принести обменом.
  async function bring() {
    setError('')
    await once(async () => {
      await db.updateMany('notes', (fresh) => offRemoval(fresh, month))
    }).catch((failure: unknown) => setError(notSaved(failure)))
  }

  return (
    <>
      <div className="month-off">
        <p>{offWords(mark)}</p>
        <button type="button" className="btn" disabled={busy} onClick={() => void bring()}>
          Вернуть
        </button>
      </div>
      {error && <p className="error">{error}</p>}
    </>
  )
}

function OffForm({ month, onDone }: { month: string; onDone: () => void }) {
  const [reason, setReason] = useState(OFF_REASON)
  useTyped(FORM.monthOff, differs(OFF_REASON, reason))
  const [error, setError] = useState('')
  // Одна запись за раз (Р-60).
  const { busy, once } = useOnce()

  async function save() {
    setError('')
    await once(async () => {
      let problem = ''
      await db.updateMany('notes', (fresh) => {
        const made = offToWrite(month, reason, fresh, today())
        if ('record' in made) return [made.record]
        problem = made.problem
        return []
      })
      if (problem) return setError(`Не отмечено: ${problem}.`)
      onDone()
    }).catch((failure: unknown) => setError(notSaved(failure)))
  }

  return (
    <div className="form">
      <label className="field">
        Почему не учитывать — если хочется
        <input value={reason} onChange={(event) => setReason(event.target.value)} />
      </label>
      <p className="muted">Записи месяца останутся. Передумаете — «Вернуть».</p>
      {error && <p className="error">{error}</p>}
      <div className="form__actions">
        <button type="button" className="btn" onClick={onDone}>
          Отмена
        </button>
        <button type="button" className="btn btn--primary" disabled={busy} onClick={() => void save()}>
          Отметить
        </button>
      </div>
    </div>
  )
}
