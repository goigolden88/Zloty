/**
 * «Что улучшить»: отчёт месяца текстом и вопрос для беседы (Р-07, план
 * Этапа 2, п. 3).
 *
 * Приложение отвечает «сколько». «И что с этим делать» отвечает беседа
 * с Claude — она видит все числа сразу и помнит прошлые разговоры. Claude
 * API отсюда не вызывается: он платный, а продукт тестируется бесплатно
 * (01-Проект, «Границы»). Шов тот же, что у импорта, только в обратную
 * сторону: туда JSON из беседы, отсюда текст в беседу.
 *
 * Правила, которые здесь держатся:
 *
 * — **числа идут с основанием,** как на экране: по скольким записям
 *   посчитано и чего не хватило (Р-07);
 * — **раздел «чего я не знаю» обязателен** (Р-29). Беседа не видит экрана
 *   и не догадается, что расход месяца записан периодом, а категории
 *   не разложены, — без этого она станет объяснять дыры в данных
 *   привычками человека;
 * — **это выгрузка для чтения, а не для переноса:** обратно текст
 *   не загружается, для переноса есть копия в JSON.
 */

import type { Account, Currency, Money } from '../../app/model.ts'
import { formatDate, formatMonth, plural } from '../../shared/core/dates.ts'
import { findCurrency, formatMoney } from '../money/money.ts'
import type { Recorded } from './entries.ts'
import {
  againstUsual,
  basisWords,
  BY_PERIOD,
  deltaWords,
  droppedWords,
  noUsualWords,
  provisional,
  sharesApart,
  spanBasis,
  spanWords,
  type CategoryGrowth,
  type Dropped,
  type Growth,
  type Missing,
  type MonthReport,
  type OverUsualReport,
  type Sum,
  type Usual,
} from './month.ts'
import { skippedWords, type OffMonths } from './month-off.ts'
import type { Need } from './need.ts'
import { paidWords, type Due } from './recurring.ts'

/** Всё, что показывает «Месяц», — ровно то же идёт в отчёт. */
export type ReportInput = {
  month: string
  base: string
  currencies: readonly Currency[]
  report: MonthReport
  usual: Usual | null
  /** Чему в обычном месяце не хватило курса — и тогда, когда самого месяца нет. */
  usualMissing: readonly Missing[]
  /** Итоги прежней таблицы, в обычный месяц не вошедшие по давности (Р-92). */
  usualDropped: Dropped
  /** Месяцы «не учитываю», которых нет в обычном месяце и в росте (Р-109). */
  usualOff: readonly string[]
  growthOff: readonly string[]
  offReasons: OffMonths
  need: Need | null
  growth: Growth | null
  categories: { rows: CategoryGrowth[]; months: number }
  over: OverUsualReport
  recorded: Recorded | null
  /** Счета на паузе, которых не хватает этому месяцу (Р-62, `pausedIn`). */
  paused: readonly Account[]
  /** Сколько платежей по редким шаблонам вынесено из обычного месяца (Р-27). */
  excluded: number
  /**
   * Долги месяца в базовой валюте (Р-31). Готовит их сводка
   * (`src/summary/debts-report.ts`): про комнаты учёт не знает.
   */
  debts?: {
    cut: { amount: number; entries: number }
    moved: { came: Sum; went: Sum }
    owedToMe: number
    owedByMe: number
    broken: number
    mixed: number
    noSelf: boolean
    /** Чужие доли и долги на конец месяца, которым не хватило курса (Р-04). */
    missing: readonly Missing[]
  }
  due: readonly Due[]
  names: ReadonlyMap<string, string>
}

/**
 * Вопрос беседе. Стоит в конце текста, а не в начале: сперва числа,
 * потом просьба.
 *
 * Последний пункт — не вежливость. Беседа, которой разрешено сомневаться,
 * дважды находила ошибки в самом приложении, разбирая настоящие числа.
 */
