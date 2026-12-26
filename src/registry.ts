/**
 * Реестр видов записей (02-Код, «Структура кода»).
 *
 * Таблица, а не механизм: на каждый вид записи — подпись и разделы импорта.
 * Сами функции живут в модулях, здесь они только сведены. Одно из немногих
 * мест, которые знают все модули разом, — вместе с `app.tsx`, `notify.ts`
 * и `screens/`. Модули друг про друга не знают.
 *
 * Растёт по этапам: подпись, импорт учёта и капитала, строки ленты и markdown.
 *
 * Отдельного экрана ленты у «Злотых» нет (Р-15): строками ищут внутри
 * «Операций». Строки всё равно собираются здесь — это договор семьи,
 * и когда появятся долги и снимки, они лягут в тот же список.
 *
 * Образец — `registry.ts` «Трапезы» (её Р-53). Своё здесь — три места, где
 * импорт не только добавляет: итог периода, заменённый операциями, уходит
 * надгробием (Р-02), сошедшаяся сверка правит счёт отметкой `loadedThrough`
 * (Р-26), а чек базы, дождавшийся своей операции из выписки, получает
 * `entryId` (Р-63). Все названы в сводке своим словом — `removed` и `changed`
 * (Я-07 ядра).
 */

import type { Snapshot } from './shared/core/db.ts'
import { plural, type DateStr, type Period } from './shared/core/dates.ts'
import type { FeedItem } from './shared/core/feed.ts'
import { mergeResults, type ImportContext, type ImportPlan, type ImportSpec } from './shared/core/importing.ts'
import { importing } from './app/core.ts'
import type { StoreRecord } from './app/model.ts'
import {
  balancesImportSpec,
  capitalSpecs,
  importBalances,
  importNotes,
  notesImportSpec,
  type CapitalImportData,
} from './modules/capital/import.ts'
import { lastDayOn } from './modules/ledger/entries.ts'
import { entryFeed, entryMarkdown, ENTRY_KIND, type FeedData } from './modules/ledger/feed.ts'
import {
  ACCOUNT_FORMS,
  accountsImportSpec,
  applyChecks,
  categoriesImportSpec,
  CATEGORY_FORMS,
  checksImportSpec,
  currenciesImportSpec,
  ENTRY_FORMS,
  entriesImportSpec,
  importAccounts,
  importChecks,
  importCategories,
  importCurrencies,
  importEntries,
  importRates,
  ledgerSpecs,
  loadedThroughUpdates,
  ratesImportSpec,
  replacedTotals,
  TOTAL_FORMS,
  type LedgerImportData,
  type Recalled,
} from './modules/ledger/import.ts'
import { isUnsorted } from './modules/ledger/payee.ts'
import { linkReceipts, OPERATION_FORMS, unlinkedReceipts, withoutGoneEntries } from './summary/receipt-links.ts'
import { paidByOthers } from './summary/receipt-split.ts'
import {
  importReceipts,
  RECEIPT_FORMS,
  receiptKeys,
  receiptsImportSpec,
  receiptsOnlySpec,
  receiptsSpecs,
  type ReceiptsImportData,
} from './modules/receipts/import.ts'

/** Все синхронизируемые хранилища вместе с надгробиями — слепок базы. */
export type Data = Snapshot<StoreRecord>['data']

type Plan = ImportPlan<StoreRecord>

/** Итог разбора файла и то, что в нём разнесла память о получателях (Р-81). */
export type ImportedPlan = Plan & { recalled: Recalled[] }

/** Раздел импорта: получает слепок базы и сам берёт из него то, что знает его модуль. */
type Section = {
  spec: ImportSpec
  run: (raw: unknown, data: Data, ctx: ImportContext) => Plan & { recalled?: Recalled[] }
}

/**
 * Разделы по порядку разбора: справочники раньше записей, которые на них
 * ссылаются; снимки и чеки — после счетов, которые может завести тот же файл.
 * Порядок здесь, а не в файле импорта: файл пишет беседа, и полагаться на
 * порядок ключей в нём нельзя.
 */
const SECTIONS: readonly Section[] = [
  { spec: currenciesImportSpec, run: (raw, data, ctx) => importCurrencies(raw, ledgerData(data), ctx) },
  { spec: accountsImportSpec, run: (raw, data, ctx) => importAccounts(raw, ledgerData(data), ctx) },
  { spec: categoriesImportSpec, run: (raw, data, ctx) => importCategories(raw, ledgerData(data), ctx) },
  { spec: ratesImportSpec, run: (raw, data, ctx) => importRates(raw, ledgerData(data), ctx) },
  { spec: entriesImportSpec, run: (raw, data, ctx) => importEntries(raw, ledgerData(data), ctx) },
  // Чеки (Р-63): привязка к операции — не здесь, а после сверки выписки
  // (`withReceipts`): ей нужны операции, которые сверку прошли.
  { spec: receiptsImportSpec, run: (raw, data, ctx) => importReceipts(raw, receiptsData(data), ctx) },
  { spec: balancesImportSpec, run: (raw, data, ctx) => importBalances(raw, capitalData(data), ctx) },
  { spec: notesImportSpec, run: (raw, data, ctx) => importNotes(raw, capitalData(data), ctx) },
]

