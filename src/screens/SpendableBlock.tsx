import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import type { Account, Money } from '../app/model.ts'
import type { Recorded } from '../modules/ledger/entries.ts'
import { basisWords, isEmptySum, provisional, type MonthReport } from '../modules/ledger/month.ts'
import {
  coveredWords,
  dayMonth,
  expectedWords,
  overspentWords,
  type Spendable,
  type SpendLeftOut,
  type SpendNumber,
  type SpendProblem,
} from '../modules/ledger/spendable.ts'
import { days, formatDate, lastDayOf } from '../shared/core/dates.ts'
import { Fold } from '../shared/ui/Fold.tsx'
import { MissingNote } from './MissingNote.tsx'

/**
 * «Можно тратить до конца месяца» (Р-84) — блок «Месяца» под «Отложено».
 * Расчёт — `modules/ledger/spendable.ts`; здесь — строки, которые складываются
 * в число заголовка, и день, на который оно верно.
 */
export function SpendableBlock({
  spend,
  report,
  goal,
  recorded,
  paused,
  now,
  base,
  show,
  own,
}: {
  spend: Spendable
  report: MonthReport
  goal: number | null
  recorded: Recorded | null
  paused: readonly Account[]
  now: string
  base: string
  /** Сумма расчёта — в валюте итогов. */
  show: (amount: number) => string
  /** Сумма записи — в своей валюте. */
  own: (money: Money) => string
}) {
  const covered = coveredWords(report)
  return (
    <Fold
      id="month:spendable"
      title="Можно тратить до конца месяца"
      summary={spend.problem === null ? <b>{show(spend.amount)}</b> : <span className="muted">не посчитано</span>}
    >
      {spend.problem === null ? (
        <>
          <PerDay spend={spend} show={show} />
          <Parts spend={spend} report={report} goal={goal} base={base} show={show} own={own} />
          {spend.waitingIncome.amount > 0 && (
            <p className="basis">
              дохода в расчёте — {show(spend.income)}, из них {show(spend.waitingIncome.amount)} ещё не пришли
            </p>
          )}
          <Through from={spend.from} recorded={recorded} paused={paused} now={now} />
          {covered !== null && <p className="basis">{covered}</p>}
          <MissingNote list={[...report.income.missing, ...report.expense.missing]} />
        </>
      ) : (
        <p className="error">{problemText(spend.problem, recorded)}</p>
      )}
      <LeftOut left={spend.left} own={own} />
    </Fold>
  )
}

/** Сколько это в день — или на сколько уже больше. */
function PerDay({ spend, show }: { spend: SpendNumber; show: (amount: number) => string }) {
  const over = overspentWords(spend, show)
  if (over !== null || spend.perDay === null) return <p className="error">{over}</p>

  const last = lastDayOf(spend.from.slice(0, 7))
  const span = spend.from === last ? dayMonth(last) : `с ${dayMonth(spend.from)} по ${dayMonth(last)}`
  return (
    <p>
      По <b>{show(spend.perDay)}</b> в день — {days(spend.days)}, {span}
    </p>
  )
}

/** Слагаемые: вместе дают ровно число заголовка. Нулевых строк нет. */
function Parts({
  spend,
  report,
  goal,
  base,
  show,
  own,
}: {
  spend: SpendNumber
  report: MonthReport
  goal: number | null
  base: string
  show: (amount: number) => string
  own: (money: Money) => string
}) {
  const { waitingIncome, waitingExpense } = spend
  const special = isEmptySum(report.specialExpense) ? '' : ', вместе с особыми'
  const rows = [
    { name: 'Доход', amount: report.income.amount, basis: `по ${basisWords(report.income)}` },
    { name: 'Ещё ждём доход', amount: waitingIncome.amount, basis: expectedWords(waitingIncome.list, base, own) },
    { name: 'Расход', amount: -report.expense.amount, basis: `по ${basisWords(report.expense)}${special}` },
    { name: 'Ещё ждут оплаты', amount: -waitingExpense.amount, basis: expectedWords(waitingExpense.list, base, own) },
    { name: 'Цель', amount: -spend.goal, basis: `отложить ${Math.round((goal ?? 0) * 100)}% этого дохода` },
  ]

  return (
    <ul className="plain spend-parts">
      {rows
        .filter((each) => each.amount !== 0)
        .map((each) => (
          <li key={each.name} className="line">
            <div className="line__main">
              {each.name}
              <div className="basis">{each.basis}</div>
            </div>
            <div>
              {each.amount < 0 ? '−' : '+'}
              {show(Math.abs(each.amount))}
            </div>
          </li>
        ))}
    </ul>
  )
}

/** На какой день число верно — и чего в нём ещё нет. */
function Through({
  from,
  recorded,
  paused,
  now,
}: {
  /** Первый день после записанных. */
  from: string
  recorded: Recorded | null
  paused: readonly Account[]
  now: string
}) {
  const behind = recorded !== null && recorded.day < now
  const parts = [
    recorded === null
      ? `по данным на ${formatDate(now)} — по календарю: выписок, задающих срок, нет`
      : `по данным на ${formatDate(behind ? recorded.day : now)} — по счёту «${recorded.account.name}»`,
    ...(behind ? [`траты по выписке с ${dayMonth(from)} сюда ещё не вошли`] : []),
    ...provisional(null, null, paused),
  ]
  return <p className="basis">{parts.join('; ')}</p>
}

/** Регулярные, которые в число не вошли, — каждая с причиной (Р-04). */
function LeftOut({ left, own }: { left: SpendLeftOut; own: (money: Money) => string }) {
  return (
    <>
      {left.unsure.map((each) => (
        <p key={each.id} className="basis">
          Доход «{each.name}» {own(each.expected)} не прибавлен: возможно, уже пришёл — отметьте операцию регулярной
          в <Link to="/entries">«Операциях»</Link>.
        </p>
      ))}
      {left.noRate.map((each) => (
        <p key={each.id} className="error">
          Регулярная «{each.name}» {own(each.expected)} не вошла: нет курса {each.expected.currency} на сегодня.
        </p>
      ))}
      {left.noCategory.map((each) => (
        <p key={each.id} className="error">
          Регулярная «{each.name}» {own(each.expected)} не вошла: её категория удалена, и расход это или доход —
          неизвестно. Поправьте в <Link to="/books">«Счетах и категориях»</Link>.
        </p>
      ))}
    </>
  )
}

function problemText(problem: SpendProblem, recorded: Recorded | null): ReactNode {
  switch (problem) {
    case 'covered':
      return (
        'Расход за этот месяц записан итогом за период, а не по дням: сколько потрачено именно в этом месяце, ' +
        'неизвестно, и сколько осталось — тоже.'
      )
    case 'not-recorded':
      return (
        <>
          Записи доведены только по{' '}
          {recorded === null ? 'прошлый месяц' : `${formatDate(recorded.day)} — по счёту «${recorded.account.name}»`}, за
          этот месяц их нет: <Link to="/import">загрузите выписку</Link>.
        </>
      )
    case 'no-income':
      return (
        <>
          Дохода за месяц нет, и ждать его не из чего: заведите регулярный доход в{' '}
          <Link to="/books">«Счетах и категориях»</Link>.
        </>
      )
    case 'no-rate':
      return 'Доход — в валюте, у которой нет курса: считать не из чего. «Подтянуть курсы» — ниже.'
  }
}