export const REPORT_PROMPT = [
  'Это отчёт моего учёта денег за месяц. Разбери его и скажи:',
  '',
  '1. Что в этом месяце стоит улучшить — конкретно, а не «меньше тратить».',
  ...promptPoints(),
  '',
  'Раздел «Чего приложение не знает» читай внимательно: там сказано,',
  ...promptGap(),
].join('\n')

/**
 * Тот же вопрос, переложенный на период — для «Спросить ИИ» (Я-50 «FamilyCore»).
 * Данные там — операции, а не отчёт, и оговорка «чего не знает» — строкой
 * в шапке данных, а не разделом. Пункты 2–4 и конец — общие с `REPORT_PROMPT`,
 * чтобы два вопроса не разошлись.
 */
export const ASK_REPORT_PROMPT = [
  'Это операции моего учёта денег за период. Разбери их и скажи:',
  '',
  '1. Что за этот период стоит улучшить — конкретно, а не «меньше тратить».',
  ...promptPoints(),
  '',
  'Строку «Чего приложение не знает» в шапке данных читай внимательно: там сказано,',
  ...promptGap(),
].join('\n')

/** Пункты 2–4 вопроса — общие у отчёта месяца и «Спросить ИИ». */
function promptPoints(): string[] {
  return [
    '2. Что из названного — разовое, а что похоже на новую привычку.',
    '3. Хватает ли мне дохода и что с этим делать в первую очередь.',
    '4. В чём ты сомневаешься: какие числа выглядят странно и могут говорить',
    '   не о моих тратах, а о том, что данные неполные или разложены неверно.',
  ]
}

/** Конец вопроса — общий у отчёта месяца и «Спросить ИИ». */
function promptGap(): string[] {
  return ['каких данных не хватает. Не объясняй привычками то, что объясняется дырой', 'в данных.']
}

export function monthReportText(input: ReportInput): string {
  const show = (amount: number) =>
    formatMoney({ amount, currency: input.base }, findCurrency(input.currencies, input.base))

  const lines: string[] = [`# Деньги за ${formatMonth(input.month)}`, '']

  lines.push(...completeness(input, show))
  lines.push(...totals(input, show))
  lines.push(...usualPart(input, show))
  lines.push(...needPart(input, show))
  lines.push(...growthPart(input, show))
  lines.push(...overPart(input, show))
  lines.push(...duePart(input))
  lines.push(...unknownPart(input))

  lines.push('## Вопрос', '', REPORT_PROMPT, '')
  return lines.join('\n')
}

type Show = (amount: number) => string

/** Сумма записи — со знаком её же валюты: `show` подписал бы её основной. */
function own(input: ReportInput, money: Money): string {
  return formatMoney(money, findCurrency(input.currencies, money.currency))
}

/** Насколько месяц прожит и насколько записан (Р-22, Р-24, Р-26). */
function completeness(input: ReportInput, _show: Show): string[] {
  const running = input.report.running
  // Счёт на паузе называется и в месяце, который по сроку записан целиком:
  // остальные счета дошли до конца, а его операций после паузы нет (Р-62).
  const paused = input.paused.map(
    (each) =>
      `Счёт «${each.name}» на паузе — банк недоступен: его операций после ${formatDate(each.pausedSince ?? '')}` +
      ' нет, и числа месяца посчитаны без них.',
  )
  if (running === null) return paused.length > 0 ? [...paused, ''] : []

  const out: string[] = []
  if (running.going) {
    const last = running.elapsed === running.total ? ', сегодня последний' : ''
    out.push(`Месяц ещё идёт: прошло ${running.elapsed} из ${running.total} ${daysOf(running.total)}${last}.`)
  }
  if (running.passed < running.elapsed && input.recorded) {
    out.push(
      `Выписки доведены по ${formatDate(input.recorded.day)} — по счёту «${input.recorded.account.name}». ` +
        `Расход посчитан по ${running.passed} ${daysTo(running.passed)} месяца, а не по всем прошедшим.`,
    )
  }
  out.push(...paused)
  return out.length > 0 ? [...out, ''] : []
}

