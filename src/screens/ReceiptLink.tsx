import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { db } from '../app/core.ts'
import { decodeReceiptLink } from '../modules/receipts/link.ts'
import { planImport } from '../registry.ts'
import { ImportSummary } from '../shared/screens/ImportRecords.tsx'
import { Fold } from '../shared/ui/Fold.tsx'
import { useCore } from '../shared/ui/core.tsx'

/** Сколько «Чек записан» стоит на экране до перехода на «Месяц». */
const DONE_MS = 1200

/**
 * Чек по ссылке `#/receipt/<данные>` (Р-65).
 *
 * Данные ссылки — тот же файл импорта, что вставляют руками; здесь он
 * разжимается и идёт в ту же сводку ядра с тем же `planImport`: сверка
 * суммы, привязка к операции, «Уже есть» — всё как у вставки. Ничего не
 * пишется без «Загрузить» (Р-09).
 *
 * Там, где записать некуда — демо или пустая база (ссылка открылась
 * в браузере, а не в установленном приложении), — сводки нет: экран так и
 * говорит и даёт «Скопировать чек».
 *
 * Уходит отсюда с заменой адреса: «Назад» не открывает сводку снова.
 */
export function ReceiptLink() {
  const { data = '' } = useParams()
  const navigate = useNavigate()
  const demo = useCore().db.demo
  const [text, setText] = useState<string | null>(null)
  const [hasData, setHasData] = useState<boolean | null>(null)
  const [error, setError] = useState('')
  /** Записанная ссылка. Пока чек писался, могли открыть другую: она ещё не записана. */
  const [written, setWritten] = useState<string | null>(null)
  const done = written === data

  useEffect(() => {
    let stale = false
    setText(null)
    setError('')
    void (async () => {
      try {
        const decoded = await decodeReceiptLink(data)
        await db.ready()
        const accounts = (await db.exportAll()).data.accounts
        if (stale) return
        setHasData(accounts.some((each) => !each.deleted))
        setText(decoded)
      } catch (failure) {
        if (!stale) setError(failure instanceof Error ? failure.message : 'Неизвестная ошибка')
      }
    })()
    return () => {
      stale = true
    }
  }, [data])

  useEffect(() => {
    if (!done) return
    const timer = setTimeout(() => navigate('/', { replace: true }), DONE_MS)
    return () => clearTimeout(timer)
  }, [done, navigate])

  const toMonth = () => navigate('/', { replace: true })

  return (
    <>
      <header className="screen-head">
        <div className="screen-head__row">
          <h1>Чек по ссылке</h1>
          <div className="screen-head__tools">
            <Link className="gear" to="/help" aria-label="Справка">
              ?
            </Link>
          </div>
        </div>
      </header>

      {error ? (
        <>
          <p className="error">{error}</p>
          <div className="row row--wrap">
            <button type="button" className="btn" onClick={toMonth}>
              На «Месяц»
            </button>
          </div>
        </>
      ) : done ? (
        <p>Чек записан — открываю «Месяц».</p>
      ) : text === null || hasData === null ? (
        <p className="muted">Разбираю ссылку…</p>
      ) : demo ? (
        <>
          <p className="muted">В демо импорта нет: всё, что записано в демо, сотрётся на выходе.</p>
          <CopyReceipt text={text} />
        </>
      ) : !hasData ? (
        <>
          <p>
            Здесь нет ваших данных — похоже, ссылка открылась в браузере, а не в приложении. Скопируйте чек
            и вставьте на «Загрузить выписку» в приложении.
          </p>
          <CopyReceipt text={text} />
        </>
      ) : (
        <ImportSummary
          text={text}
          planImport={planImport}
          onApplied={() => setWritten(data)}
          onCancel={toMonth}
        />
      )}
    </>
  )
}

/**
 * Чек — в буфер, чтобы вставить в приложении. Не вышло (браузер не дал
 * доступа к буферу) — JSON виден и выделяется руками, как промпт ядра.
 */
function CopyReceipt({ text }: { text: string }) {
  const [copied, setCopied] = useState('')

  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      setCopied('Чек скопирован — вставьте его на «Загрузить выписку» в приложении и нажмите «Разобрать».')
    } catch {
      setCopied('Скопировать не вышло — откройте чек ниже и выделите его вручную.')
    }
  }

  return (
    <>
      <div className="row row--wrap">
        <button type="button" className="btn btn--primary" onClick={() => void copy()}>
          Скопировать чек
        </button>
      </div>
      {copied && <p className="muted">{copied}</p>}
      <Fold id="receipt-link:json" title="Показать чек" sub folded>
        <pre className="prompt">{text}</pre>
      </Fold>
    </>
  )
}
