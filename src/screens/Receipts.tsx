import { useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import type { StoreRecord } from '../app/model.ts'
import { useLedger } from '../modules/ledger/useLedger.ts'
import { receiptAccounts, RECEIPT_FORMS } from '../modules/receipts/import.ts'
import { useReceipts } from '../modules/receipts/useReceipts.ts'
import { planImport, receiptPrompt } from '../registry.ts'
import { plural, today } from '../shared/core/dates.ts'
import { planTotal, type ImportPlan } from '../shared/core/importing.ts'
import { ImportSummary } from '../shared/screens/ImportRecords.tsx'
import { useCore } from '../shared/ui/core.tsx'
import { Fold } from '../shared/ui/Fold.tsx'
import { differs } from '../shared/ui/leave.ts'
import { appAddress } from './address.ts'
import { FORM, useTyped } from './typed.ts'

/** Что легло после «Загрузить». */
type Written = {
  total: number
  receipts: number
  /** Чеки, которые легли без операции, — ждут на «Месяце». */
  waiting: number
}

/**
 * «Чек» (Р-104): промпт — беседа с фото — ответ, тремя шагами на одном экране.
 *
 * Промпт короткий, только раздел чеков: его хранят в проекте ИИ. Дверь
 * в данные та же, что у выписки (Р-09): `planImport`, сводка ядра, кнопка.
 */
export function Receipts() {
  const ledger = useLedger()
  const { status, error, goods } = useReceipts()
  const accounts = receiptAccounts(ledger.data.accounts)

  return (
    <>
      <header className="screen-head">
        <div className="screen-head__row">
          <h1>Чек</h1>
          <div className="screen-head__tools">
            <Link className="gear" to="/help" aria-label="Справка">
              ?
            </Link>
          </div>
        </div>
      </header>

      {ledger.status === 'failed' || status === 'failed' ? (
        <p className="error">{ledger.error || error}</p>
      ) : ledger.status === 'loading' || status === 'loading' ? (
        <p className="muted">Читаю…</p>
      ) : accounts.length === 0 ? (
        <p className="muted">
          Счетов пока нет — заведите их на <Link to="/books">«Счетах и категориях»</Link>, иначе чек будет некуда
          положить.
        </p>
      ) : (
        <Steps
          prompt={receiptPrompt(
            { accounts: ledger.data.accounts, categories: ledger.data.categories, goodsCategories: goods },
            today(),
            appAddress(),
          )}
          noStatements={accounts.some((each) => each.cash)}
        />
      )}
    </>
  )
}

function Steps({ prompt, noStatements }: { prompt: string; noStatements: boolean }) {
  const demo = useCore().db.demo
  const [copied, setCopied] = useState('')
  const [text, setText] = useState('')
  /** Текст, в котором терять нечего: сводка оказалась пустой или от неё отказались. */
  const [spent, setSpent] = useState('')
  useTyped(FORM.receipt, differs('', text) && differs(spent, text))
  const [source, setSource] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const [written, setWritten] = useState<Written | null>(null)
  /** Буфер отвечает не сразу: пока он думал, могли набрать или разобрать своё. */
  const turn = useRef(0)

  async function copy() {
    try {
      await navigator.clipboard.writeText(prompt)
      setCopied('Промпт скопирован.')
    } catch {
      setCopied('Скопировать не вышло — откройте промпт внизу экрана и выделите его вручную.')
    }
  }

  function examine(value: string) {
    turn.current += 1
    setNote('')
    setSpent('')
    setSource(value)
  }

  async function paste() {
    const mine = ++turn.current
    let got = ''
    try {
      got = await navigator.clipboard.readText()
    } catch {
      if (mine === turn.current) setNote('Браузер не дал прочитать буфер — вставьте ответ в поле ниже сами.')
      return
    }
    if (mine !== turn.current) return
    if (!got.trim()) {
      return setNote('Буфер пуст — скопируйте ответ ИИ и нажмите ещё раз или вставьте его в поле ниже.')
    }
    setText(got)
    examine(got)
  }

  function applied(plan: ImportPlan<StoreRecord>) {
    const receipts = plan.writes.receipts ?? []
    setWritten({
      total: planTotal(plan),
      receipts: receipts.length,
      waiting: receipts.filter((each) => !each.entryId).length,
    })
    setText('')
    setSource(null)
  }

  if (written) return <Done written={written} onMore={() => setWritten(null)} />

  // Сводка — вместо шагов, а не под ними: на телефоне она оказалась бы за краем экрана.
  if (source !== null) {
    return (
      <ImportSummary
        text={source}
        planImport={planImport}
        onApplied={applied}
        onPlan={(plan) => {
          if (planTotal(plan) === 0 && plan.issues.length === 0) setSpent(source)
        }}
        onCancel={() => {
          setSpent(source)
          setSource(null)
        }}
      />
    )
  }

  return (
    <>
      <div className="step">
        <h3>1. Скопируйте промпт</h3>
        <div className="row">
          <button type="button" className="btn btn--primary" onClick={() => void copy()}>
            Скопировать промпт
          </button>
        </div>
        {copied && <p role="status">{copied}</p>}
        <p className="basis">
          Его можно один раз сохранить в проект Claude или ChatGPT и дальше слать только фото. Завели или
          переименовали счёт или категорию — скопируйте и сохраните заново.
        </p>
      </div>

      <div className="step">
        <h3>2. Отправьте его ИИ вместе с фото чека</h3>
      </div>

      <div className="step">
        <h3>3. Коснитесь ссылки из ответа — или вставьте ответ сюда</h3>
        {demo ? (
          <p className="muted">В демо импорта нет: всё, что записано в демо, сотрётся на выходе.</p>
        ) : (
          <>
            <div className="row">
              <button type="button" className="btn" onClick={() => void paste()}>
                Вставить ответ
              </button>
            </div>
            {note && <p role="status">{note}</p>}
            <textarea
              className="import__text"
              rows={3}
              value={text}
              aria-label="Ответ ИИ"
              placeholder="Ответ ИИ с JSON"
              onChange={(event) => {
                turn.current += 1
                setText(event.target.value)
              }}
            />
            {text.trim() && (
              <div className="row">
                <button type="button" className="btn btn--primary" onClick={() => examine(text)}>
                  Разобрать
                </button>
              </div>
            )}
          </>
        )}
      </div>

      {!noStatements && (
        <p className="basis">
          Ни у одного счёта нет пометки «Выписок не будет»: операция по чеку сразу не появится, чек будет ждать
          выписку. Не будет её — поставьте пометку на <Link to="/books">«Счетах и категориях»</Link>.
        </p>
      )}

      <Fold id="receipts:prompt" title="Показать промпт" sub folded>
        <pre className="prompt">{prompt}</pre>
      </Fold>
    </>
  )
}

/** После «Загрузить» экран остаётся: чеки обычно вносят по нескольку. */
function Done({ written, onMore }: { written: Written; onMore: () => void }) {
  const { total, receipts, waiting } = written
  const waitingBlock = (
    <>
      в «Чеках без операции» на <Link to="/">«Месяце»</Link>
    </>
  )

  return (
    <div className="step" role="status">
      <h3>
        {receipts === 0
          ? `Загружено записей: ${total}`
          : receipts === 1
            ? 'Чек записан'
            : `Записано: ${receipts} ${plural(receipts, RECEIPT_FORMS)}`}
      </h3>
      {waiting > 0 &&
        (receipts === 1 ? (
          <p>Операции у него пока нет — он ждёт {waitingBlock}.</p>
        ) : (
          <p>
            Пока без операции — {waiting} {plural(waiting, RECEIPT_FORMS)}: {waiting === 1 ? 'ждёт' : 'ждут'}{' '}
            {waitingBlock}.
          </p>
        ))}
      <div className="row row--wrap">
        <Link className="btn" to="/entries">
          К «Операциям»
        </Link>
        <button type="button" className="btn btn--primary" onClick={onMore}>
          Ещё чек
        </button>
      </div>
    </div>
  )
}