/** «30 дней» — родительный: он идёт после числительного. */
function daysOf(n: number): string {
  return plural(n, ['день', 'дня', 'дней'])
}

/** «по 18 дням» — дательный. */
function daysTo(n: number): string {
  return plural(n, ['дню', 'дням', 'дням'])
}

function totals(input: ReportInput, show: Show): string[] {
  const { report } = input
  const out = ['## Итоги месяца', '']

  out.push(
    report.income.entries === 0
      ? '- Доход: не внесён — это не ноль, а «считать не из чего»'
      : `- Доход: ${show(report.income.amount)} по ${report.income.entries} ${ops(report.income.entries)}`,
  )
  const apart = sharesApart(report.expense, show)
  out.push(
    report.byPeriod
      ? `- Расход этого месяца ${BY_PERIOD}${apart === null ? '' : `; ${apart}`}`
      : `- Расход: ${show(report.expense.amount)} по ${basisWords(report.expense)}` +
          ` — обычный ${show(report.usualExpense.amount)}, особый ${show(report.specialExpense.amount)}`,
  )

  if (report.savedProblem === 'covered') {
    out.push('- Отложено: не посчитано — расход месяца записан итогом за период, а не по дням')
  } else if (report.savedProblem === 'no-income') {
    out.push('- Отложено: не посчитано — доход за месяц не внесён')
  } else {
    const saved = report.saved ?? 0
    const rate =
      report.savingsRate === null
        ? ''
        : report.income.amount > 0 && report.expense.amount > report.income.amount * 2
          ? ` — расход больше дохода в ${times(report)} ${plural(times(report), ['раз', 'раза', 'раз'])}`
          : ` — ${percent(report.savingsRate)} дохода`
    // Месяц записан не до конца — число ещё изменится (Р-62).
    const pending = provisional(report.running, input.recorded, input.paused)
    const note = pending.length > 0 ? ` (предварительно: ${pending.join('; ')})` : ''
    out.push(`- Отложено: ${show(saved)}${rate}${note}`)
  }

  if (report.transfers > 0) {
    out.push(`- Переводов между своими счетами: ${report.transfers} — они не расход и не доход`)
  }

  // Без этих строк беседа увидит расход меньше банковского и объяснит
  // разницу привычками человека — уверенно и неверно (Р-31).
  const debts = input.debts
  if (debts && debts.cut.entries > 0) {
    out.push(
      `- За компанию в расход не вошло: ${show(debts.cut.amount)} по ${debts.cut.entries}` +
        ` ${ops(debts.cut.entries)} — это чужие доли, их вернут`,
    )
  }
  // И обратное: расход больше списаний по банку (Р-74). Расход записан
  // периодом — суммы, в которую доля вошла бы, нет (Р-90).
  const friends = report.expense.friends
  if (friends) {
    out.push(
      `- За вас платили другие: ${show(friends.amount)} по ${friends.count}` +
        ` ${plural(friends.count, ['трате', 'тратам', 'тратам'])} — ${report.byPeriod ? '' : 'в расходе, '}долг за них в «Долгах»`,
    )
  }
  if (debts) {
    const { came, went } = debts.moved
    const sides: string[] = []
    if (came.entries > 0) sides.push(`пришло ${show(came.amount)} по ${came.entries} ${ops(came.entries)}`)
    if (went.entries > 0) sides.push(`ушло ${show(went.amount)} по ${went.entries} ${ops(went.entries)}`)
    if (sides.length > 0) out.push(`- Возвраты и долги, не расход и не доход: ${sides.join(', ')}`)
  }
  if (debts && (debts.owedToMe > 0 || debts.owedByMe > 0)) {
    out.push(
      `- Долги на конец месяца: вам должны ${show(debts.owedToMe)},` +
        ` вы должны ${show(debts.owedByMe)} — не расход и не доход`,
    )
  }

  return [...out, '']
}

