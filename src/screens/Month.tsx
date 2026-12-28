import { useState } from 'react'
import { Link } from 'react-router-dom'
import { CHANGES } from '../changes.ts'
import { db } from '../app/core.ts'
import type {
  Account,
  Category,
  Currency,
  Entry,
  GoodsCategory,
  Money,
  Note,
  Person,
  Receipt,
  SpecialPeriod,
} from '../app/model.ts'
import { SYNCED_STORES } from '../app/model.ts'
import { baseCurrencyOf, readProfile } from '../modules/ledger/profile.ts'
import { monthRecorded, pausedIn, type Recorded } from '../modules/ledger/entries.ts'
import { needed, rareIds, type Need } from '../modules/ledger/need.ts'
import { dueThisMonth } from '../modules/ledger/recurring.ts'
import { monthReportText } from '../modules/ledger/report.ts'
import { nameOf } from '../modules/debts/records.ts'
import { type DebtsData } from '../modules/debts/summary.ts'
import { useDebts } from '../modules/debts/useDebts.ts'
import { debtsForReport } from '../summary/debts-report.ts'
import { entrySnippet } from '../summary/entry-merge.ts'
import { hintsOfMonth, hintToWrite, transferHints, type TransferHint } from '../summary/friend-shares.ts'
import { monthData } from '../summary/month-data.ts'
import {
  createToWrite,
  entryChoices,
  linkToWrite,
  OPERATION_FORMS,
  RECEIPT_DAYS,
  unlinkedReceipts,
  withoutGoneEntries,
} from '../summary/receipt-links.ts'
import { ownLines, paidByOthers } from '../summary/receipt-split.ts'
import { receiptAccounts } from '../modules/receipts/import.ts'
import { useReceipts } from '../modules/receipts/useReceipts.ts'
import { incomeNotEntered, type RecurringData } from '../modules/ledger/recurring.ts'
import { monthOff, skippedWords } from '../modules/ledger/month-off.ts'
import { useLedger } from '../modules/ledger/useLedger.ts'
import { useEntries } from '../modules/ledger/useEntries.ts'
import { useMonthOff } from '../modules/ledger/useMonthOff.ts'
import { useRates } from '../modules/ledger/useRates.ts'
import { useSpecials } from '../modules/ledger/useSpecials.ts'
import { specialProblem, specialTitle, specialToWrite } from '../modules/ledger/specials.ts'
import {
  againstUsual,
  barTitle,
  basisWords,
  BY_PERIOD,
  deltaWords,
  droppedWords,
  isEmptySum,
  monthlyExpenses,
  monthReport,
  monthSpecials,
  noUsualWords,
  observations,
  onlyShareNote,
  growthByCategory,
  growthOf,
  GROWTH_MIN,
  GROWTH_MONTHS,
  overUsual,
  OVER_USUAL_MIN,
  provisional,
  RATE_DATES_MAX,
  ratesToAsk,
  rateWords,
  savingsRate,
  sharesApart,
  spanBasis,
  spanWords,
  usualMonth,
  type Missing,
  type MonthData,
  type CategoryGrowth,
  type Growth,
  type MonthBar,
  type MonthReport,
  type MonthSpecials,
  type Observation,
  type OverUsualReport,
  type Running,
  type Sum,
  type Usual,
} from '../modules/ledger/month.ts'
import { spendable } from '../modules/ledger/spendable.ts'
import { findCurrency, formatMoney } from '../modules/money/money.ts'
import { RATE_SOURCE } from '../modules/money/currency-api.ts'
import { RATE_MAX_AGE_DAYS } from '../modules/money/rates.ts'
import { addMonths, days, formatDate, formatMonth, MONTHS_SHORT, monthOf, nowIso, plural, today } from '../shared/core/dates.ts'
import { ulid } from '../shared/core/id.ts'
import { BarChart, type BarItem } from '../shared/ui/BarChart.tsx'
import { DemoOffer } from '../shared/ui/Demo.tsx'
import { EditedNote } from '../shared/ui/EditedNote.tsx'
import type { FieldNames } from '../shared/ui/edited.ts'
import { Fold } from '../shared/ui/Fold.tsx'
import { Nearby } from '../shared/ui/Nearby.tsx'
import { notSaved, useOnce } from '../shared/ui/once.ts'
import { AskAiLink } from '../shared/screens/AskAi.tsx'
import { WhatsNew } from '../shared/screens/WhatsNew.tsx'
import { useFirstRun } from '../shared/screens/useFirstRun.ts'
import { useWhatsNew } from '../shared/screens/useWhatsNew.ts'
import { Basket } from './Basket.tsx'
import { FetchRates } from './FetchRates.tsx'
import { MissingNote } from './MissingNote.tsx'
import { MonthOff } from './MonthOff.tsx'
import { QuietMonth, useAlarm } from './quiet.ts'
import { freshDebts, ReceiptSplit } from './ReceiptSplit.tsx'
import { SpendableBlock } from './SpendableBlock.tsx'
import { closing, FORM } from './typed.ts'
import { useEdited, useHold, useOpenedRows } from './useEdited.ts'
import { Welcome } from './Welcome.tsx'
import { YearBlock } from './YearBlock.tsx'

/** Сколько месяцев показывают столбики. */
const BARS = 12

/**
 * Главный экран — «Месяц»: сколько отложено и хватает ли дохода (Р-07).
 *
 * Каждое число идёт с основанием: по скольким записям оно посчитано и чего
 * в нём не хватает. Число без основания здесь хуже, чем его отсутствие:
 * ему верят, а проверить нечем.
 *
 * Расчёт — в `modules/ledger/month.ts`, чистыми функциями с тестами. Этот
 * файл только показывает.
 */