/** Что разделам учёта нужно из слепка базы. */
function ledgerData(data: Data): LedgerImportData {
  return {
    currencies: data.currencies,
    accounts: data.accounts,
    categories: data.categories,
    recurring: data.recurring,
    entries: data.entries,
    rates: data.rates,
  }
}

/** Что разделам капитала нужно из слепка базы. */
function capitalData(data: Data): CapitalImportData {
  return {
    currencies: data.currencies,
    accounts: data.accounts,
    balances: data.balances,
    notes: data.notes,
  }
}

/** Что разделу чеков нужно из слепка базы. */
function receiptsData(data: Data): ReceiptsImportData {
  return {
    currencies: data.currencies,
    accounts: data.accounts,
    categories: data.categories,
    goodsCategories: data.goodsCategories,
    receipts: data.receipts,
  }
}

/**
 * База вместе с тем, что завёл предыдущий раздел: категория, заведённая
 * разделом `categories`, видна разделу `entries` в том же файле.
 */
function withWrites(data: Data, plan: Plan): Data {
  const next = { ...data } as Record<string, { id: string }[]>
  for (const [store, records] of Object.entries(plan.writes)) {
    if (!records || records.length === 0) continue
    const ids = new Set(records.map((record) => record.id))
    next[store] = [...(next[store] ?? []).filter((record) => !ids.has(record.id)), ...records]
  }
  return next as unknown as Data
}

/** Что нужно строкам ленты из слепка базы. */
function feedData(data: Data): FeedData {
  return {
    entries: data.entries,
    accounts: data.accounts,
    categories: data.categories,
    currencies: data.currencies,
    specials: data.specials,
  }
}

/** Подпись вида записи. Незнакомый вид подписывается как есть. */
export function kindLabel(kind: string): string {
  return kind === ENTRY_KIND ? 'Учёт' : kind
}

/**
 * Все строки ленты, без порядка: порядок — дело `shared/core/feed.ts`.
 *
 * Вид пока один. Долги и снимки капитала добавят сюда свои строки,
 * и поиск станет общим, не меняя ни одного экрана.
 */
export function feedItems(data: Data): FeedItem[] {
  return entryFeed(feedData(data))
}

/**
 * Выгрузка в markdown — читать глазами, а не переносить: обратно файл
 * не загружается, для переноса есть копия в JSON.
 */
export function markdownExport(data: Data, day: DateStr, span: { period: Period; label: string } | null): string {
  const head = [
    '# Злотые',
    '',
    `Выгрузка от ${day}. Для чтения: обратно в приложение этот файл не загружается,`,
    'для переноса данных есть копия в JSON — «Настройки» → «Копия данных».',
  ]
  if (span) head.push('', `Период: ${span.label}.`)

  return `${head.join('\n')}\n\n## Учёт\n\n${entryMarkdown(feedData(data), span?.period ?? null)}\n`
}

/**
 * План импорта: что добавится, что уже есть, что не разобрано. В базу
 * не пишет — сначала сводка, запись по кнопке. Кидает, если файл не тот.
 */
export function planImport(text: string, data: Data, ctx: ImportContext): ImportedPlan {
  const sections = importing.readImportFile(text)
  const results: Plan[] = []
  const recalled: Recalled[] = []

  let current = data
  for (const section of SECTIONS) {
    if (!(section.spec.section in sections)) continue
    const result = section.run(sections[section.spec.section], current, ctx)
    results.push(result)
    recalled.push(...(result.recalled ?? []))
    current = withWrites(current, result)
  }

  // Разделы, которых нет: молчать о них нельзя — человек мог написать
  // «operations» вместо «entries» и не понять, почему ничего не загрузилось.
  // Сверка разбирается не здесь, а после записей: ей нужно то, что они дали.
  const known = new Set([...SECTIONS.map((section) => section.spec.section), checksImportSpec.section])
  for (const section of Object.keys(sections)) {
    if (known.has(section)) continue
    results.push({
      writes: {},
      added: [],
      skipped: 0,
      issues: [{ section, title: `раздел «${section}»`, reason: 'такого раздела нет — пропущен целиком' }],
    })
  }

  // Справочники — те, что вышли из разбора: счёт мог завестись этим же
  // файлом, и сверка обязана знать его название, а не показывать id.
  // Записи — те, что были до разбора: новые придут отдельно, в `incoming`,
  // и взятые отсюда же посчитались бы дважды.
  const forChecks = { ...ledgerData(current), entries: ledgerData(data).entries }
  const plan = withChecks(mergeResults(results), sections[checksImportSpec.section], forChecks)
  // Чеки — последними: им нужны операции, уже прошедшие сверку, а операция,
  // созданная чеком за наличные, в сверку выписки не идёт (Р-16, Р-63).
  const named = sections[receiptsImportSpec.section]
  const repeated = named === undefined ? new Set<string>() : receiptKeys(named, receiptsData(current))
  return withRecalled(withReceipts(withReplacedTotals(plan, data, ctx.now), repeated, current, data, ctx), recalled)
}