/** Во сколько раз расход больше дохода. Целое: «в 10,8 раза» не читается. */
function times(report: MonthReport): number {
  return Math.round(report.expense.amount / report.income.amount)
}

function ops(n: number): string {
  return plural(n, ['операции', 'операциям', 'операциям'])
}

/** «2 операции связаны» — именительный: здесь операция подлежащее, а не «по чему». */
function opsAre(n: number): [string, string] {
  return [plural(n, ['операция', 'операции', 'операций']), plural(n, ['связана', 'связаны', 'связаны'])]
}

function percent(share: number): string {
  return `${Math.round(share * 100)}%`
}

function usualPart(input: ReportInput, show: Show): string[] {
  if (input.usual === null) {
    return ['## Обычный месяц', '', noUsualWords(input.usualMissing, input.usualDropped, input.usualOff), '']
  }

  const { usual } = input
  const basis: string[] = []
  if (usual.months > 0) basis.push(`${usual.months} ${plural(usual.months, ['месяцу', 'месяцам', 'месяцам'])}`)
  if (usual.periods > 0) {
    basis.push(`${usual.periods} ${plural(usual.periods, ['периоду', 'периодам', 'периодам'])} прежней таблицы`)
  }

  const notes = [skippedWords(input.usualOff), droppedWords(usual, input.usualDropped)].filter((each) => each !== null)
  const out = [
    '## Обычный месяц',
    '',
    `${show(usual.monthly)} — по ${basis.join(' и ')}, без особых трат${notes.map((each) => `; ${each}`).join('')}`,
  ]

  // Главное сравнение месяца: иду ли я быстрее обычного. На экране оно
  // стоит рядом с числом, и в отчёте без него беседе нечего сопоставить.
  // Число то же, что на экране: оба берут его у `againstUsual` (Р-76).
  const running = input.report.running
  const against = againstUsual(input.report, usual)
  if (against !== null) {
    out.push(
      running === null
        ? `В этом месяце — ${show(against.now)}, то есть ${deltaWords(against.delta, show, 'обычного')}.`
        : `За ${running.passed} ${daysOf(running.passed)} месяца — ${show(against.now)}, ` +
            `а обычно за такой же срок — ${show(against.usual)}: ${deltaWords(against.delta, show)}` +
            ` (обычное — ${spanBasis(usual)}).`,
    )
  }

  if (input.excluded > 0) {
    out.push(
      `Из него вынесено ${input.excluded} ${plural(input.excluded, ['платёж', 'платежа', 'платежей'])}` +
        ' по редким регулярным: они возвращаются долей в нужном доходе.',
    )
  }
  return [...out, '']
}

function needPart(input: ReportInput, show: Show): string[] {
  if (input.need === null) return []
  const { need, report } = input

  const out = ['## Какой доход мне нужен', '', `${show(need.amount)} в месяц`]
  if (need.rareCount > 0) {
    out.push(
      `Из них ${show(need.rare)} — доля ${need.rareCount}` +
        ` ${plural(need.rareCount, ['регулярной', 'регулярных', 'регулярных'])}, приходящих реже раза в месяц.`,
    )
  }
  if (need.goal !== null && need.goal > 0 && need.goal < 1) {
    out.push(`Учтена цель откладывать ${percent(need.goal)}.`)
  }
  if (report.income.entries > 0) {
    const gap = report.income.amount - need.amount
    out.push(gap >= 0 ? `Дохода хватает с запасом в ${show(gap)}.` : `Дохода не хватает на ${show(-gap)}.`)
  }
  return [...out, '']
}