export function Month() {
  const base = useFirstRun(SYNCED_STORES)
  const whatsNew = useWhatsNew(base, CHANGES)
  const ledger = useLedger()
  const entries = useEntries()
  const rates = useRates()
  const debts = useDebts()
  const specials = useSpecials()
  const receipts = useReceipts()
  const marks = useMonthOff()
  const [month, setMonth] = useState(() => monthOf(today()))

  // Без отметок (Р-107) отмеченный месяц мигнул бы красным. Без периодов особый расход посчитался бы только по флагу (Р-55), а без
  // долгов и чеков операция за компанию — целиком (Р-31, Р-69): число вышло
  // бы уверенным и другим, поэтому их ждут, как и записи.
  const busy =
    ledger.status === 'loading' ||
    entries.status === 'loading' ||
    rates.status === 'loading' ||
    debts.status === 'loading' ||
    receipts.status === 'loading' ||
    specials.status === 'loading' ||
    marks.status === 'loading'
  const profile = readProfile(ledger.data.profile)

  // Валюта итогов: из настроек, а если их нет — первая заведённая (Р-41).
  // Приложение доходит до записей и без настроек: валюта, счёт и операции
  // приезжают одним файлом импорта. Упереться после этого в пустой экран
  // значило бы довести человека до данных и не ответить на вопрос.
  const currency = baseCurrencyOf(profile, ledger.data.currencies)

  return (
    <>
      <header className="screen-head">
        <div className="screen-head__row">
          <h1>Месяц</h1>
          <div className="screen-head__tools">
            <Link className="gear" to="/books" aria-label="Счета и категории">
              ₽
            </Link>
            <Link className="gear" to="/help" aria-label="Справка">
              ?
            </Link>
            <AskAiLink />
            <Link className="gear" to="/settings" aria-label="Настройки">
              ⚙
            </Link>
          </div>
        </div>
      </header>

      {/* Первый запуск: демо — один раз и только устройству без токена «семья»
          (Я-45 «FamilyCore»), затем приветствие, пока база пуста и его не закрыли. */}
      <DemoOffer own={SYNCED_STORES} />
      {base.welcome && <Welcome onDone={base.dismissWelcome} empty={base.empty} />}

      {/* Над месяцем, а не вместо него (Р-85). В демо не показывается: демо-база
          с записями, но без отметки о прочитанном, и «новым» было бы всё. */}
      {!db.demo && whatsNew.show.length > 0 && <WhatsNew changes={whatsNew.show} onDone={whatsNew.dismiss} />}

      {busy && <p className="muted">Считаю…</p>}

      {!busy && 'pick' in currency && (
        <p className="muted">
          {currency.pick.length === 0
            ? 'Считать пока нечего: ни одной валюты не заведено. Начните со '
            : 'Валют заведено несколько, и надо выбрать, в какой считать итоги. Это '}
          <Link to="/books">{currency.pick.length === 0 ? 'счетов и категорий' : 'настройки учёта'}</Link>
          {currency.pick.length === 0 ? ' — там же заводятся валюты.' : '.'}
        </p>
      )}

      {!busy && 'code' in currency && (
        <>
          {currency.from === 'only' && (
            <p className="basis">
              Итоги считаются в {currency.code} — это единственная заведённая валюта. Станет больше —
              основную выбирают в <Link to="/books">настройках учёта</Link>.
            </p>
          )}
          {currency.from === 'first' && (
            <p className="basis">
              Итоги считаются в {currency.code} — это первая заведённая валюта. Сменить — в{' '}
              <Link to="/books">настройках учёта</Link>.
            </p>
          )}
          <Report
            month={month}
            onMonth={(next) => closing([FORM.monthOff], () => setMonth(next))}
            mark={monthOff(marks.all, month)}
            // Доли связанных операций (Р-31), в том числе по разделённым
            // чекам (Р-69), доли в тратах, за которые платил другой (Р-74),
            // особые периоды (Р-55) и неучтённые месяцы (Р-109) сводит
            // сводка: учёт про комнаты и чеки не знает.
            data={monthData({
              entries: entries.all,
              currencies: ledger.data.currencies,
              rates: rates.all,
              base: currency.code,
              debts: debts.data,
              receipts: receipts.all,
              specials: specials.all,
              notes: marks.all,
            })}
            goal={profile?.savingsGoal ?? null}
            names={new Map(ledger.data.categories.map((each) => [each.id, each.name]))}
            waiting={{
              recurring: ledger.data.recurring,
              categories: ledger.data.categories,
              accounts: ledger.data.accounts,
              entries: entries.all,
            }}
            accounts={ledger.data.accounts}
            debts={debts.data}
            // Операцию чека удалили — дальше он везде «без операции».
            receipts={withoutGoneEntries(receipts.all, entries.all)}
            goods={receipts.goods}
          />
        </>
      )}
    </>
  )
}

