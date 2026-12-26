import { useState, type ReactNode } from 'react'
import type { StoreRecord } from '../app/model.ts'
import { fetchRates, type Fetched } from '../modules/money/currency-api.ts'
import { planImport } from '../registry.ts'
import type { ImportPlan } from '../shared/core/importing.ts'
import { formatDate } from '../shared/core/dates.ts'
import { ImportSummary } from '../shared/screens/ImportRecords.tsx'

/**
 * «Подтянуть курсы» (Р-38, Р-73) — на «Капитале» и на «Месяце». Ответ
 * источника — обычный файл импорта: его проверяет и пишет та же сводка ядра,
 * что у выписки (Р-09, Я-07 ядра). Своё здесь — только то, чего сводка знать
 * не может: что ответил источник, чего у него не нашлось и куда легли курсы
 * после записи.
 *
 * Какие даты спрашивать и что об этом сказать — дело экрана. Спрашивать
 * нечего (`dates` пуст) — кнопки нет, а начатое остаётся: запись курсов сама
 * убирает даты, и сводка с ответом «записано» иначе исчезла бы на полуслове.
 */
export function FetchRates({
  dates,
  codes,
  base,
  about,
  where,
  manual = 'внесите руками',
}: {
  /** `latest` — самый свежий курс источника; его дату называет ответ. */
  dates: readonly (string | 'latest')[]
  codes: readonly string[]
  base: string
  /** Что будет спрошено — над кнопкой. */
  about: ReactNode
  /** Что с записанными курсами дальше — после числа и дат. */
  where: string
  /** «внесите руками» — там, где поля для этого на экране нет, ссылкой. */
  manual?: ReactNode
}) {
  const [busy, setBusy] = useState(false)
  const [asked, setAsked] = useState<Fetched | null>(null)
  // Номер запроса — ключ сводки: тот же ответ, полученный заново, разбирается
  // по свежему слепку базы, а не показывает прежнюю сводку.
  const [round, setRound] = useState(0)
  const [note, setNote] = useState('')

  async function ask() {
    setBusy(true)
    setNote('')
    setAsked(null)
    const fetched = await fetchRates(dates, base, codes)
    setRound((was) => was + 1)
    setAsked(fetched)
    setBusy(false)
  }

  /** Пока писалось, могли спросить снова: новый ответ и его сводку не трогаем. */
  function applied(plan: ImportPlan<StoreRecord>, of: Fetched) {
    const rates = plan.writes.rates ?? []
    // Куда легли курсы — словами: рядом с кнопкой их не видно нигде.
    const written = [...new Set(rates.map((each) => each.date))].sort().map((each) => formatDate(each))
    setNote(`Записано курсов: ${rates.length} — на ${written.join(', ')}. ${where}`)
    setAsked((was) => (was === of ? null : was))
  }

  const idle = dates.length === 0
  if (idle && !busy && !asked && !note) return null

  return (
    <div className="form">
      {!idle && (
        <>
          <p className="muted">{about}</p>
          <div className="row row--wrap">
            <button type="button" className="btn" disabled={busy || codes.length === 0} onClick={() => void ask()}>
              {busy ? 'Спрашиваю…' : 'Подтянуть курсы'}
            </button>
          </div>
        </>
      )}
      {asked && (
        <>
          {/* Что сказал источник — каждый курс с датой. Уже лежащий в базе здесь
              тоже есть, а сводка ниже назовёт его «уже есть — пропущено». */}
          {asked.lines.length > 0 && (
            <>
              <p>Источник ответил:</p>
              <ul className="plain">
                {asked.lines.map((each) => (
                  <li key={`${each.date}:${each.from}`} className="basis">
                    {formatDate(each.date)}: {each.rate.toLocaleString('ru-RU', { maximumFractionDigits: 2 })} {each.to} за{' '}
                    {each.from}
                  </li>
                ))}
              </ul>
            </>
          )}
          {asked.failed.map((each) => (
            <p key={each.date} className="error">
              {each.date}: {each.reason}
            </p>
          ))}
          {asked.failed.length > 0 && <p className="muted">Курс не получен — {manual} или спросите позже.</p>}
          {asked.missing.length > 0 && (
            <p className="muted">
              У источника нет курса: {asked.missing.join(', ')} — {manual}.
            </p>
          )}
          <ImportSummary key={round} text={asked.file} planImport={planImport} onApplied={(plan) => applied(plan, asked)} onCancel={() => setAsked(null)} />
        </>
      )}
      {note && <p className="note">{note}</p>}
    </div>
  )
}