function growthPart(input: ReportInput, show: Show): string[] {
  const out = ['## Рост обычного месяца', '', 'Это рост моих расходов, а не цен: в нём смешаны и цены, и привычки.']

  if (input.growth === null) {
    out.push('Считать не по чему: наблюдений слишком мало.')
  } else {
    const { growth } = input
    const sign = growth.delta > 0 ? '+' : growth.delta < 0 ? '−' : ''
    const share = growth.share === null ? '' : ` (${growth.share > 0 ? '+' : ''}${percent(growth.share)})`
    out.push(
      `${sign}${show(Math.abs(growth.delta))}${share}: позже (${growth.lateLabel}) — ${show(growth.late)} в месяц,` +
        ` раньше (${growth.earlyLabel}) — ${show(growth.early)}.`,
    )
  }

  const skipped = skippedWords(input.growthOff)
  if (skipped !== null) out.push(`В росте ${skipped}.`)

  if (input.categories.rows.length === 0) {
    out.push(
      `По категориям рост не посчитан: месяцев с операциями — ${input.categories.months}.` +
        ' Итоги прежней таблицы по категориям не разложены.',
    )
  } else {
    out.push('', 'По категориям:')
    for (const row of input.categories.rows) {
      const share = row.share === null ? '' : ` (${row.share > 0 ? '+' : ''}${percent(row.share)})`
      out.push(`- ${nameOf(input, row.categoryId)}: было ${show(row.early)}, стало ${show(row.late)}${share}`)
    }
  }

  return [...out, '']
}

function nameOf(input: ReportInput, id: string | null): string {
  if (id === null) return 'Без категории'
  return input.names.get(id) ?? 'категория удалена'
}

function overPart(input: ReportInput, show: Show): string[] {
  const { over } = input
  if (over.over.length === 0 && over.fresh.length === 0) return []

  const out = ['## Вышло за обычное', '']
  for (const row of over.over) {
    const sign = row.delta > 0 ? '+' : '−'
    out.push(
      `- ${nameOf(input, row.categoryId)}: ${sign}${show(Math.abs(row.delta))}` +
        ` — обычно ${show(row.usual)}${spanWords(row.usual, over.running)}, встречалась в ${row.seen} из ${row.months} месяцев`,
    )
  }
  for (const row of over.fresh) {
    out.push(`- ${nameOf(input, row.categoryId)}: ${show(row.now)} — раньше такой траты не было`)
  }
  if (over.rare > 0) {
    out.push(
      `Ещё ${over.rare} ${plural(over.rare, ['категория встречалась', 'категории встречались', 'категорий встречались'])}` +
        ' реже чем в половине прошлых месяцев — обычного у них нет.',
    )
  }
  return [...out, '']
}

function duePart(input: ReportInput): string[] {
  if (input.due.length === 0) return []

  const out = ['## Регулярные', '']
  for (const one of input.due) {
    const paid = one.entries.length > 0
    out.push(
      `- ${one.recurring.name}: ждали ${own(input, one.recurring.expected)}, ` +
        (paid ? paidWords(one, (money) => own(input, money)) : 'не внесено'),
    )
  }
  return [...out, '']
}

/**
 * Редкие регулярные без курса (Р-101): нужный доход без них меньше. В
 * `need.missing` стоят и пропуски обычного месяца — они названы своей строкой.
 * Шаблоны одной валюты — одним числом, как у дохода и расхода.
 */
function needMissing(input: ReportInput): Missing[] {
  const found = new Map<string, Missing>()
  for (const each of input.need?.missing ?? []) {
    if (input.usualMissing.includes(each)) continue
    const key = `${each.currency}:${each.date}`
    const was = found.get(key)
    found.set(key, was ? { ...was, count: was.count + each.count } : each)
  }
  return [...found.values()]
}

/**
 * Чего приложение не знает (Р-29).
 *
 * Самый важный раздел отчёта. Беседа экрана не видит, и без него она
 * объяснит дыры в данных привычками человека — уверенно и неверно.
 */