function Report({
  month,
  onMonth,
  mark,
  data,
  goal,
  names,
  waiting,
  accounts,
  debts,
  receipts,
  goods,
}: {
  month: string
  onMonth: (month: string) => void
  /**
   * Отметка «месяц не учитывается» (Р-107): записанное видно, а сроков,
   * сравнений и красного нет — исправить в таком месяце нечего.
   */
  mark: Note | null
  data: MonthData
  goal: number | null
  names: Map<string, string>
  waiting: RecurringData
  accounts: readonly Account[]
  debts: DebtsData
  /**
   * Чеки (Р-63): «Месяц» показывает те, что без операции. В числа входит
   * только деление: операция разделённого чека — своей долей (Р-69).
   */
  receipts: readonly Receipt[]
  /** Товарные категории — названия строк «Корзины» (Р-66). */
  goods: readonly GoodsCategory[]
}) {
  const now = today()
  // По какое число доведены записи — тем же правилом, каким промпт импорта
  // решает, с какого дня брать выписку (Р-24). Календарь и записи расходятся,
  // и сравнивать надо по записанному. Счёт на паузе срок не задаёт, но
  // называется рядом (Р-62).
  const { recorded, paused: pausedAll } = monthRecorded(accounts)
  const paused = `${month}-01` <= now ? pausedIn(pausedAll, month) : []
  const report = monthReport(data, month, now, recorded?.day ?? null)
  const pending = provisional(report.running, recorded, paused)
  // Платежи по неежемесячным шаблонам выносятся из обычного месяца: они
  // вернутся долей в необходимом доходе (Р-27).
  const needData = { ...data, recurring: waiting.recurring, categories: waiting.categories }
  const rare = rareIds(needData, month)
  const seen = observations(data, month, { without: rare, running: report.running })
  const usual = usualMonth(seen.list, seen.missing)
  // Старые итоги таблицы в расчёт не идут — и сказано сколько (Р-92).
  const old = usual === null ? null : droppedWords(usual, seen.dropped)
  const need = needed(usual, needData, month, goal, seen.periodsUncleaned, now)
  // Рост смотрит дальше обычного месяца: ему нужны обе половины окна (Р-28).
  const long = observations(data, month, { count: GROWTH_MONTHS, without: rare })
  const growth = growthOf(long.list)
  const byCategory = growthByCategory(data, month, { without: rare })
  const over = overUsual(data, month, { today: now, through: recorded?.day ?? null })
  const bars = monthlyExpenses(data, month, BARS)
  const shareNote = onlyShareNote(bars)
  // Каких месяцев в сравнениях нет: человек отметил их сам (Р-109).
  const offUsual = skippedWords(seen.off)
  const offBars = skippedWords(bars.filter((each) => each.off).map((each) => each.month))
  const specials = monthSpecials(data, month)
  const off = mark !== null
  // Сколько ещё можно потратить (Р-84) — только у текущего месяца, который учитывается.
  const spend = off ? null : spendable({ data, waiting, report, goal, today: now, through: recorded?.day ?? null })

  const show = (amount: number) =>
    formatMoney({ amount, currency: data.base }, findCurrency(data.currencies, data.base))
  // Сумма записи, а не расчёта, — в своей валюте: пересчёта в ней не было.
  const own = (money: Money) => formatMoney(money, findCurrency(data.currencies, money.currency))

  return (
    <QuietMonth value={off}>
      <div className="row month-row">
        <button type="button" className="btn" onClick={() => onMonth(addMonths(month, -1))} aria-label="Прошлый месяц">
          ←
        </button>
        <b>{formatMonth(month)}</b>
        <button type="button" className="btn" onClick={() => onMonth(addMonths(month, 1))} aria-label="Следующий месяц">
          →
        </button>
      </div>

      {/* Вносят каждый день, отчёт читают раз в месяц (Р-104): кнопки — раньше
          предупреждения о сроке, оно бывает в пол-экрана. */}
      {receiptAccounts(accounts).length > 0 && (
        <div className="row row--wrap enter-row">
          <Link className="btn btn--primary" to="/entries?add=1">
            Внести трату
          </Link>
          <Link className="btn" to="/receipts">
            Чек
          </Link>
        </div>
      )}

      {!off && (
        <>
          <RunningNote running={report.running} recorded={recorded} />
          <PausedNote paused={paused} none={recorded === null} />
        </>
      )}

      {/* Главный ответ — первым. Всё остальное объясняет его. */}
      <div className="block">
        {!off && (
          <>
            <h2>Отложено</h2>
            {report.savedProblem === 'covered' ? (
              <p className="error">
                Расход за этот месяц записан итогом за период, а не по дням. Сколько отложено именно в этом
                месяце, посчитать нельзя: помесячно расход неизвестен. Числа периода — ниже.
              </p>
            ) : report.savedProblem === 'no-income' ? (
              <p className="error">
                Доход за этот месяц не внесён — считать не из чего. Это не ноль: ноль значил бы, что вы ничего
                не заработали.
              </p>
            ) : (
              <>
                {/* Сюда попадаем только когда `savedProblem` пуст, а значит
                    отложенное посчитано: причина его отсутствия разобрана выше. */}
                <p className="big">{show(report.saved ?? 0)}</p>
                <p className="basis">
                  {rateWords(savingsRate(report))} — {basis(report.income, 'доход')},{' '}
                  {basis(report.expense, 'расход')}
                </p>
                {pending.length > 0 && <p className="basis">предварительно: {pending.join('; ')}</p>}
                {goal !== null && report.savingsRate !== null && savingsRate(report).kind === 'share' && (
                  <p className="basis">
                    {report.savingsRate >= goal
                      ? pending.length > 0
                        ? `цель — ${percent(goal)}, и пока она взята: месяц записан не до конца`
                        : `цель — ${percent(goal)}, и в этом месяце она взята`
                      : `цель — ${percent(goal)}: ${pending.length > 0 ? 'пока ' : ''}до неё не хватает ${show(Math.round(report.income.amount * goal) - (report.saved ?? 0))}`}
                  </p>
                )}
              </>
            )}
            <WaitingIncome data={waiting} month={month} running={report.running} show={own} names={names} />
          </>
        )}
        {/* Одна на оба вида: набранная причина переживает отметку с другого устройства. */}
        <MonthOff key={month} month={month} mark={mark} now={now} />
      </div>

      {spend !== null && (
        <SpendableBlock
          spend={spend}
          report={report}
          goal={goal}
          recorded={recorded}
          paused={paused}
          now={now}
          base={data.base}
          show={show}
          own={own}
        />
      )}

      {/* Год складывается из месяцев (Р-86); какой месяц выбран выше, ему всё равно. */}
      <YearBlock
        data={data}
        accounts={accounts}
        debts={debts}
        receipts={receipts}
        names={names}
        now={now}
        show={show}
        own={own}
      />

      {/* Кто зовёт из соседних приложений (Р-85): под главным ответом и только
          у нынешнего месяца — повод сегодняшний, к прошлым он не относится. */}
      {month === monthOf(now) && <Nearby />}

      <div className="block">
        <h2>Из чего это вышло</h2>
        <ul className="plain">
          <li className="line">
            <div className="line__main">Доход</div>
            <div>
              {report.income.entries === 0 ? (
                <span className="muted">{off ? 'записей нет' : 'не внесён'}</span>
              ) : (
                recordedSum(report.income.amount, show, off)
              )}
            </div>
          </li>
          <li className="line">
            <div className="line__main">
              Расход обычный
              <div className="basis">без особых трат</div>
            </div>
            <div>{spent(report, report.usualExpense.amount, show, off)}</div>
          </li>
          <SpecialLine report={report} parts={specials} show={show} off={off} />
        </ul>
        <p className="basis">
          {report.byPeriod
            ? [`расход этого месяца ${BY_PERIOD}`, sharesApart(report.expense, show)]
                .filter((each) => each !== null)
                .join('; ')
            : basis(report.expense, 'расход')}
          {report.transfers > 0 &&
            `; переводов между своими счетами — ${report.transfers}, они не расход и не доход`}
        </p>
        <TransferHints
          list={hintsOfMonth(transferHints(data.entries, debts, receipts), month)}
          people={debts.people}
          show={own}
        />
        <MissingNote list={[...report.income.missing, ...report.expense.missing]} />
        {/* Кнопка одна на экран: курсов не хватает и «Можно тратить» выше,
            и обычному месяцу с необходимым доходом ниже — они спрашиваются вместе. */}
        <MissingRates
          key={month}
          list={[
            ...report.income.missing,
            ...report.expense.missing,
            ...(spend?.left.missing ?? []),
            ...seen.missing,
            ...(off ? [] : (need?.missing ?? [])),
          ]}
          base={data.base}
          now={now}
        />
        <PeriodsNote report={report} show={own} />
      </div>

      <ReceiptsBlock
        receipts={receipts}
        entries={data.entries}
        ledger={{ accounts, currencies: data.currencies, categories: waiting.categories }}
        debts={debts}
      />

      <SpecialsBlock list={data.specials ?? []} month={month} />

      <div className="block">
        <h2>Обычный месяц</h2>
        {usual === null ? (
          <>
            <p className="muted">
              {noUsualWords(seen.missing, seen.dropped, seen.off)}
              {seen.missing.length === 0 &&
                ` Обычный месяц появится, когда наберётся хотя бы один прошлый ${offUsual === null ? '' : 'учитываемый '}месяц с записями.`}
            </p>
            <MissingNote list={seen.missing} />
          </>
        ) : (
          <>
            <p className="big">{show(usual.monthly)}</p>
            <p className="basis">{usualBasis(usual.months, usual.periods)}</p>
            {offUsual !== null && <p className="basis">{offUsual}</p>}
            {old !== null && <p className="basis">{old}</p>}
            <MissingNote list={usual.missing} />
            {!off && <ThisMonth report={report} usual={usual} show={show} />}
          </>
        )}
      </div>

      {!off && <NeedBlock need={need} income={report.income} excluded={seen.excluded} skipped={offUsual} show={show} />}

      <GrowthBlock growth={growth} seen={long.list} skipped={skippedWords(long.off)}categories={byCategory} names={names} show={show} />

      {!off && (
        <>
          <OverUsualBlock report={over} names={names} show={show} />

          <ReportCopy
            text={() =>
              monthReportText({
                month,
                base: data.base,
                currencies: data.currencies,
                report,
                usual,
                usualMissing: seen.missing,
                usualDropped: seen.dropped,
                usualOff: seen.off,
                growthOff: long.off,
                offReasons: data.off ?? new Map(),
                need,
                growth,
                categories: byCategory,
                over,
                recorded,
                paused,
                excluded: seen.excluded,
                due: dueThisMonth(waiting, month),
                names,
                debts: debtsForReport({ month, entries: data.entries, debts, receipts, data }),
              })
            }
          />
        </>
      )}

      <div className="block">
        <h2>Расход по месяцам</h2>
        {/* График, у которого нет ни одного столбика, рисует ось с делением
            в одну копейку — число, которого нет в данных. Пустой график
            не объясняет ничего, а объяснить надо: расход записан итогами
            за период, а они по месяцам не дробятся (Р-12, п. 6). */}
        {bars.some((bar) => bar.amount > 0) ? (
          <>
            <div className="month-bars">
              <OffBars bars={bars} />
              <BarChart
                items={bars.map((bar): BarItem => ({
                  value: bar.amount > 0 ? bar.amount : null,
                  label: MONTHS_SHORT[Number(bar.month.slice(5, 7)) - 1] ?? bar.month,
                  title: barTitle(bar, show),
                  muted: bar.amount === 0 || bar.off === true,
                }))}
                label="Расход по месяцам"
                tickText={show}
                peakText={show}
              />
            </div>
            {offBars !== null && <p className="basis">{offBars}</p>}
            {shareNote !== null && <p className="basis">{shareNote}</p>}
            <p className="basis">
              итоги периодов в столбики не входят: по месяцам они не дробятся
            </p>
          </>
        ) : (
          <p className="muted">
            Рисовать нечего: за последние {BARS} {plural(BARS, ['месяц', 'месяца', 'месяцев'])} нет ни одной
            операции с датой. Расход, записанный итогами за период, в столбики не входит — по месяцам
            он не дробится.
          </p>
        )}
      </div>

      {/* Чеки объясняют расход, а не считают его (Р-66); от разделённых —
          своя доля, та же, что в расходе выше (Р-70). */}
      <Basket
        receipts={receipts}
        own={ownLines(receipts, debts)}
        goods={goods}
        month={month}
        ctx={{ base: data.base, currencies: data.currencies, rates: data.rates }}
      />
    </QuietMonth>
  )
}

/**
 * Приглушает столбики неучтённых месяцев (Р-109). `muted` ядра делает серой
 * только подпись, а она на узком телефоне бывает и скрыта, поэтому столбик
 * находится по месту с конца: у графика по группе на каждый, и они последние.
 */
function OffBars({ bars }: { bars: readonly MonthBar[] }) {
  const picked = bars.flatMap((bar, at) =>
    bar.off ? [`.month-bars .chart__col:nth-last-child(${bars.length - at}) .chart__bar`] : [],
  )
  return picked.length === 0 ? null : <style>{`${picked.join(', ')} { opacity: 0.4 }`}</style>
}

/**
 * Насколько месяц прожит и насколько записан (Р-22, Р-24).
 *
 * Это два разных числа, и пока они расходятся, сравнение с обычным месяцем
 * стоит на записанном сроке, а не на календарном. Молчать об этом нельзя:
 * дни, которых в базе нет, иначе читаются как дни без трат.
 */
