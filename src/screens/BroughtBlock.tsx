import { Link } from 'react-router-dom'
import type { Category, Money, Note } from '../app/model.ts'
import { basisWords, rateWords, recordedWords, savingsRate, spanWords } from '../modules/ledger/month.ts'
import { monthOff, skippedWords } from '../modules/ledger/month-off.ts'
import { findCurrency, formatMoney } from '../modules/money/money.ts'
import type { Brought, BroughtLargest, BroughtPlace, BroughtSaved } from '../summary/brought.ts'
import { formatDate, formatMonth, plural } from '../shared/core/dates.ts'
import { MissingNote } from './MissingNote.tsx'
import { QuietMonth } from './quiet.ts'
import { Part } from './YearBlock.tsx'

/**
 * «Что принесла выписка» (Р-87) — первым на «Загрузить выписку» сразу после
 * записи. Расчёт — `summary/brought.ts`, здесь только слова. Не сворачивается:
 * блок живёт до следующего разбора или ухода с экрана. Прокручивает к нему
 * `Import`: над ним бывает вопрос о неучтённом месяце. `notes` — нынешние:
 * ответили «Вернуть» — «Отложено» становится числом сразу (Р-111).
 */
export function BroughtBlock({
  brought,
  categories,
  notes,
}: {
  brought: Brought
  categories: readonly Category[]
  notes: readonly Note[]
}) {
  const { saved, largest, place, grown, receipts } = brought
  const month = formatMonth(brought.month)
  const mark = monthOff(notes, brought.month)
  const own = (money: Money) => formatMoney(money, findCurrency(brought.currencies, money.currency))
  const show = (amount: number) => own({ amount, currency: brought.base })
  const nameOf = (id: string) => categories.find((each) => each.id === id)?.name ?? 'категория удалена'

  return (
    <section className="block brought" aria-label="Что принесла выписка">
      <h2>Что принесла выписка</h2>
      {mark ? (
        <OffSaved saved={saved} mark={mark} month={month} show={show} />
      ) : (
        <Saved saved={saved} month={month} show={show} />
      )}
      {largest && <Largest largest={largest} nameOf={nameOf} own={own} />}
      {place && <Place place={place} show={show} />}
      {grown && (
        <Part
          title={`Выросло: ${grown.row.categoryId === null ? 'Без категории' : nameOf(grown.row.categoryId)}`}
          value={show(grown.row.now)}
        >
          <p className="basis">
            {month}; обычно {show(grown.row.usual)}
            {spanWords(grown.row.usual, grown.running)} — по {grown.row.months}{' '}
            {plural(grown.row.months, ['месяцу', 'месяцам', 'месяцам'])}
            {grown.off.length > 0 && `; ${skippedWords(grown.off)}`}
          </p>
        </Part>
      )}
      {receipts > 0 && (
        <Part
          title={`${receipts} ${plural(receipts, ['чек нашёл', 'чека нашли', 'чеков нашли'])} свою операцию`}
        />
      )}
      <Link className="btn" to="/">
        Открыть «Месяц»
      </Link>
    </section>
  )
}

function Saved({ saved, month, show }: { saved: BroughtSaved; month: string; show: (amount: number) => string }) {
  const { report, pending, problem } = saved
  return (
    <Part
      title={`Отложено за ${month}`}
      value={report.saved === null ? <span className="muted">не посчитано</span> : show(report.saved)}
    >
      {problem !== null ? (
        <p className="basis">{problem}</p>
      ) : (
        <>
          <p className="basis">
            {rateWords(savingsRate(report))} — доход — по {basisWords(report.income)}, расход — по{' '}
            {basisWords(report.expense)}
          </p>
          {pending.length > 0 && <p className="basis">предварительно: {pending.join('; ')}</p>}
        </>
      )}
      <MissingNote list={[...report.income.missing, ...report.expense.missing]} />
    </Part>
  )
}

/** Месяц «не учитываю»: отложенного у него нет, как и на «Месяце», — только записанное, серым (Р-111). */
function OffSaved({
  saved: { report },
  mark,
  month,
  show,
}: {
  saved: BroughtSaved
  mark: Note
  month: string
  show: (amount: number) => string
}) {
  const { income, expense } = report
  const reason = mark.text.trim()
  const recorded = recordedWords(income, expense, show)
  return (
    <Part title={`Отложено за ${month}`} value={<span className="muted">не учитывается</span>}>
      {reason !== '' && <p className="basis">{reason}</p>}
      {recorded.length > 0 && <p className="basis">{recorded.join('; ')}</p>}
      <QuietMonth value>
        <MissingNote list={[...income.missing, ...expense.missing]} />
      </QuietMonth>
    </Part>
  )
}

function Largest({
  largest: { spend, noRate },
  nameOf,
  own,
}: {
  largest: BroughtLargest
  nameOf: (id: string) => string
  own: (money: Money) => string
}) {
  if (spend === null) {
    return (
      <Part title="Самая крупная трата" value={<span className="muted">не посчитано</span>}>
        <p className="basis">
          {noRate} {plural(noRate, ['трата', 'траты', 'трат'])} без курса не{' '}
          {plural(noRate, ['сравнивалась', 'сравнивались', 'сравнивались'])}
        </p>
      </Part>
    )
  }

  const { entry, money, payee } = spend
  const what = entry.categoryId === undefined ? (payee ?? 'без категории') : nameOf(entry.categoryId)
  const part = money.amount !== entry.money.amount || money.currency !== entry.money.currency
  return (
    <Part title="Самая крупная трата" value={own(money)}>
      <p className="basis">
        {what} · {formatDate(entry.date ?? '')}
        {part && ` · своя доля, вся операция — ${own(entry.money)}`}
        {noRate > 0 && `; ещё ${noRate} без курса не ${plural(noRate, ['сравнивалась', 'сравнивались', 'сравнивались'])}`}
      </p>
    </Part>
  )
}

function Place({ place, show }: { place: BroughtPlace; show: (amount: number) => string }) {
  const { name, count, amount, noRate, others } = place
  return (
    <Part title="Новое место" value={amount === null ? undefined : show(amount)}>
      <p className="basis">
        {name} · {count} {plural(count, ['раз', 'раза', 'раз'])}
        {noRate > 0 && (amount === null ? ', без курса' : `, из них без курса — ${noRate}`)}
        {others > 0 && `; и ещё ${others} ${plural(others, ['новое', 'новых', 'новых'])}`}
      </p>
    </Part>
  )
}
