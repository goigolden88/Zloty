import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { db } from '../app/core.ts'
import type { Note } from '../app/model.ts'
import { lastDayOn } from '../modules/ledger/entries.ts'
import type { Recalled } from '../modules/ledger/import.ts'
import { active } from '../modules/ledger/ledger.ts'
import { OTHER_CATEGORY, payeeKey, UNSORTED_INCOME } from '../modules/ledger/payee.ts'
import { useMonthOff } from '../modules/ledger/useMonthOff.ts'
import { importPrompt, planImport, recalledText, type Data } from '../registry.ts'
import { formatDate, today, type DateStr } from '../shared/core/dates.ts'
import { ImportRecords } from '../shared/screens/ImportRecords.tsx'
import { Fold } from '../shared/ui/Fold.tsx'
import { broughtBy, offMonthsBrought, type Brought, type BroughtInput } from '../summary/brought.ts'
import { appAddress } from './address.ts'
import { BroughtBlock } from './BroughtBlock.tsx'
import { OffMonthsAsk } from './OffMonthAsk.tsx'

/**
 * Импорт выписок и учёта — единственная дверь в данные извне (Р-09).
 *
 * Экран ядра с разбором и промптом этого модуля (Р-03). Своё здесь — слова
 * над полем и то, чего ядро знать не может: по какому день уже загружено
 * на каждом счёте. Это же уходит в промпт (Р-12, п. 5), но человеку нужно
 * видеть это глазами до того, как он пойдёт просить выписку.
 */
export function Import() {
  const [data, setData] = useState<Data | null>(null)
  const [error, setError] = useState('')
  const [recalled, setRecalled] = useState<readonly Recalled[]>([])
  const [result, setResult] = useState<Result | null>(null)
  const marks = useMonthOff()
  // Что разобрано последним: ядро зовёт `onChanged` после записи без плана,
  // а базу до загрузки после записи уже не прочитать.
  const parsed = useRef<Pick<BroughtInput, 'before' | 'written'> | null>(null)

  const load = useCallback(async (): Promise<Data | null> => {
    try {
      await db.ready()
      const next = (await db.exportAll()).data
      setData(next)
      return next
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Неизвестная ошибка')
      return null
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  if (error) return <p className="error">{error}</p>
  if (!data) return <p className="muted">Читаю…</p>

  return (
    <>
      <header className="screen-head">
        <div className="screen-head__row">
          <h1>Загрузить выписку</h1>
          <div className="screen-head__tools">
            <Link className="gear" to="/help" aria-label="Справка">
              ?
            </Link>
          </div>
        </div>
      </header>

      {result && <ResultBlock result={result} data={data} notes={marks.all} />}

      <ImportRecords
        planImport={(text, was: Data, context) => {
          // Прежнее убирается до разбора: негодный файл бросает исключение,
          // и под ошибкой висел бы список от прошлого.
          setRecalled([])
          setResult(null)
          parsed.current = null
          const plan = planImport(text, was, context)
          setRecalled(plan.recalled)
          parsed.current = { before: was.entries, written: plan.writes.entries ?? [] }
          return plan
        }}
        importPrompt={(day: DateStr) => importPrompt(data, day, appAddress())}
        intro={<Intro data={data} />}
        onChanged={async () => {
          setRecalled([])
          const done = parsed.current
          const after = await load()
          if (!after || !done) return
          const brought = broughtBy({ ...done, after, today: today() })
          const offMonths = offMonthsBrought({ ...done, after })
          setResult(brought || offMonths.length > 0 ? { brought, offMonths } : null)
        }}
      />
      <RecalledBlock list={recalled} />
    </>
  )
}

/** Итог последней загрузки: что она принесла и о каких неучтённых месяцах спросить (Р-108). */
type Result = { brought: Brought | null; offMonths: readonly string[] }

function ResultBlock({ result, data, notes }: { result: Result; data: Data; notes: readonly Note[] }) {
  const block = useRef<HTMLDivElement>(null)
  // Кнопка «Загрузить» — внизу экрана, ответ — наверху.
  useEffect(() => {
    block.current?.scrollIntoView({ block: 'start' })
  }, [result])

  return (
    <div ref={block} className="import-result">
      <OffMonthsAsk months={result.offMonths} notes={notes} />
      {result.brought && <BroughtBlock brought={result.brought} categories={data.categories} notes={notes} />}
    </div>
  )
}

/**
 * Что импорт разнёс по памяти о получателях (Р-81): число стоит в сводке
 * строкой «получатели», а по получателям раскрывается здесь — сводка ядра
 * показывает только строки. Видно, пока видна сводка (`styles.css`).
 */
function RecalledBlock({ list }: { list: readonly Recalled[] }) {
  if (list.length === 0) return null
  const groups = new Map<string, { payee: string; category: string; count: number }>()
  for (const { payee, category } of list) {
    const id = `${payeeKey(payee) ?? payee}→${category}`
    const group = groups.get(id) ?? { payee, category, count: 0 }
    group.count += 1
    groups.set(id, group)
  }
  const rows = [...groups.values()].sort((a, b) => b.count - a.count || a.payee.localeCompare(b.payee, 'ru'))

  return (
    <div className="recalled">
      <Fold id="import:recalled" title={recalledText(list.length)} sub folded>
        <p className="muted">
          Файл отнёс их в «{OTHER_CATEGORY}» или «{UNSORTED_INCOME}», а этих получателей вы уже раскладывали.
        </p>
        <ul className="plain">
          {rows.map((each) => (
            <li key={`${each.payee}→${each.category}`}>
              <b>{each.payee}</b> <span className="muted">· {each.count} · в «{each.category}»</span>
            </li>
          ))}
        </ul>
      </Fold>
    </div>
  )
}

/**
 * Что загружают и с какого дня. Дата последней операции — не украшение:
 * выписка берётся с этого дня включительно, иначе потеряются операции,
 * случившиеся после того, как прошлая выписка была сформирована (Р-12, п. 5).
 */
function Intro({ data }: { data: Data }) {
  const accounts = active(data.accounts).filter((account) => !account.ledgerOnly)

  return (
    <>
      <p>
        Сюда загружаются выписки банков и записи учёта — разобранные в беседе с ИИ по промпту внизу
        экрана. Руками вносится только то, чего в выписке не будет.
      </p>
      <p>
        Чек магазина — на экране <Link to="/receipts">«Чек»</Link>.
      </p>

      {accounts.length === 0 ? (
        <p className="muted">
          Счетов пока нет — заведите их на <Link to="/books">«Счетах и категориях»</Link>, иначе операции
          будет некуда положить.
        </p>
      ) : (
        <>
          <h3>С какого дня брать выписку</h3>
          <ul className="plain">
            {accounts.map((account) => {
              const last = lastDayOn(data.entries, account.id)
              return (
                <li key={account.id} className="line">
                  <div className="line__main">
                    <b>{account.name}</b>{' '}
                    <span className="muted">
                      {last
                        ? `· загружено по ${formatDate(last)} — берите выписку с этого дня, его тоже`
                        : '· операций ещё нет — берите выписку с любого дня'}
                    </span>
                  </div>
                </li>
              )
            })}
          </ul>
          <p className="muted">
            День повторяется намеренно: операции этого дня могли появиться уже после того, как прошлая
            выписка была сформирована. Повторы приложение отсечёт само.
          </p>
        </>
      )}
    </>
  )
}