function RunningNote({ running, recorded }: { running: Running | null; recorded: Recorded | null }) {
  if (running === null) return null

  const { passed, elapsed, total, going } = running
  const behind = elapsed - passed

  if (elapsed === 0) return <p className="basis">Месяц ещё не начался — сравнивать пока нечего.</p>

  // В последний день прошли все дни, считая сегодняшний, а месяц ещё идёт.
  const lived = going
    ? `Месяц ещё идёт — прошло ${elapsed} из ${total} ${plural(total, ['дня', 'дней', 'дней'])}` +
      (elapsed === total ? ', сегодня последний.' : '.')
    : `Месяц кончился, ${total} ${plural(total, ['день', 'дня', 'дней'])}.`

  if (behind === 0) {
    return <p className="basis">{lived} Сравнения с обычным месяцем ниже урезаны до этого же срока.</p>
  }

  // Счёт называется по имени: без него «доведены по первое» — загадка,
  // а с ним — понятно, какую выписку грузить (Р-24).
  return (
    <p className="error">
      {lived} Но записи доведены только по{' '}
      {recorded === null ? 'ничему' : `${formatDate(recorded.day)} — по счёту «${recorded.account.name}»`}
      {passed === 0
        ? ': за этот месяц их нет вовсе'
        : `: не хватает ${behind} ${plural(behind, ['дня', 'дней', 'дней'])}`}
      . С обычным месяцем сравнивается расход за эти {passed}{' '}
      {plural(passed, ['день', 'дня', 'дней'])}, а не за весь месяц: иначе стороны мерили бы
      разные сроки.
    </p>
  )
}

/**
 * Счета на паузе (Р-62): банк недоступен, и срок месяца они не задают.
 *
 * Счёт не пропадает из расчёта молча: его траты после дня паузы в числах
 * отсутствуют, и это сказано здесь же, у срока. Все счета с выписками
 * на паузе — срока нет вовсе, и это тоже словами, а не «записей нет».
 */
function PausedNote({ paused, none }: { paused: readonly Account[]; none: boolean }) {
  if (paused.length === 0) return null

  return (
    <>
      {paused.map((each) => (
        <p key={each.id} className="error">
          Без счёта «{each.name}» — на паузе: его операций после {formatDate(each.pausedSince ?? '')} нет, и числа
          месяца посчитаны без них. Пауза снимется сама, когда загрузится его выписка.
        </p>
      ))}
      {none && (
        <p className="basis">
          Все счета с выписками на паузе — срок записей не задаёт ни один, и сравнения с обычным месяцем идут
          по календарю.
        </p>
      )}
    </>
  )
}

/**
 * Доход, которого ждали и не дождались (Р-23).
 *
 * Не догадка о полноте данных, а факт: шаблон сам сказал, чего ждать.
 * Дня месяца у шаблона нет (Р-06), поэтому в идущем месяце говорится
 * «ещё не отмечена» — платёж может быть впереди.
 */
function WaitingIncome({
  data,
  month,
  running,
  show,
  names,
}: {
  data: RecurringData
  month: string
  running: Running | null
  show: (money: Money) => string
  names: Map<string, string>
}) {
  const waiting = incomeNotEntered(data, month)
  if (waiting.length === 0) return null

  const yet = running !== null ? ' ещё' : ''

  return (
    <p className="basis">
      Доход внесён не весь:{' '}
      {waiting
        .map(
          (due) =>
            `регулярная «${due.recurring.name}» (${names.get(due.recurring.categoryId) ?? 'категория удалена'})` +
            ` за этот месяц${yet} не отмечена — ждали ${show(due.recurring.expected)}`,
        )
        .join('; ')}
      .
    </p>
  )
}

/**
 * Этот месяц против обычного (Р-07), а у месяца, который ещё идёт, —
 * против того, что в прошлые месяцы бывало потрачено к этому же дню
 * (Р-22, Р-76).
 *
 * Сравнивать неполный месяц с полным нельзя: двадцатого числа любой месяц
 * «меньше обычного», и строка говорит не о тратах, а о календаре.
 */
function ThisMonth({
  report,
  usual,
  show,
}: {
  report: MonthReport
  usual: Usual
  show: (amount: number) => string
}) {
  const running = report.running
  const against = againstUsual(report, usual)
  if (against === null) return null

  if (running === null) {
    return (
      <p className="basis">
        этот месяц — {show(against.now)}, то есть {deltaWords(against.delta, show, 'обычного')}
      </p>
    )
  }

  // «За прошедшие 22 дня» было бы неправдой там, где записей всего за 18
  // (Р-24): считается записанный срок, им и называется.
  return (
    <p className="basis">
      за {running.passed} {plural(running.passed, ['день', 'дня', 'дней'])} месяца — {show(against.now)},
      а обычно за такой же срок — {show(against.usual)}: {deltaWords(against.delta, show)}; обычное —{' '}
      {spanBasis(usual)}
    </p>
  )
}

/**
 * «Расход особый» — и из чего он сложился (Р-55).
 *
 * Строка раскрывается: каждый особый период, задевший месяц, — название,
 * полные даты, сумма его трат в этом месяце и число операций; отдельно —
 * особые по пометке траты вне периодов. Суммы — расчёта (`monthSpecials`):
 * экран их не складывает, а части вместе дают ровно особый расход строки.
 */
function SpecialLine({
  report,
  parts,
  show,
  off,
}: {
  report: MonthReport
  parts: MonthSpecials
  show: (amount: number) => string
  off: boolean
}) {
  const [open, setOpen] = useState(false)
  const count = parts.periods.length

  return (
    <>
      <li className="line">
        <div className="line__main">
          Расход особый
          <div className="basis">
            в обычный месяц не идёт
            {count > 0 &&
              ` · ${count} ${plural(count, ['особый период', 'особых периода', 'особых периодов'])} в этом месяце`}
          </div>
        </div>
        <div className="row">
          <div>{spent(report, report.specialExpense.amount, show, off)}</div>
          <button type="button" className="btn" aria-expanded={open} onClick={() => setOpen((was) => !was)}>
            {open ? 'Свернуть' : 'Из чего'}
          </button>
        </div>
      </li>
      {open && (
        <li className="panel">
          <ul className="plain">
            {parts.periods.map((each) => (
              <li key={each.period.id} className="line">
                <div className="line__main">
                  {specialTitle(each.period)}
                  <div className="basis">
                    {formatDate(each.period.from)} — {formatDate(each.period.to)} · {inMonth(each.sum)}
                  </div>
                </div>
                <div>{show(each.sum.amount)}</div>
              </li>
            ))}
            <li className="line">
              <div className="line__main">
                Вне периодов
                <div className="basis">с пометкой «особая» · {inMonth(parts.outside)}</div>
              </div>
              <div>{show(parts.outside.amount)}</div>
            </li>
          </ul>
          {count === 0 && (
            <p className="basis">
              особых периодов в этом месяце нет — их заводят в блоке «Особые периоды» ниже
            </p>
          )}
        </li>
      )}
    </>
  )
}

/**
 * Операции, похожие на перевод другу (Р-75): своя доля в тратах друга уже
 * расход, и несвязанный перевод ему — тот же расход второй раз. Связывает
 * человек, кнопкой; подошло несколько — выбирает в «Операциях» (Р-19).
 */
function TransferHints({
  list,
  people,
  show,
}: {
  list: readonly TransferHint[]
  people: readonly Person[]
  show: (money: Money) => string
}) {
  if (list.length === 0) return null

  return (
    <ul className="plain">
      {list.map((each) => (
        <TransferHintLine key={each.transfer.id} hint={each} people={people} show={show} />
      ))}
    </ul>
  )
}

