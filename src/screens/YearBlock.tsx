import { useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import type { Account, Money, Person, Receipt } from '../app/model.ts'
import { staleOf } from '../modules/capital/capital.ts'
import { useCapital } from '../modules/capital/useCapital.ts'
import { nameOf } from '../modules/debts/records.ts'
import type { DebtsData } from '../modules/debts/summary.ts'
import { basisWords, isEmptySum, rateWords, type MonthData } from '../modules/ledger/month.ts'
import { skippedWords } from '../modules/ledger/month-off.ts'
import type { FullCapital } from '../summary/capital.ts'
import {
  nameOfMonth,
  runMonths,
  yearChoices,
  YEAR_PEOPLE,
  yearReport,
  type MonthRun,
  type NoRate,
  type YearCapital,
  type YearCategories,
  type YearOff,
  type YearPeople,
  type YearReport,
  type YearSaved,
  type YearSide,
  type YearTotals,
} from '../summary/year.ts'
import { formatDate, plural } from '../shared/core/dates.ts'
import { Fold } from '../shared/ui/Fold.tsx'
import { useAlarm } from './quiet.ts'

/** Как писать суммы: `show` — в валюте итогов, `own` — в валюте самой записи. */
type Shown = { show: (amount: number) => string; own: (money: Money) => string }

/**
 * «Год в деньгах» (Р-86) — блок «Месяца». Расчёт — `summary/year.ts`: год
 * складывает числа «Месяца», здесь — только слова. Снимков «Месяц» не читает,
 * поэтому за ними блок ходит сам и до них не показывает ничего: без снимков
 * не известно и то, какой год открыть.
 */
export function YearBlock({
  data,
  accounts,
  debts,
  receipts,
  names,
  now,
  show,
  own,
}: Shown & {
  data: MonthData
  accounts: readonly Account[]
  debts: DebtsData
  receipts: readonly Receipt[]
  /** Названия категорий учёта. */
  names: ReadonlyMap<string, string>
  now: string
}) {
  const alarm = useAlarm()
  const capital = useCapital()
  const [chosen, setChosen] = useState<number | null>(null)

  if (capital.status === 'loading') {
    return (
      <Fold id="month:year" title="Год в деньгах" folded>
        <p className="muted">Считаю…</p>
      </Fold>
    )
  }

  const input = { data, accounts, debts, receipts, balances: capital.data.balances }
  const { years, open } = yearChoices(input, now)
  const year = chosen !== null && years.includes(chosen) ? chosen : open
  const before = years.filter((each) => each < year).at(-1)
  const after = years.find((each) => each > year)

  return (
    <Fold id="month:year" title="Год в деньгах" summary={year} folded>
      <div className="row month-row">
        <button
          type="button"
          className="btn"
          aria-label="Прошлый год"
          disabled={before === undefined}
          onClick={() => before !== undefined && setChosen(before)}
        >
          ←
        </button>
        <b>{year}</b>
        <button
          type="button"
          className="btn"
          aria-label="Следующий год"
          disabled={after === undefined}
          onClick={() => after !== undefined && setChosen(after)}
        >
          →
        </button>
      </div>
      {capital.status === 'failed' && <p className={alarm}>Снимки не прочитались: {capital.error}</p>}
      <Year report={yearReport(input, year, now)} names={names} people={debts.people} show={show} own={own} />
    </Fold>
  )
}

function Year({
  report,
  names,
  people,
  show,
  own,
}: Shown & { report: YearReport; names: ReadonlyMap<string, string>; people: readonly Person[] }) {
  const { spent, special, dearest, totals, off } = report
  // Отмечен каждый месяц года — считать не из чего, и это не ноль (Р-109).
  const allOff = off !== null && report.months.length === 0

  return (
    <>
      {report.going && <p className="basis">Год ещё идёт.</p>}
      {off !== null && <Off off={off} show={show} own={own} />}
      {report.pending.length > 0 && <Runs head="Записано не до конца" list={report.pending} />}

      <Saved saved={report.saved} allOff={allOff} show={show} />

      <Part
        title="Потрачено"
        value={
          isEmptySum(spent) ? (
            <span className="muted">{spent.missing.length > 0 || off !== null ? 'не посчитано' : 'записей нет'}</span>
          ) : (
            show(spent.amount)
          )
        }
      >
        {isEmptySum(spent) && spent.missing.length === 0 && off !== null && (
          <p className="basis">{allOff ? ALL_OFF : 'в учитываемых месяцах трат нет'}</p>
        )}
        {!isEmptySum(spent) && (
          <p className="basis">
            по {basisWords(spent)}
            {isEmptySum(special) ? '; особых трат нет' : `; из этой суммы особые траты — ${show(special.amount)}`}
          </p>
        )}
        {report.hints > 0 && (
          <p className="basis">
            {report.hints} {plural(report.hints, ['операция похожа', 'операции похожи', 'операций похожи'])} на перевод
            другу и пока не {plural(report.hints, ['связана', 'связаны', 'связаны'])}: одна трата могла войти в расход
            дважды. Связать — в «Из чего это вышло» того месяца.
          </p>
        )}
        <Lacks what="Доход" list={report.noRate.income} forms={OPERATION_FORMS} own={own} />
        <Lacks what="Расход" list={report.noRate.expense} forms={OPERATION_FORMS} own={own} />
        <Lacks what="Ваша доля в тратах, за которые платил другой," list={report.noRate.friends} forms={SPEND_FORMS} own={own} />
      </Part>

      <Totals title="Итоги прежней таблицы" totals={totals.expense} aside="«Потрачено»" show={show} own={own} />
      <Totals title="Итоги прежней таблицы: доход" totals={totals.income} aside="«Отложено»" show={show} own={own} />
      {totals.crossing.map((each) => (
        <p key={each.id} className="basis">
          Итог {each.kind === 'income' ? 'дохода' : 'расхода'} {formatDate(each.from)} — {formatDate(each.to)},{' '}
          {own(each.money)}: сколько из него в этом году, неизвестно. Никуда не прибавлен.
        </p>
      ))}

      {dearest && (
        <Part title="Самый дорогой месяц" value={show(dearest.report.expense.amount)}>
          <p className="basis">
            {dearest.soFar && 'пока '}
            {runMonths({ from: dearest.report.month, to: dearest.report.month })};{' '}
            {isEmptySum(dearest.report.specialExpense)
              ? 'особых трат в нём нет'
              : `из этой суммы особые траты — ${show(dearest.report.specialExpense.amount)}`}
          </p>
        </Part>
      )}

      <Categories list={report.categories} names={names} show={show} />
      <CapitalPart capital={report.capital} show={show} />
      {report.people && <People list={report.people} people={people} off={off !== null} show={show} own={own} />}
    </>
  )
}

const ALL_OFF = 'все месяцы не учитываются'

/** Каких месяцев в числах года нет и сколько в них записано (Р-109): записанное не пропало. */
function Off({ off, show, own }: Shown & { off: YearOff }) {
  const parts = [
    ...(isEmptySum(off.income) ? [] : [`доход — ${show(off.income.amount)}`]),
    ...(isEmptySum(off.expense) ? [] : [`расход — ${show(off.expense.amount)}`]),
  ]
  const there = off.months.length === 1 ? 'в нём' : 'в них'
  return (
    <>
      <p className="basis">
        {skippedWords(off.months, { name: nameOfMonth })}
        {parts.length > 0
          ? `; ${there} записано: ${parts.join(', ')} — в «Отложено», «Потрачено» и категории не вошло`
          : off.noRate.length === 0 && `; операций ${there} нет`}
      </p>
      <Lacks what="В неучтённых месяцах" list={off.noRate} forms={['запись', 'записи', 'записей']} own={own} />
    </>
  )
}

/** Раздел года: название и число в одной строке, основание — под ними во всю ширину. Он же — строка «Что принесла выписка». */
export function Part({ title, value, children }: { title: string; value?: ReactNode; children?: ReactNode }) {
  return (
    <div className="year-part">
      <h3 className="year-part__head">
        <span>{title}</span>
        {value !== undefined && <b>{value}</b>}
      </h3>
      {children}
    </div>
  )
}

/** «Не вошли: январь — февраль — расход записан итогом за период; март — записей нет». */
function Runs({ head, list }: { head: string; list: readonly MonthRun[] }) {
  return (
    <div className="basis">
      {head}:
      <ul className="year-runs">
        {list.map((each) => (
          <li key={each.from}>
            {runMonths(each)}: {each.text}
          </li>
        ))}
      </ul>
    </div>
  )
}

function Saved({ saved, allOff, show }: { saved: YearSaved; allOff: boolean; show: Shown['show'] }) {
  return (
    <Part
      title="Отложено"
      value={saved.amount === null ? <span className="muted">не посчитано</span> : show(saved.amount)}
    >
      {saved.amount !== null && (
        <p className="basis">
          {rateWords(saved.rate)} — по {saved.months} {plural(saved.months, ['месяцу', 'месяцам', 'месяцам'])}: доход{' '}
          {show(saved.income.amount)}, расход {show(saved.expense.amount)}
        </p>
      )}
      {allOff && <p className="basis">{ALL_OFF}</p>}
      {saved.skipped.length > 0 && (
        <Runs head={saved.amount === null ? 'Считать не из чего' : 'Не вошли'} list={saved.skipped} />
      )}
      {saved.partly.length > 0 && (
        <p className="basis">
          Часть дней записана итогом за период, и расход этих дней сюда не вошёл:{' '}
          {saved.partly
            .map((each) => `${runMonths({ from: each.month, to: each.month })} — ${each.days} из ${each.of}`)
            .join(', ')}
          .
        </p>
      )}
    </Part>
  )
}

const OPERATION_FORMS: [string, string, string] = ['операция', 'операции', 'операций']
const SPEND_FORMS: [string, string, string] = ['трата', 'траты', 'трат']
const TOTAL_FORMS: [string, string, string] = ['итог', 'итога', 'итогов']

/** Чего в числе нет из-за курса: валюта, сколько таких и на сколько (Р-04). */
function Lacks({
  what,
  list,
  forms,
  own,
}: {
  what: string
  list: readonly NoRate[]
  forms: [string, string, string]
  own: Shown['own']
}) {
  const alarm = useAlarm()
  if (list.length === 0) return null
  return (
    <p className={alarm}>
      {what} без курса — не вошло:{' '}
      {list
        .map((each) => `${each.currency}, ${each.count} ${plural(each.count, forms)} на ${own(each)}`)
        .join('; ')}
      .
    </p>
  )
}

function Totals({
  title,
  totals,
  aside,
  show,
  own,
}: Shown & { title: string; totals: YearTotals | null; aside: string }) {
  if (!totals) return null
  return (
    <Part
      title={title}
      value={isEmptySum(totals.sum) ? <span className="muted">не посчитано</span> : show(totals.sum.amount)}
    >
      <p className="basis">
        {totals.count} {plural(totals.count, TOTAL_FORMS)} за период, с {formatDate(totals.from)} по{' '}
        {formatDate(totals.to)}. По месяцам {plural(totals.count, ['не делится', 'не делятся', 'не делятся'])} и к{' '}
        {aside} {plural(totals.count, ['не прибавлен', 'не прибавлены', 'не прибавлены'])}: операции тех же дней могут
        быть частью итога.
      </p>
      <Lacks what="Итог" list={totals.noRate} forms={TOTAL_FORMS} own={own} />
    </Part>
  )
}

/** Строка списка: название с основанием слева, сумма справа. */
function Row({ name, basis, amount }: { name: string; basis?: string; amount: string }) {
  return (
    <li className="line">
      <div className="line__main">
        {name}
        {basis && <div className="basis">{basis}</div>}
      </div>
      <div>{amount}</div>
    </li>
  )
}

function Categories({
  list: { top, none, rest },
  names,
  show,
}: {
  list: YearCategories
  names: ReadonlyMap<string, string>
  show: Shown['show']
}) {
  if (top.length === 0 && none === null) return null
  return (
    <Part title="Главные категории">
      <p className="basis">вместе с особыми тратами; строки складываются в «Потрачено»</p>
      <ul className="plain spend-parts">
        {top.map(({ categoryId, sum }) => (
          <Row
            key={categoryId}
            name={names.get(categoryId) ?? 'категория удалена'}
            basis={`по ${basisWords(sum)}`}
            amount={show(sum.amount)}
          />
        ))}
        {none && <Row name="Без категории" basis={`по ${basisWords(none)}`} amount={show(none.amount)} />}
        {rest && (
          <Row
            name={`остальное — ${rest.count} ${plural(rest.count, ['категория', 'категории', 'категорий'])}`}
            basis={`по ${basisWords(rest.sum)}`}
            amount={show(rest.sum.amount)}
          />
        )}
      </ul>
    </Part>
  )
}

/** «+1 200 ₽», «−300 ₽»: знак — часть ответа. */
function signed(amount: number, show: Shown['show']): string {
  if (amount === 0) return show(0)
  return `${amount > 0 ? '+' : '−'}${show(Math.abs(amount))}`
}

function CapitalPart({ capital, show }: { capital: YearCapital; show: Shown['show'] }) {
  if (capital.kind === 'none') {
    return (
      <Part title="Капитал">
        <p className="basis">
          сравнить не с чем:{' '}
          {capital.date === null ? 'снимков к этому году нет' : `снимок один — ${formatDate(capital.date)}`}
        </p>
      </Part>
    )
  }

  const { change, share } = capital
  const { from, to } = change
  const fresh = change.rows.flatMap((each) => (each.kind === 'new' ? [each] : []))
  return (
    <Part title="Капитал" value={signed(change.change, show)}>
      <p className="basis">
        было {show(from.net)} на {formatDate(from.date)}, стало {show(to.net)} на {formatDate(to.date)}
        {share !== null &&
          ` — ${share < 0 ? 'меньше' : 'больше'} на ${Math.abs(share * 100).toLocaleString('ru-RU', { maximumFractionDigits: 1 })}%`}
      </p>
      {fresh.map((each) => (
        <p key={each.account.id} className="basis">
          из них {show(each.amount)} — счёт «{each.account.name}»: на {formatDate(from.date)} его снимка ещё не было
        </p>
      ))}
      <CapitalNotes capital={from} />
      <CapitalNotes capital={to} />
      {to.without.length > 0 && (
        <p className="basis">без снимка, в итог не входят: {to.without.map((each) => each.name).join(', ')}</p>
      )}
      <p className="basis">Не то же, что отложено: здесь и курс, и долги, и прошедшее мимо записей.</p>
    </Part>
  )
}

/** Оговорки одной из двух точек — словами «Капитала»: старые снимки и чего нет без курса. */
function CapitalNotes({ capital }: { capital: FullCapital }) {
  const alarm = useAlarm()
  const stale = staleOf(capital)
  return (
    <>
      {stale.length > 0 && (
        <p className="basis">
          на {formatDate(capital.date)} — по старым снимкам:{' '}
          {stale.map((each) => `${each.account.name} — ${formatDate(each.date)}`).join(', ')}
        </p>
      )}
      {capital.missing.length > 0 && (
        <p className={alarm}>
          Вне итога — нет курса на {formatDate(capital.date)}:{' '}
          {capital.missing
            .map((each) => `${each.currency}, ${each.count} ${plural(each.count, ['позиция', 'позиции', 'позиций'])}`)
            .join('; ')}
          .
        </p>
      )}
    </>
  )
}

function People({
  list,
  people,
  off,
  show,
  own,
}: Shown & {
  list: YearPeople
  people: readonly Person[]
  /** В году есть неучтённые месяцы: здесь они есть, а в «Потрачено» — нет (Р-109). */
  off: boolean
}) {
  if (list.kind === 'no-self') {
    return (
      <Part title="Кто за кого платил">
        <p className="basis">
          неизвестно: в <Link to="/debts">«Долгах»</Link> никто не отмечен «это я»
        </p>
      </Part>
    )
  }

  const { paid, unlinked, covered } = list
  return (
    <Part title="Кто за кого платил">
      <Side title="Вы платили за других" side={paid} people={people} show={show} own={own}>
        <p className="basis">чужие доли в тратах комнат, где платили вы</p>
        {unlinked > 0 && (
          <p className="basis">
            у {unlinked} {plural(unlinked, ['траты', 'трат', 'трат'])} операция не связана: если она загружена,
            в «Потрачено» вошла вся сумма, с чужими долями
          </p>
        )}
      </Side>
      <Side title="За вас платили другие" side={covered} people={people} show={show} own={own}>
        <p className="basis">ваши доли; в «Потрачено» они уже есть</p>
      </Side>
      {off && <p className="basis">Неучтённые месяцы здесь считаются, а в «Потрачено» их нет.</p>}
      <p className="basis">
        Это не долг: вернули ли — в <Link to="/debts">«Долгах»</Link>. Разовые долги и возвраты сюда не идут.
      </p>
    </Part>
  )
}

function Side({
  title,
  side,
  people,
  show,
  own,
  children,
}: Shown & { title: string; side: YearSide; people: readonly Person[]; children: ReactNode }) {
  if (side.people.length === 0 && side.noRate.length === 0) return null
  const rest = side.people.slice(YEAR_PEOPLE)
  return (
    <div className="year-side">
      <div className="year-part__head">
        <span>{title}</span>
        <b>{side.people.length === 0 ? <span className="muted">не посчитано</span> : show(side.total)}</b>
      </div>
      {children}
      <ul className="plain spend-parts">
        {side.people.slice(0, YEAR_PEOPLE).map((each) => (
          <Row key={each.personId} name={nameOf(people, each.personId)} amount={show(each.amount)} />
        ))}
        {rest.length > 0 && (
          <Row name={`и ещё ${rest.length}`} amount={show(rest.reduce((all, each) => all + each.amount, 0))} />
        )}
      </ul>
      <Lacks what="Доли" list={side.noRate} forms={['доля', 'доли', 'долей']} own={own} />
    </div>
  )
}