/**
 * Что разнесла память о получателях (Р-81) — последним: в сводку идут только
 * записи, прошедшие сверку. Сверка памяти не касается: категория ни остатка,
 * ни оборотов не меняет.
 *
 * «Прочее», которое завёл этот же файл разделом `categories`, после
 * подстановки могло остаться без единой записи — пустым оно не заводится.
 */
function withRecalled(plan: Plan, recalled: readonly Recalled[]): ImportedPlan {
  const written = new Set((plan.writes.entries ?? []).map((each) => each.id))
  const kept = recalled.filter((each) => written.has(each.entryId))
  if (kept.length === 0) return { ...plan, recalled: [] }

  const used = new Set([...(plan.writes.entries ?? []), ...(plan.writes.receipts ?? [])].map((each) => each.categoryId))
  const fresh = plan.writes.categories ?? []
  const categories = fresh.filter((each) => !isUnsorted(each.name) || used.has(each.id))
  const count = kept.length

  return {
    ...plan,
    writes: { ...plan.writes, categories },
    added: plan.added
      .map((each) =>
        each.forms[0] === CATEGORY_FORMS[0]
          ? { ...each, count: each.count - (fresh.length - categories.length) }
          : each,
      )
      .filter((each) => each.count > 0),
    notes: [
      ...(plan.notes ?? []),
      { section: entriesImportSpec.section, title: 'получатели', text: recalledText(count) },
    ],
    recalled: kept,
  }
}

/** «12 операций разнесены как раньше». */
export function recalledText(count: number): string {
  return `${count} ${plural(count, OPERATION_FORMS)} ${plural(count, ['разнесена', 'разнесены', 'разнесены'])} как раньше`
}

/**
 * Сверка выписки (Р-16): счёт, чьи числа не сошлись с тем, что говорит о себе
 * сама выписка, записей не получает. Идёт до замены итогов периодов — иначе
 * итог заменили бы операции, которые в базу не попадут.
 */
function withChecks(plan: Plan, raw: unknown, ledger: LedgerImportData): Plan {
  const incoming = plan.writes.entries ?? []
  if (incoming.length === 0) return plan

  const { checks, issues } = importChecks(raw ?? [], ledger)
  const { kept, issues: refused, loaded } = applyChecks(checks, incoming, ledger)

  // Сошедшаяся сверка — единственное место, где известно, по какое число
  // доведена выписка счёта (Р-26). Отметка ложится на счёт, в том числе
  // на заведённый этим же файлом.
  const pending = plan.writes.accounts ?? []
  const marked = loadedThroughUpdates(loaded, ledger, pending)
  const accounts = [
    ...pending.filter((each) => !marked.some((mark) => mark.id === each.id)),
    ...marked,
  ]
  // Правка — только у счёта, который уже лежит в базе. Заведённый этим же
  // файлом — новый, и сводка уже назвала его в «Добавится».
  const edited = marked.filter((each) => !pending.some((fresh) => fresh.id === each.id)).length

  return {
    ...plan,
    writes: { ...plan.writes, entries: kept, ...(accounts.length > 0 ? { accounts } : {}) },
    added: plan.added.map((each) =>
      each.forms === ENTRY_FORMS ? { ...each, count: each.count - (incoming.length - kept.length) } : each,
    ).filter((each) => each.count > 0),
    issues: [...plan.issues, ...issues, ...refused],
    changed: [...(plan.changed ?? []), { count: edited, forms: ACCOUNT_FORMS }].filter((each) => each.count > 0),
  }
}