function TransferHintLine({
  hint,
  people,
  show,
}: {
  hint: TransferHint
  people: readonly Person[]
  show: (money: Money) => string
}) {
  const [message, setMessage] = useState('')
  const { busy, once } = useOnce()
  const { transfer, room, entries, transfers, only } = hint
  const snippet = only ? entrySnippet(only) : ''

  // Операция, долги и чеки — из базы, а не с экрана (Р-60): связать её могли
  // и в «Операциях», и на другом устройстве.
  async function link(entry: Entry) {
    await once(async () => {
      const [all, debts, roomTransfers, receipts] = await Promise.all([
        db.getAll('entries'),
        freshDebts(),
        db.getAll('roomTransfers'),
        db.getAll('receipts'),
      ])
      const fresh = { entries: all, debts: { ...debts, roomTransfers }, receipts }
      const made = hintToWrite(entry.id, transfer.id, fresh, nowIso())
      if ('problem' in made) return setMessage(`не связано: ${made.problem}`)
      setMessage('')
      await db.put('entries', made.entry)
    }).catch((failure: unknown) => setMessage(notSaved(failure)))
  }

  return (
    <li className="line">
      <div className="line__main">
        {only && (
          <>
            <b>Операция {formatDate(only.date ?? '')}</b>
            {snippet && <span className="muted"> · {snippet}</span>}
          </>
        )}
        {/* Имена — стрелкой, как в «Связать»: склонять их нечем. */}
        <div className="basis">
          Похоже на перевод {nameOf(people, transfer.fromId)} → {nameOf(people, transfer.toId)},{' '}
          {show({ amount: transfer.amount, currency: room.currency })} за {formatDate(transfer.date)}, комната «
          {room.name}»: пока операция не связана, расход посчитан дважды
          {!only && (
            <>
              . Подходят{' '}
              {entries.length > 1
                ? `${entries.length} ${plural(entries.length, OPERATION_FORMS)}`
                : `${transfers} ${plural(transfers, ['перевод', 'перевода', 'переводов'])}`}{' '}
              — свяжите в <Link to="/entries">«Операциях»</Link>
            </>
          )}
        </div>
        {message && <p className="error">{message}</p>}
      </div>
      {only && (
        <button type="button" className="btn" disabled={busy} onClick={() => void link(only)}>
          Связать
        </button>
      )}
    </li>
  )
}

/** «в этом месяце — по 3 операциям»: период через границу месяцев считается здесь своей частью. */
function inMonth(sum: Sum): string {
  if (isEmptySum(sum) && sum.missing.length === 0) return 'в этом месяце трат нет'
  return `в этом месяце — по ${basisWords(sum)}`
}

/**
 * «Особые периоды» (Р-55): поездка, отпуск — заводятся, правятся
 * и удаляются здесь.
 *
 * Расход с датой внутри периода особый сам — и загруженный, и тот, что
 * придёт выпиской после поездки. Регулярные в эти дни остаются обычными.
 * Правила формы — `specialProblem`: пересекающийся период и последний
 * день раньше первого не записываются, и форма говорит почему.
 */
function SpecialsBlock({ list, month }: { list: readonly SpecialPeriod[]; month: string }) {
  const [adding, setAdding] = useState(false)
  const [editing, setEditing] = useState<string | null>(null)
  const { rows, hold } = useOpenedRows(list)
  // Свежие сверху: правят обычно последнюю поездку.
  const shown = [...rows].reverse()

  return (
    <Fold
      id="month:specials"
      title="Особые периоды"
      summary={<span className="muted">{list.length === 0 ? 'нет' : list.length}</span>}
    >
      <p className="basis">
        поездка, отпуск — дни, когда тратится больше обычного. Расход с датой внутри периода особый сам и
        в обычный месяц не идёт; регулярные платежи в эти дни, итоги за период и доходы остаются как были
      </p>
      {list.length === 0 && !adding && <p className="muted">Особых периодов пока нет.</p>}
      {shown.length > 0 && (
        <ul className="plain">
          {shown.map((each) =>
            editing === each.id ? (
              <li key={each.id}>
                <SpecialForm record={each} hold={hold} month={month} onDone={() => setEditing(null)} />
              </li>
            ) : (
              <SpecialPeriodLine
                key={each.id}
                period={each}
                onEdit={() =>
                  closing([FORM.special], () => {
                    setAdding(false)
                    setEditing(each.id)
                  })
                }
              />
            ),
          )}
        </ul>
      )}
      {adding ? (
        <SpecialForm record={null} hold={hold} month={month} onDone={() => setAdding(false)} />
      ) : (
        <div className="row">
          <button
            type="button"
            className="btn"
            onClick={() =>
              closing([FORM.special], () => {
                setEditing(null)
                setAdding(true)
              })
            }
          >
            + Особый период
          </button>
        </div>
      )}
    </Fold>
  )
}

// ─── Чеки без операции (Р-63, п. 6–7) ──────────────────────────────────────

/** Справочники, по которым чек показывается и из которого собирается операция. */
type Books = {
  accounts: readonly Account[]
  currencies: readonly Currency[]
  categories: readonly Category[]
}

/**
 * Чеки, которые ещё ни к чему не привязаны. Чек по карте ждёт выписку и
 * цепляется сам; здесь — то, что сам не нашёл: несколько похожих покупок,
 * счёт без пометки «Выписок не будет». Чек деньги не считает: числа
 * «Месяца» от этого блока не зависят. Нет таких чеков — нет и блока. Чек,
 * за который платил другой, операции не ждёт (Р-71) и живёт у своей траты
 * в комнате.
 */
function ReceiptsBlock({
  receipts,
  entries,
  ledger,
  debts,
}: {
  receipts: readonly Receipt[]
  entries: readonly Entry[]
  ledger: Books
  debts: DebtsData
}) {
  const list = unlinkedReceipts(receipts, paidByOthers(debts))
  if (list.length === 0) return null

  return (
    <Fold id="month:receipts" title="Чеки без операции" summary={<span className="muted">{list.length}</span>}>
      <p className="basis">
        чек по карте ждёт выписку и привязывается к своей операции сам — по счёту, сумме итога и дате ±
        {RECEIPT_DAYS} {plural(RECEIPT_DAYS, ['день', 'дня', 'дней'])}. Здесь — те, что своей не нашли
      </p>
      <ul className="plain">
        {list.map((each) => (
          <UnlinkedReceipt
            key={each.id}
            receipt={each}
            receipts={receipts}
            entries={entries}
            ledger={ledger}
            debts={debts}
          />
        ))}
      </ul>
    </Fold>
  )
}