function unknownPart(input: ReportInput): string[] {
  const out: string[] = []
  const { report } = input

  if (report.periodTotals.length > 0) {
    // Итогов может быть несколько на один и тот же промежуток — обычный
    // и особый (Р-14). Дни у них одни, и называть их по разу на итог значило
    // бы сказать беседе, что покрытых дней вдвое больше.
    out.push(
      `- ${report.coveredDays} ${daysOf(report.coveredDays)} месяца из ${report.monthDays}` +
        ` ${plural(report.coveredDays, ['записан', 'записаны', 'записаны'])} итогами за период,` +
        ' по категориям они не разложены:',
    )
    for (const total of report.periodTotals) {
      out.push(
        `  - ${own(input, total.money)} за ${formatDate(total.period?.from ?? '')} —` +
          ` ${formatDate(total.period?.to ?? '')}`,
      )
    }
  }

  const running = report.running
  if (running !== null && running.passed < running.elapsed) {
    out.push(
      `- Расход за последние ${running.elapsed - running.passed}` +
        ` ${plural(running.elapsed - running.passed, ['день', 'дня', 'дней'])} неизвестен: выписки не загружены`,
    )
  }
  for (const each of input.paused) {
    out.push(
      `- Расход и доход по счёту «${each.name}» после ${formatDate(each.pausedSince ?? '')} неизвестны:` +
        ' счёт на паузе, банк недоступен',
    )
  }

  if (report.income.entries === 0) out.push('- Доход за месяц не внесён вовсе')

  // Окно роста шире окна обычного месяца: в нём все неучтённые, и причины — здесь (Р-109).
  const skipped = skippedWords(input.growthOff, { reasons: input.offReasons })
  if (skipped !== null) {
    out.push(`- Среди прошлых месяцев ${skipped}: записано там не всё, и в сравнения это не идёт`)
  }

  const missing = [...report.income.missing, ...report.expense.missing]
  for (const each of missing) {
    out.push(`- В итог не вошло ${each.count}: нет курса ${each.currency} на ${formatDate(each.date)}`)
  }
  for (const each of input.usualMissing) {
    out.push(`- В обычный месяц не вошло ${each.count}: нет курса ${each.currency} на ${formatDate(each.date)}`)
  }
  for (const each of needMissing(input)) {
    out.push(`- В нужный доход не вошло ${each.count}: нет курса ${each.currency} на ${formatDate(each.date)}`)
  }
  for (const each of input.debts ? [...input.debts.moved.came.missing, ...input.debts.moved.went.missing] : []) {
    out.push(`- В возвраты и долги не вошло ${each.count}: нет курса ${each.currency} на ${formatDate(each.date)}`)
  }
  for (const each of input.debts?.missing ?? []) {
    out.push(
      `- В «за компанию» и долги на конец месяца не вошло ${each.count}:` +
        ` нет курса ${each.currency} на ${formatDate(each.date)}`,
    )
  }

  if (input.need !== null && input.need.uncleanedPeriods > 0) {
    out.push(
      `- ${input.need.uncleanedPeriods} наблюдений обычного месяца — итоги прежней таблицы,` +
        ' и редкие платежи из них вынести нечем: нужный доход может быть завышен',
    )
  }

  if (input.categories.rows.length === 0) {
    out.push('- По категориям расход сравнивать не с чем: месяцев с операциями пока мало')
  }

  const debts = input.debts
  if (debts?.noSelf) {
    out.push('- Доли за компанию не посчитаны: среди людей нет пометки «это я», и чью долю брать — неизвестно')
  }
  if (debts && debts.broken > 0) {
    const [what, how] = opsAre(debts.broken)
    out.push(
      `- ${debts.broken} ${what} ${how} с тратой или долгом, которых больше нет:` +
        ' в расход они вошли целиком',
    )
  }
  if (debts && debts.mixed > 0) {
    const [what, how] = opsAre(debts.mixed)
    out.push(
      `- ${debts.mixed} ${what} ${how} с записями в разных валютах:` +
        ' сложить их доли нельзя, и в расход они вошли целиком',
    )
  }

  if (out.length === 0) return []
  return ['## Чего приложение не знает', '', ...out, '']
}