/**
 * Итоги периодов, которые заменяют пришедшие операции (Р-02).
 *
 * Операции подробнее итога, и держать оба — считать расход дважды. Итог
 * уходит надгробием и считается в «Удалится», а разница называется
 * заметкой: запись загрузится, отказа здесь нет (Я-07 ядра).
 */
function withReplacedTotals(plan: Plan, data: Data, now: string): Plan {
  const incoming = plan.writes.entries ?? []
  if (incoming.length === 0) return plan

  const { tombstones, notes } = replacedTotals(ledgerData(data), incoming, now)
  if (tombstones.length === 0) return plan

  return {
    ...plan,
    writes: { ...plan.writes, entries: [...incoming, ...tombstones] },
    removed: [...(plan.removed ?? []), { count: tombstones.length, forms: TOTAL_FORMS }],
    notes: [
      ...(plan.notes ?? []),
      ...notes.map((text) => ({ section: entriesImportSpec.section, title: 'итог периода', text })),
    ],
  }
}

/**
 * Привязка чеков к операциям (Р-63, п. 6) — `summary/receipt-links.ts`.
 *
 * Новый чек ищет операцию в базе и в этом файле; чек базы без операции —
 * среди пришедших, а названный этим же файлом (`repeated`) — и среди прежних.
 * Операцию чека удалили — он тоже без операции. Привязанный чек базы —
 * «Изменится» (Я-07 ядра), операция чека за наличные — «Добавится», несколько
 * подходящих — заметка: выбирает человек на чеке.
 *
 * `current` — база вместе с разобранным файлом: справочники, заведённые им
 * же (счёт, категория), нужны созданию операции. Операции и чеки базы —
 * из `data`, пришедшие — из плана: он уже прошёл сверку и замену итогов.
 */
function withReceipts(
  plan: Plan,
  repeated: ReadonlySet<string>,
  current: Data,
  data: Data,
  ctx: ImportContext,
): Plan {
  const fresh = plan.writes.receipts ?? []
  const incoming = (plan.writes.entries ?? []).filter((each) => !each.deleted)
  // Чек, за который платил другой, операции не ждёт (Р-71).
  const others = paidByOthers(data)
  const waiting = unlinkedReceipts(withoutGoneEntries(data.receipts, data.entries), others)
  const looking = incoming.length > 0 ? waiting : waiting.filter((each) => repeated.has(each.ext))
  if (fresh.length === 0 && looking.length === 0) return plan

  const result = linkReceipts({
    fresh,
    receipts: data.receipts,
    others,
    repeated,
    entries: data.entries,
    incoming,
    accounts: current.accounts,
    currencies: current.currencies,
    categories: current.categories,
    newId: ctx.newId,
    now: ctx.now,
  })

  const added = result.entries.length === 0 || plan.added.some((each) => each.forms === ENTRY_FORMS)
    ? plan.added.map((each) =>
        each.forms === ENTRY_FORMS ? { ...each, count: each.count + result.entries.length } : each,
      )
    : [...plan.added, { count: result.entries.length, forms: ENTRY_FORMS }]

  return {
    ...plan,
    writes: {
      ...plan.writes,
      receipts: result.receipts,
      ...(result.entries.length > 0 ? { entries: [...(plan.writes.entries ?? []), ...result.entries] } : {}),
    },
    added,
    changed: [...(plan.changed ?? []), { count: result.linked, forms: RECEIPT_FORMS }].filter(
      (each) => each.count > 0,
    ),
    notes: [
      ...(plan.notes ?? []),
      ...result.notes.map((each) => ({ section: receiptsImportSpec.section, ...each })),
    ],
  }
}

/**
 * Промпт для беседы. Разделы собираются со справочниками внутри: беседа
 * обязана знать мои счета, категории и то, по какой день уже загружено
 * (Р-12, пп. 5, 8). `address` — адрес приложения, где открыт промпт: по нему
 * беседа собирает ссылку на чек (Р-65).
 */
export function importPrompt(data: Data, day: DateStr, address?: string): string {
  const ledger = ledgerData(data)
  const lastDays = new Map(data.accounts.map((account) => [account.id, lastDayOn(data.entries, account.id)]))
  return importing.buildPrompt(
    [...ledgerSpecs(ledger, lastDays), ...receiptsSpecs(data, address), ...capitalSpecs(data)],
    day,
  )
}

/**
 * Короткий промпт экрана «Чек» (Р-104): только раздел чеков. Его хранят
 * в проекте ИИ и шлют к нему одни фото, поэтому ничего, что стареет за дни.
 */
export function receiptPrompt(
  data: Pick<Data, 'accounts' | 'categories' | 'goodsCategories'>,
  day: DateStr,
  address?: string,
): string {
  return importing.buildPrompt([receiptsOnlySpec(data, address)], day)
}