function UnlinkedReceipt({
  receipt,
  receipts,
  entries,
  ledger,
  debts,
}: {
  receipt: Receipt
  receipts: readonly Receipt[]
  entries: readonly Entry[]
  ledger: Books
  debts: DebtsData
}) {
  const [picking, setPicking] = useState(false)
  const [splitting, setSplitting] = useState(false)
  const [chosen, setChosen] = useState('')
  const [sure, setSure] = useState(false)
  const [message, setMessage] = useState('')
  const { busy, once } = useOnce()
  const show = (money: Money) => formatMoney(money, findCurrency(ledger.currencies, money.currency))
  const account = ledger.accounts.find((each) => each.id === receipt.accountId)
  const categories = new Map(ledger.categories.map((each) => [each.id, each.name]))
  const choices = picking ? entryChoices(receipt, entries, receipts) : []

  // Перед записью — свежий чек и записи из базы, а не с экрана: второй
  // быстрый тап приходит раньше перерисовки (Р-60). Записи — с надгробиями:
  // по ним видно, что операцию чека удалили и он ни к чему не привязан.
  const freshEntries = () => db.getAll('entries', { includeDeleted: true })

  async function link() {
    if (!chosen) return setMessage('выберите операцию')
    await once(async () => {
      const made = linkToWrite(
        await db.get('receipts', receipt.id),
        chosen,
        await freshEntries(),
        await db.getAll('receipts'),
        paidByOthers(await freshDebts()),
        nowIso(),
      )
      if ('problem' in made) return setMessage(made.problem)
      setMessage('')
      await db.put('receipts', made.receipt)
    }).catch((failure: unknown) => setMessage(notSaved(failure)))
  }

  async function create() {
    await once(async () => {
      const made = createToWrite(
        await db.get('receipts', receipt.id),
        { ...ledger, entries: await freshEntries() },
        ulid(),
        paidByOthers(await freshDebts()),
        nowIso(),
      )
      if ('problem' in made) return setMessage(made.problem ==='уже привязан' ? made.problem : `не создана: ${made.problem}`)
      setMessage('')
      if (made.entry) await db.put('entries', made.entry)
      await db.put('receipts', made.receipt)
    }).catch((failure: unknown) => setMessage(notSaved(failure)))
  }

  return (
    <li className="line">
      <div className="line__main">
        <b>
          <bdi>{receipt.chain ?? receipt.shop}</bdi>
        </b>{' '}
        <span className="muted">· {show(receipt.total)}</span>
        <div className="basis">
          {formatDate(receipt.date)}
          {receipt.time && ` ${receipt.time}`} · {account?.name ?? 'счёт не найден'}
          {receipt.chain && (
            <>
              {' '}
              · <bdi>{receipt.shop}</bdi>
            </>
          )}
        </div>

        <ReceiptSplit
          receipt={receipt}
          entry={null}
          debts={debts}
          currencies={ledger.currencies}
          open={splitting}
          onOpen={setSplitting}
        />

        {picking && (
          <div className="form">
            {choices.length === 0 ? (
              <p className="muted">На этом счёте нет ни одного расхода с датой — привязывать не к чему.</p>
            ) : (
              <label className="field">
                Операция счёта — ближайшие по дате первыми
                <select value={chosen} onChange={(event) => setChosen(event.target.value)}>
                  <option value="">— не выбрана —</option>
                  {choices.map(({ entry, taken }) => (
                    <option key={entry.id} value={entry.id} disabled={taken}>
                      {formatDate(entry.date ?? '')} · {show(entry.money)}
                      {entry.categoryId && ` · ${categories.get(entry.categoryId) ?? ''}`}
                      {(entry.bankText ?? entry.note) && ` · ${entry.bankText ?? entry.note}`}
                      {taken && ' · уже с чеком'}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <div className="form__actions">
              <button type="button" className="btn" onClick={() => setPicking(false)}>
                Отмена
              </button>
              <button type="button" className="btn btn--primary" disabled={busy || !chosen} onClick={() => void link()}>
                Привязать
              </button>
            </div>
          </div>
        )}

        <div className="row row--wrap">
          {!picking && (
            <button type="button" className="btn" onClick={() => setPicking(true)}>
              Привязать к…
            </button>
          )}
          <button type="button" className="btn" disabled={busy} onClick={() => void create()}>
            Создать операцию сейчас
          </button>
          {sure ? (
            <>
              <button type="button" className="btn btn--danger" onClick={() => void db.remove('receipts', receipt.id)}>
                Точно удалить
              </button>
              <button type="button" className="btn" onClick={() => setSure(false)}>
                Оставить
              </button>
            </>
          ) : (
            <button type="button" className="btn" onClick={() => setSure(true)}>
              Удалить чек
            </button>
          )}
        </div>
        <p className="basis">
          «Создать операцию сейчас» — если выписки не будет. Если выписка потом придёт с этой покупкой —
          будет дубль, его сольёт «Слить с…»
        </p>
        {message && <p className="error">{message}</p>}
      </div>
    </li>
  )
}

function SpecialPeriodLine({ period, onEdit }: { period: SpecialPeriod; onEdit: () => void }) {
  const [sure, setSure] = useState(false)

  return (
    <li className="line">
      <div className="line__main">
        {specialTitle(period)}
        <div className="basis">
          {formatDate(period.from)} — {formatDate(period.to)}
          {sure && ' · удалить — и траты этих дней снова станут обычными'}
        </div>
      </div>
      <div className="row row--wrap">
        <button type="button" className="btn" onClick={onEdit}>
          Изменить
        </button>
        {sure ? (
          <>
            <button type="button" className="btn btn--danger" onClick={() => void db.remove('specials', period.id)}>
              Точно удалить
            </button>
            <button type="button" className="btn" onClick={() => setSure(false)}>
              Оставить
            </button>
          </>
        ) : (
          <button type="button" className="btn" onClick={() => setSure(true)}>
            Удалить
          </button>
        )}
      </div>
    </li>
  )
}

/** Чем называть поля периода, когда их изменили и в другом окне. */
const SPECIAL_NAMES: FieldNames<SpecialPeriod> = { from: 'первый день', to: 'последний день', title: 'название' }

/** Форма периода: с, по, название. Новый период — от сегодня, если месяц текущий, иначе от первого числа. */
function SpecialForm({
  record,
  hold,
  month,
  onDone,
}: {
  /** Период, который правят. Null — заводят новый. */
  record: SpecialPeriod | null
  hold: (record: SpecialPeriod) => () => void
  month: string
  onDone: () => void
}) {
  const start = monthOf(today()) === month ? today() : `${month}-01`
  const [from, setFrom] = useState(record?.from ?? start)
  const [to, setTo] = useState(record?.to ?? start)
  const [title, setTitle] = useState(record?.title ?? '')
  const draft = { from, to, title }
  useHold(record ? () => hold(record) : undefined)
  // Сравнивает с тем, с чем открылась, а не со `start`: он меняется с месяцем на экране (Р-97).
  const edited = useEdited(FORM.special, 'specials', record, draft, onDone)
  const [error, setError] = useState('')
  // Одна запись за раз (Р-60).
  const { busy, once } = useOnce()

  async function save(revive = false) {
    setError('')
    // Пересечение — по периодам из базы, а не с экрана: второй быстрый тап
    // приходит раньше, чем экран перерисуется (Р-60). У правки — после слияния (Р-102).
    await once(async () => {
      if (!edited.opened) {
        const made = specialToWrite(draft, await db.getAll('specials'), null)
        if ('problem' in made) return setError(`Не сохраняется: ${made.problem}.`)
        await db.put('specials', made.record)
        return onDone()
      }
      const done = await edited.save(
        {
          make: (typed, was) => specialToWrite(typed, [], was),
          together: [['from', 'to']],
          check: (merged, specials) => specialProblem(merged, specials, merged.id),
        },
        revive,
      )
      if ('problem' in done) setError(`Не сохраняется: ${done.problem}.`)
    }).catch((failure: unknown) => setError(notSaved(failure)))
  }

  return (
    <div className="form">
      <div className="row row--wrap">
        <label className="field">
          С
          <input type="date" value={from} onChange={(event) => setFrom(event.target.value)} />
        </label>
        <label className="field">
          по
          <input type="date" value={to} onChange={(event) => setTo(event.target.value)} />
        </label>
      </div>
      <label className="field">
        Название — если хочется
        <input value={title} onChange={(event) => setTitle(event.target.value)} placeholder="Поездка в горы" />
      </label>
      <p className="muted">
        Траты с датой внутри периода станут особыми сами — и уже внесённые, и те, что придут выпиской позже.
        Отдельную трату из периода исключить нельзя.
      </p>
      {error && <p className="error">{error}</p>}
      <EditedNote result={edited.result} names={SPECIAL_NAMES} onRevive={() => void save(true)} onClose={edited.close} />
      <div className="form__actions">
        <button type="button" className="btn" onClick={onDone}>
          Отмена
        </button>
        <button type="button" className="btn btn--primary" disabled={busy} onClick={() => void save()}>
          {record ? 'Сохранить' : 'Записать'}
        </button>
      </div>
    </div>
  )
}

/**
 * «Какой доход мне нужен» (Р-07, Р-27) — второй вопрос приложения.
 *
 * Каждое слагаемое названо: обычный месяц, доля редких шаблонов, цель.
 * Из чего вычесть нельзя — тоже названо: итоги прежней таблицы пометок
 * регулярных не имеют.
 */
function NeedBlock({
  need,
  income,
  excluded,
  skipped,
  show,
}: {
  need: Need | null
  income: Sum
  excluded: number
  /** Каких месяцев в обычном нет (Р-109). */
  skipped: string | null
  show: (amount: number) => string
}) {
  if (need === null) return null

  const enough = income.entries > 0 ? income.amount - need.amount : null

  return (
    <div className="block">
      <h2>Какой доход мне нужен</h2>
      <p className="big">{show(need.amount)}</p>

      {/* Редких регулярных нет и цели нет — нужное равно обычному месяцу,
          и повторять его основание слово в слово незачем. Сказать надо
          другое: почему числа совпали и что их разведёт. */}
      {need.amount === need.usual ? (
        <p className="basis">
          это ровно обычный месяц: регулярных, приходящих реже раза в месяц, не заведено
          {(need.goal === null || need.goal === 0) && ', и цель откладывать долю дохода не задана'}
        </p>
      ) : (
        <p className="basis">
          обычный месяц {show(need.usual)}
          {need.rareCount > 0 && (
            <>
              ; плюс {show(need.rare)} в месяц — доля {need.rareCount}{' '}
              {plural(need.rareCount, [
                'регулярной, приходящей',
                'регулярных, приходящих',
                'регулярных, приходящих',
              ])}{' '}
              реже раза в месяц
            </>
          )}
          {need.goal !== null && need.goal > 0 && need.goal < 1 && (
            <>; и цель откладывать {percent(need.goal)}</>
          )}
        </p>
      )}

      {skipped !== null && <p className="basis">{skipped}</p>}

      {excluded > 0 && (
        <p className="basis">
          из обычного месяца вынесено {excluded}{' '}
          {plural(excluded, ['платёж', 'платежа', 'платежей'])} по редким регулярным — иначе они
          посчитались бы дважды
        </p>
      )}

      {need.uncleanedPeriods > 0 && (
        <p className="error">
          {need.uncleanedPeriods} {plural(need.uncleanedPeriods, ['наблюдение', 'наблюдения', 'наблюдений'])} из
          обычного месяца — итоги прежней таблицы, и вынести редкие платежи из них нечем: пометок
          регулярных у них нет. Если такие платежи там были, нужное число немного завышено.
        </p>
      )}

      <MissingNote list={need.missing} />

      {enough === null ? (
        <p className="basis">доход за этот месяц не внесён — сравнивать не с чем</p>
      ) : (
        <p className="basis">
          доход этого месяца — {show(income.amount)} по {income.entries}{' '}
          {plural(income.entries, ['операции', 'операциям', 'операциям'])}:{' '}
          {enough >= 0 ? `хватает с запасом в ${show(enough)}` : `не хватает ${show(-enough)}`}
        </p>
      )}
    </div>
  )
}

/**
 * «Что улучшить» (Р-07, Р-29): отчёт месяца и вопрос — в буфер, разбор —
 * в беседе с Claude.
 *
 * Claude API отсюда не вызывается: он платный, а продукт тестируется
 * бесплатно. Текст собирается по кнопке, а не при каждой перерисовке:
 * он никому не нужен, пока его не попросили.
 */
function ReportCopy({ text }: { text: () => string }) {
  const [note, setNote] = useState('')

  async function copy() {
    try {
      await navigator.clipboard.writeText(text())
      setNote('Отчёт скопирован — вставьте его в беседу с Claude')
    } catch {
      setNote('Скопировать не вышло: браузер не дал доступ к буферу обмена')
    }
  }

  return (
    <div className="block">
      <h2>Что улучшить</h2>
      <p className="basis">
        Приложение считает числа, а разбирает их беседа с Claude: она видит их все сразу и помнит
        прошлые разговоры. Отчёт вместе с вопросом копируется в буфер — вставьте его в беседу.
      </p>
      <div className="row">
        <button type="button" className="btn" onClick={() => void copy()}>
          Скопировать отчёт
        </button>
      </div>
      {note && <p className="basis">{note}</p>}
    </div>
  )
}

/**
 * «Рост обычного месяца» (Р-07, Р-28) — он же личная инфляция, названная
 * честно.
 *
 * Не рост цен, а рост своих расходов, где смешаны цены и привычки. Оговорка
 * стоит подзаголовком, а не прячется в справке: число без неё читается как
 * «инфляция у меня такая», и это неправда.
 */
function GrowthBlock({
  growth,
  seen,
  skipped,
  categories,
  names,
  show,
}: {
  growth: Growth | null
  seen: readonly Observation[]
  /** Каких месяцев в росте нет — и в целом, и по категориям (Р-109). */
  skipped: string | null
  categories: { rows: CategoryGrowth[]; months: number }
  names: Map<string, string>
  show: (amount: number) => string
}) {
  const alarm = useAlarm()

  return (
    <div className="block">
      <h2>Рост обычного месяца</h2>
      <p className="basis">личная инфляция — рост ваших расходов, а не цен: в нём смешаны и цены, и привычки</p>

      {growth === null ? (
        <p className="muted">
          Считать не по чему: наблюдений — {seen.length}, а нужно {GROWTH_MIN}, по два на половину.
          По одному наблюдению с каждой стороны это разница двух месяцев, а не рост.
        </p>
      ) : (
        <>
          <p className="big">
            {growth.delta > 0 ? '+' : growth.delta < 0 ? '−' : ''}
            {show(Math.abs(growth.delta))}
            {growth.share !== null && ` · ${growth.share > 0 ? '+' : ''}${percent(growth.share)}`}
          </p>
          <p className="basis">
            позже ({growth.lateLabel}) — {show(growth.late)} в месяц; раньше ({growth.earlyLabel}) —{' '}
            {show(growth.early)}. По {growth.lateCount} и {growth.earlyCount}{' '}
            {plural(growth.earlyCount, ['наблюдению', 'наблюдениям', 'наблюдениям'])} за последние{' '}
            {GROWTH_MONTHS} {plural(GROWTH_MONTHS, ['месяц', 'месяца', 'месяцев'])}
            {growth.dropped > 0 && '; среднее наблюдение выброшено, чтобы половины были равны'}
          </p>
          {growth.share === null && (
            <p className="basis">доли нет: в ранней половине расход нулевой, делить не на что</p>
          )}
        </>
      )}
      {skipped !== null && <p className="basis">{skipped}</p>}

      {/* По категориям рост стоит только на месяцах: у итогов прежней
          таблицы категорий нет вовсе (Р-12, п. 6). Поэтому месяцев может
          не хватать даже там, где рост в целом уже посчитан. */}
      <h3>По категориям</h3>
      {categories.rows.length === 0 ? (
        <p className="muted">
          Считать не по чему: месяцев с операциями — {categories.months}, а нужно {GROWTH_MIN}.
          Итоги прежней таблицы сюда не идут: по категориям они не разложены.
        </p>
      ) : (
        <>
          <ul className="plain">
            {categories.rows.map((row) => (
              <li key={row.categoryId ?? 'нет'} className="line">
                <div className="line__main">
                  {row.categoryId === null ? 'Без категории' : (names.get(row.categoryId) ?? 'категория удалена')}
                  <div className="basis">
                    было {show(row.early)} в месяц, стало {show(row.late)}
                  </div>
                </div>
                <div className={row.delta > 0 ? alarm : 'muted'}>
                  {row.delta > 0 ? '+' : '−'}
                  {show(Math.abs(row.delta))}
                  {row.share !== null && ` · ${row.share > 0 ? '+' : ''}${percent(row.share)}`}
                </div>
              </li>
            ))}
          </ul>
          <p className="basis">
            по {categories.months} {plural(categories.months, ['месяцу', 'месяцам', 'месяцам'])}{' '}
            с операциями; категория, которой нет в одной из половин, сюда не идёт — «появилась»
            и «подорожала» — разные вещи
          </p>
        </>
      )}
    </div>
  )
}

/**
 * «Вышло за обычное» (Р-07) вместе с тем, почему чего-то в нём нет (Р-21).
 *
 * Три случая, и каждый называется словами, а не пустотой:
 * мало прошлых месяцев; категория появилась впервые; категория встречается
 * реже половины месяцев. Пустой блок читался бы как «всё в норме».
 */
function OverUsualBlock({
  report,
  names,
  show,
}: {
  report: OverUsualReport
  names: Map<string, string>
  show: (amount: number) => string
}) {
  const nameOf = (id: string | null) =>
    id === null ? 'Без категории' : (names.get(id) ?? 'категория удалена')
  const skipped = skippedWords(report.off)
  const offLine = skipped !== null && <p className="basis">{skipped}</p>

  if (report.months < OVER_USUAL_MIN) {
    return (
      <div className="block">
        <h2>Вышло за обычное</h2>
        <p className="muted">
          {report.months === 0
            ? 'Считать не по чему: прошлых месяцев с операциями нет. Месяц, расход которого записан итогом ' +
              'за период, сюда не идёт — у периода нет категорий, и разложить его не из чего.'
            : `Считать не по чему: прошлых месяцев с операциями — ${report.months}, а нужно ${OVER_USUAL_MIN}. ` +
              'По одному месяцу «обычное» — это тот самый месяц, и отклонение от него всегда нулевое.'}{' '}
          Отклонения появятся, когда наберётся {OVER_USUAL_MIN}{' '}
          {plural(OVER_USUAL_MIN, ['месяц', 'месяца', 'месяцев'])} с операциями.
        </p>
        {offLine}
      </div>
    )
  }

  if (report.over.length === 0 && report.fresh.length === 0 && report.rare === 0) return null

  return (
    <div className="block">
      <h2>Вышло за обычное</h2>

      {report.over.length > 0 && (
        <ul className="plain">
          {report.over.map((row) => (
            <li key={row.categoryId ?? 'нет'} className="line">
              <div className="line__main">
                {nameOf(row.categoryId)}
                <div className="basis">
                  обычно {show(row.usual)}
                  {spanWords(row.usual, report.running)} — по {row.months}{' '}
                  {plural(row.months, ['месяцу', 'месяцам', 'месяцам'])}, встречалась в {row.seen} из{' '}
                  {row.months}
                </div>
              </div>
              <div className={row.delta > 0 ? 'error' : 'muted'}>
                {row.delta > 0 ? '+' : '−'}
                {show(Math.abs(row.delta))}
              </div>
            </li>
          ))}
        </ul>
      )}

      {report.fresh.length > 0 && (
        <>
          <h3>Новое в этом месяце</h3>
          <ul className="plain">
            {report.fresh.map((row) => (
              <li key={row.categoryId ?? 'нет'} className="line">
                <div className="line__main">
                  {nameOf(row.categoryId)}
                  <div className="basis">
                    раньше такой траты не было — сравнивать не с чем
                  </div>
                </div>
                <div>{show(row.now)}</div>
              </li>
            ))}
          </ul>
        </>
      )}

      {report.rare > 0 && (
        <p className="basis">
          ещё {report.rare}{' '}
          {plural(report.rare, ['категория встречалась', 'категории встречались', 'категорий встречались'])} реже
          чем в половине прошлых {plural(report.months, ['месяца', 'месяцев', 'месяцев'])} — обычного{' '}
          {plural(report.rare, ['у неё', 'у них', 'у них'])} нет
        </p>
      )}
      {offLine}
    </div>
  )
}

// ─── Основания ─────────────────────────────────────────────────────────────

/**
 * Расход строкой. Своих операций нет, а месяц покрыт периодом — ноль здесь
 * читался бы как «не тратил», а доля в чужой трате — как весь расход (Р-90),
 * хотя правда в том, что расход записан иначе (Р-07: число без основания
 * хуже, чем его отсутствие).
 */
function spent(report: MonthReport, amount: number, show: (amount: number) => string, off: boolean) {
  if (report.byPeriod) {
    return <span className="muted">записан периодом</span>
  }
  return recordedSum(amount, show, off)
}

/** Сумма месяца; у «не учитываемого» — серым и «записано»: это то, что внесено, а не итог месяца (Р-107). */
function recordedSum(amount: number, show: (amount: number) => string, off: boolean) {
  return off ? <span className="muted">записано {show(amount)}</span> : show(amount)
}

/** «по 142 операциям» — число вместе с тем, по чему оно посчитано (Р-07); чужие оплаты — отдельно (Р-74). */
function basis(sum: Sum, what: string): string {
  return `${what} — по ${basisWords(sum)}`
}

function usualBasis(months: number, periods: number): string {
  const parts: string[] = []
  if (months > 0) parts.push(`${months} ${plural(months, ['месяцу', 'месяцам', 'месяцам'])}`)
  if (periods > 0) parts.push(`${periods} ${plural(periods, ['периоду', 'периодам', 'периодам'])} прежней таблицы`)
  return `по ${parts.join(' и ')}, без особых трат`
}

function percent(share: number): string {
  return `${Math.round(share * 100)}%`
}

/** Сколько дат называть поимённо; больше — первой и последней. */
const DATES_NAMED = 3

/**
 * «Подтянуть курсы» на даты не вошедшего (Р-73): курс нужен на день покупки,
 * а не сегодняшний. Сегодняшнего файла у источника может ещё не быть — на
 * сегодня и позже спрашивается самый свежий, его дату называет ответ (Р-38).
 */
function MissingRates({ list, base, now }: { list: readonly Missing[]; base: string; now: string }) {
  const { dates, left, codes } = ratesToAsk(list, base)
  const past = dates.filter((each) => each < now)
  const shown =
    dates.length <= DATES_NAMED
      ? dates.map((each) => formatDate(each)).join(', ')
      : `${dates.length} ${plural(dates.length, ['дата', 'даты', 'дат'])}, с ${formatDate(dates[0] ?? '')} по ${formatDate(dates.at(-1) ?? '')}`

  return (
    <FetchRates
      dates={past.length < dates.length ? [...past, 'latest'] : past}
      codes={codes}
      base={base}
      about={
        <>
          Из {RATE_SOURCE} — публичного источника без ключа: на дни, где курса {codes.join(', ')} не хватает ({shown}).
          {left > 0 &&
            ` За раз спрашиваются последние ${RATE_DATES_MAX} ${plural(RATE_DATES_MAX, ['дата', 'даты', 'дат'])}, ` +
              `${plural(left, ['осталась', 'остались', 'осталось'])} ещё ${left} — вторым нажатием.`}{' '}
          Курс рыночный, а не ЦБ. Записывается по кнопке, после сводки.
        </>
      }
      where={
        'Траты этих дней теперь считаются по ним, и следующих дней тоже — не старше чем ' +
        `${days(RATE_MAX_AGE_DAYS)}.`
      }
      manual={<Link to="/capital">внесите руками</Link>}
    />
  )
}

/** Месяц, покрытый чужим периодом, называет период, а не показывает число (Р-12, п. 6). */
function PeriodsNote({ report, show }: { report: ReturnType<typeof monthReport>; show: (money: Money) => string }) {
  if (report.periodTotals.length === 0) return null

  // Сколько именно дней месяца лежит в периодах — то самое основание, без
  // которого «частью покрыт» ничего не говорит: один день это или двадцать
  // (Р-07, Р-20).
  const days = report.coveredDays
  const head =
    days === 0
      ? 'Итоги за период задевают этот месяц, но не его дни — их числа в месяц не входят:'
      : `${days} ${plural(days, ['день', 'дня', 'дней'])} этого месяца из ${report.monthDays} ` +
        `${plural(days, ['записан', 'записаны', 'записаны'])} итогами за период — их числа в месяц ` +
        'не входят, и за эти дни расход здесь не учтён:'

  return (
    <div className="panel">
      <p>{head}</p>
      <ul className="plain">
        {report.periodTotals.map((total) => (
          <li key={total.id} className="muted">
            {show(total.money)} за {formatDate(total.period?.from ?? '')} —{' '}
            {formatDate(total.period?.to ?? '')}
          </li>
        ))}
      </ul>
      <p className="basis">
        Сравнивать такие промежутки с месяцами можно расходом в день — так считается обычный месяц.
      </p>
    </div>
  )
}
