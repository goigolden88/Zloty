/**
 * Демо-данные «Злотых» (Я-44, Я-45 «FamilyCore»): выдуманные записи каждого
 * хранилища от дня входа в демо — настройки учёта с целью, рубль и доллар
 * с курсом, три счёта, категории, регулярная, операции за три прошлых
 * месяца и текущий по день входа, снимки счетов с заметкой к капиталу,
 * поездка особым периодом; в долгах — разовый долг с частичным возвратом
 * и комната с событием, тратами и переводом; чеки магазинов на операции
 * «Продуктов» двух прошлых месяцев (Р-63) и чек кафе, разделённый на троих
 * (Р-68); два получателя в «Прочем» — для «Разобрать» (Р-81); подписка
 * без регулярной и подорожавшая «Связь» — для «Нашёл сам» (Р-82). Даты —
 * от `day`, так демо всегда живое.
 *
 * Ядро кладёт эти записи в свою базу `zloty-demo` при её создании;
 * синхронизации у неё нет. Репозиторий публичный — ничего настоящего.
 *
 * Правила модели держит и демо: сумма — целое в минимальных единицах
 * с кодом валюты (Р-04), долги — не расход и не доход (Р-05), настройки
 * учёта — одна запись, «я» — один человек. Итоги экранов не подгоняются:
 * их считают сами экраны.
 *
 * Живёт в `screens/`, а не в `app/`: знает и учёт, и капитал, и долги, как
 * срез итогов. Полноту проверяет `checkDemo` ядра — `demo.test.ts`: новое
 * хранилище без строки здесь — красный тест.
 */

import { addDays, addMonths, lastDayOf, monthOf, type DateStr } from '../shared/core/dates.ts'
import { ulid } from '../shared/core/id.ts'
import { OTHER_CATEGORY } from '../modules/ledger/payee.ts'
import { GOODS_CATEGORIES, OTHER_GOODS, starterGoodsId } from '../modules/receipts/goods.ts'
import { receiptTitle } from '../summary/receipt-links.ts'
import { receiptShares } from '../summary/receipt-split.ts'
import type {
  Account,
  Balance,
  Category,
  Currency,
  Entry,
  GoodsCategory,
  LineMark,
  Loan,
  Note,
  Person,
  Profile,
  Rate,
  Receipt,
  ReceiptLine,
  Recurring,
  Repayment,
  Room,
  RoomEvent,
  RoomSpend,
  RoomTransfer,
  SpecialPeriod,
  StoreRecord,
} from '../app/model.ts'

/** Записи демо по хранилищам — форма `AppConfig.demo`. */
export type DemoData = { [S in keyof StoreRecord]: StoreRecord[S][] }

/** Основная валюта демо и вторая — у брокерского счёта и в показе капитала. */
const BASE = 'RUB'
const SECOND = 'USD'

/** Сколько прошлых месяцев учёта в демо: хватает на обычный месяц и «Вышло за обычное». */
const PAST_MONTHS = 3

/** Рубли в копейки: в модели суммы — целые в минимальных единицах (Р-04). */
const kop = (rubles: number) => Math.round(rubles * 100)

/**
 * Месяц учёта: число месяца, категория, сумма в рублях, счёт. Регулярная
 * «Связь» и поездка — отдельно. Чтобы месяцы не были копией друг друга,
 * суммы трат умножаются на множитель месяца.
 */
type Line = { dom: number; category: string; rubles: number; account?: 'cash' }

const INCOME: readonly Line[] = [
  { dom: 1, category: 'Зарплата', rubles: 120000 },
  { dom: 16, category: 'Зарплата', rubles: 60000 },
]

const EXPENSES: readonly Line[] = [
  // Первого числа — чтобы у наличных были записи и тогда, когда в демо вошли первого.
  { dom: 1, category: 'Транспорт', rubles: 240, account: 'cash' },
  { dom: 2, category: 'Жильё', rubles: 35000 },
  { dom: 3, category: 'Продукты', rubles: 4200 },
  { dom: 5, category: 'Транспорт', rubles: 2500 },
  { dom: 7, category: 'Продукты', rubles: 1800, account: 'cash' },
  { dom: 8, category: 'Продукты', rubles: 5100 },
  { dom: 12, category: 'Кафе', rubles: 1800 },
  { dom: 13, category: 'Продукты', rubles: 3900 },
  { dom: 18, category: 'Продукты', rubles: 4600 },
  { dom: 20, category: 'Здоровье', rubles: 3000 },
  { dom: 23, category: 'Продукты', rubles: 5300 },
  { dom: 24, category: 'Кафе', rubles: 2400 },
  { dom: 27, category: 'Продукты', rubles: 3700 },
]

/**
 * Для «Разобрать» (Р-81): строки выписки с получателем, по номеру прошлого
 * месяца. Аптеку уже относили в «Здоровье» — её категория подскажется сама;
 * мастерскую человек видит впервые.
 */
const BY_PAYEE: readonly { at: number; dom: number; category: string; rubles: number; bankText: string }[] = [
  { at: 0, dom: 15, category: 'Здоровье', rubles: 640, bankText: 'АПТЕКА ПОДОРОЖНИК 640.00 RUB' },
  { at: 1, dom: 4, category: 'Здоровье', rubles: 385, bankText: 'АПТЕКА ПОДОРОЖНИК 385.00 RUB' },
  { at: 1, dom: 26, category: OTHER_CATEGORY, rubles: 720, bankText: 'АПТЕКА ПОДОРОЖНИК 720.00 RUB' },
  { at: 2, dom: 15, category: OTHER_CATEGORY, rubles: 450, bankText: 'АПТЕКА ПОДОРОЖНИК 450.00 RUB' },
  { at: 0, dom: 21, category: OTHER_CATEGORY, rubles: 1200, bankText: 'ИП МАСТЕРОВ 1200.00 RUB' },
  { at: 1, dom: 19, category: OTHER_CATEGORY, rubles: 900, bankText: 'ИП МАСТЕРОВ 900.00 RUB' },
  { at: 2, dom: 21, category: OTHER_CATEGORY, rubles: 1500, bankText: 'ИП МАСТЕРОВ 1500.00 RUB' },
]

/**
 * Для «Нашёл сам» (Р-82): подписка, которую ещё не завели регулярной, — каждый
 * месяц одного числа, — и «Связь», подорожавшая в последнем платеже.
 */
const SUBSCRIPTION = { dom: 14, category: 'Отдых', rubles: 299, bankText: 'ЗВУКОТЕКА 299.00 RUB' }
const PHONE = { dom: 10, rubles: 650, raised: 720 }

/** Множитель трат по месяцам, от давнего к текущему: жизнь, а не таблица. */
const SPREAD = [0.94, 1.08, 0.97, 1.03]

/**
 * Остатки в рублях на первый снимок; дальше они сходятся с операциями
 * (Р-79), кроме наличных на день входа: там не хватает `CASH_GAP`.
 */
const FIRST_HELD = { bank: 210000, cash: 15000 }
const CASH_GAP = 350

/** Брокерский счёт на конец прошлых месяцев и на день входа, в долларах: операций у него нет. */
const BROKER_HELD = [4000, 4150, 4080, 4420]

/** Курс доллара на те же даты — выдуманный. */
const USD_RUB = [92.4, 90.8, 93.1, 91.6]

/**
 * Строка демо-чека: цена в рублях. Последняя строка чека добирает сумму
 * до суммы операции — так сумма строк всегда равна итогу (Р-63).
 */
type Item = { text: string; product: string; goods: string; qty: number; unit: ReceiptLine['unit']; rubles: number; pack?: number }

const MILK = (rubles: number): Item => ({
  text: 'МОЛОКО 3,2% 930МЛ',
  product: 'Молоко',
  goods: 'Молочное и яйца',
  qty: 2,
  unit: 'pcs',
  rubles,
  pack: 0.93,
})
const BREAD: Item = { text: 'ХЛЕБ РЖАНОЙ', product: 'Хлеб', goods: 'Хлеб и выпечка', qty: 1, unit: 'pcs', rubles: 62 }
const APPLES: Item = { text: 'ЯБЛОКИ ВЕС', product: 'Яблоки', goods: 'Овощи и фрукты', qty: 1.5, unit: 'kg', rubles: 140 }
const SOAP: Item = { text: 'МЫЛО ДЕТСКОЕ', product: 'Мыло', goods: 'Гигиена', qty: 1, unit: 'pcs', rubles: 75 }
/** Добирает сумму чека: мясо на вес. */
const MEAT = { text: 'ГОВЯДИНА ВЕС', product: 'Говядина', goods: 'Мясо и рыба', perKg: 900 }

export function demo(day: DateStr): DemoData {
  const at = `${day}T08:00:00.000Z`
  const stamp = Date.parse(at)
  let n = 0
  /** `Base` записи: id по времени входа, по порядку. */
  const base = () => ({ id: ulid(stamp + n++), updatedAt: at })
  const rub = (rubles: number) => ({ amount: kop(rubles), currency: BASE })

  const profile: Profile[] = [{ ...base(), baseCurrency: BASE, showCurrency: SECOND, savingsGoal: 0.2 }]

  const currencies: Currency[] = [
    { ...base(), code: BASE, name: 'Рубль', decimals: 2, order: 0 },
    { ...base(), code: SECOND, name: 'Доллар', decimals: 2, order: 1 },
  ]

  const bank: Account = { ...base(), name: 'Северный банк', currency: BASE, kind: 'savings', order: 0 }
  const cash: Account = { ...base(), name: 'Наличные', currency: BASE, kind: 'savings', cash: true, order: 1 }
  const broker: Account = { ...base(), name: 'Брокерский счёт', currency: SECOND, kind: 'investment', order: 2 }
  const accounts = [bank, cash, broker]

  const categories: Category[] = [
    ...['Жильё', 'Продукты', 'Транспорт', 'Связь', 'Кафе', 'Здоровье', 'Отдых', OTHER_CATEGORY].map(
      (name, order): Category => ({ ...base(), name, side: 'expense', order }),
    ),
    ...['Зарплата', 'Подработка'].map((name, order): Category => ({ ...base(), name, side: 'income', order })),
  ]
  const categoryId = (name: string) => categories.find((each) => each.name === name)?.id ?? ''

  const now = monthOf(day)
  const first = addMonths(now, -PAST_MONTHS)
  const months = Array.from({ length: PAST_MONTHS + 1 }, (_, at) => addMonths(first, at))
  const dateIn = (month: string, dom: number) => `${month}-${String(dom).padStart(2, '0')}`

  const phone: Recurring = {
    ...base(),
    name: 'Связь',
    categoryId: categoryId('Связь'),
    accountId: bank.id,
    expected: rub(PHONE.rubles),
    every: { months: 1 },
    from: first,
    order: 0,
  }

  /** Последний месяц, за который «Связь» уже списалась: в нём она и подорожала. */
  const phonePaid = dateIn(now, PHONE.dom) <= day ? now : addMonths(now, -1)

  const entries: Entry[] = []
  const put = (entry: Omit<Entry, 'id' | 'updatedAt'>) => {
    // Демо — по день входа: будущих операций не бывает.
    if (entry.date && entry.date <= day) entries.push({ ...base(), ...entry })
  }

  months.forEach((month, index) => {
    const spread = SPREAD[index] ?? 1
    for (const line of INCOME) {
      put({ kind: 'income', accountId: bank.id, money: rub(line.rubles), date: dateIn(month, line.dom), categoryId: categoryId(line.category) })
    }
    // Подработка — не каждый месяц: доход тоже бывает неровным.
    if (index % 2 === 1) {
      put({ kind: 'income', accountId: bank.id, money: rub(15000), date: dateIn(month, 22), categoryId: categoryId('Подработка') })
    }
    for (const line of EXPENSES) {
      put({
        kind: 'expense',
        accountId: line.account === 'cash' ? cash.id : bank.id,
        money: rub(Math.round(line.rubles * spread)),
        date: dateIn(month, line.dom),
        categoryId: categoryId(line.category),
      })
    }
    put({
      kind: 'expense',
      accountId: bank.id,
      money: month === phonePaid ? rub(PHONE.raised) : phone.expected,
      date: dateIn(month, PHONE.dom),
      categoryId: phone.categoryId,
      recurringId: phone.id,
      for: month,
    })
    put({
      kind: 'expense',
      accountId: bank.id,
      money: rub(SUBSCRIPTION.rubles),
      date: dateIn(month, SUBSCRIPTION.dom),
      categoryId: categoryId(SUBSCRIPTION.category),
      bankText: SUBSCRIPTION.bankText,
    })
    // Перевод между своими счетами: не расход и не доход (Р-12).
    put({ kind: 'transfer', accountId: bank.id, toAccountId: cash.id, money: rub(5000), date: dateIn(month, 6) })
  })

  for (const { at, dom, category, rubles, bankText } of BY_PAYEE) {
    put({ kind: 'expense', accountId: bank.id, money: rub(rubles), date: dateIn(months[at] ?? first, dom), categoryId: categoryId(category), bankText })
  }

  // Поездка позапрошлого месяца — особый период (Р-55): её траты особые
  // сами, без пометки, и в обычный месяц не идут.
  const tripMonth = addMonths(now, -2)
  const specials: SpecialPeriod[] = [
    { ...base(), from: dateIn(tripMonth, 9), to: dateIn(tripMonth, 11), title: 'Поездка к морю' },
  ]
  put({ kind: 'expense', accountId: bank.id, money: rub(18500), date: dateIn(tripMonth, 9), categoryId: categoryId('Отдых'), note: 'Гостиница' })
  put({ kind: 'expense', accountId: bank.id, money: rub(6200), date: dateIn(tripMonth, 10), categoryId: categoryId('Кафе') })

  // Снимки — на конец каждого прошлого месяца и на день входа; курс — на те
  // же даты, иначе брокерский счёт выпал бы из капитала без курса (Р-04).
  const snapshotDates = [...months.slice(0, -1).map(lastDayOf), day]
  const balances: Balance[] = []
  const rates: Rate[] = []
  /** Сколько операции прибавили счёту после прошлого снимка и по этот день. */
  const flow = (accountId: string, after: string, through: string) =>
    entries.reduce((sum, each) => {
      if (!each.date || each.date <= after || each.date > through) return sum
      if (each.toAccountId === accountId) return sum + each.money.amount
      if (each.accountId !== accountId) return sum
      return each.kind === 'income' ? sum + each.money.amount : sum - each.money.amount
    }, 0)
  let bankHeld = kop(FIRST_HELD.bank)
  let cashHeld = kop(FIRST_HELD.cash)
  snapshotDates.forEach((date, index) => {
    const previous = snapshotDates[index - 1]
    if (previous) {
      bankHeld += flow(bank.id, previous, date)
      cashHeld += flow(cash.id, previous, date)
    }
    const gap = date === day ? kop(CASH_GAP) : 0
    balances.push({ ...base(), accountId: bank.id, date, amount: bankHeld })
    balances.push({ ...base(), accountId: cash.id, date, amount: cashHeld - gap })
    balances.push({ ...base(), accountId: broker.id, date, amount: kop(BROKER_HELD[index] ?? 0) })
    rates.push({ ...base(), date, from: SECOND, to: BASE, rate: USD_RUB[index] ?? 1, source: 'manual' })
  })

  const notes: Note[] = [
    {
      ...base(),
      about: 'capital',
      date: snapshotDates[1] ?? day,
      text: 'Брокерский немного просел вслед за рынком — не продаю',
    },
  ]

  // ─── Чеки (Р-63) ─────────────────────────────────────────────────────────

  // Чек — на операцию «Продуктов»: тот же счёт, дата и сумма. Молоко
  // в «Ромашке» в двух месяцах по разной цене; третий чек — другой сети.
  const goodsCategories: GoodsCategory[] = []
  const goodsId = (name: string) => {
    const id = starterGoodsId(name)
    if (!goodsCategories.some((each) => each.id === id)) {
      goodsCategories.push({ id, updatedAt: at, name, order: GOODS_CATEGORIES.indexOf(name) })
    }
    return id
  }
  const receipts: Receipt[] = []
  const receiptOn = (
    month: string | undefined,
    dom: number,
    account: Account,
    shop: string,
    chain: string,
    items: readonly Item[],
    discount = 0,
  ) => {
    if (!month) return
    const date = dateIn(month, dom)
    const entry = entries.find(
      (each) => each.date === date && each.accountId === account.id && each.categoryId === categoryId('Продукты'),
    )
    if (!entry) return
    const lines: ReceiptLine[] = items.map((item) => {
      const line: ReceiptLine = {
        text: item.text,
        product: item.product,
        qty: item.qty,
        unit: item.unit,
        price: kop(item.rubles),
        sum: Math.round(kop(item.rubles) * item.qty),
        goodsCategoryId: goodsId(item.goods),
      }
      if (item.pack) line.pack = item.pack
      return line
    })
    const rest = entry.money.amount + kop(discount) - lines.reduce((total, line) => total + line.sum, 0)
    lines.push({
      text: MEAT.text,
      product: MEAT.product,
      qty: Math.round((rest / kop(MEAT.perKg)) * 1000) / 1000,
      unit: 'kg',
      price: kop(MEAT.perKg),
      sum: rest,
      goodsCategoryId: goodsId(MEAT.goods),
    })
    if (discount > 0) {
      lines.push({ text: 'СКИДКА ПО КАРТЕ', qty: 1, unit: 'pcs', sum: kop(discount), discount: true, goodsCategoryId: goodsId(OTHER_GOODS) })
    }
    receipts.push({
      ...base(),
      date,
      time: '18:30',
      shop,
      chain,
      accountId: account.id,
      total: entry.money,
      categoryId: entry.categoryId,
      lines,
      entryId: entry.id,
      ext: `fiscal:7380000000000001:${receipts.length + 1}:${1000000 + receipts.length}`,
    })
  }
  receiptOn(months[1], 3, bank, 'ООО «Ромашка-Ритейл», магазин 7', 'Ромашка', [MILK(89.9), BREAD, APPLES], 50)
  receiptOn(months[2], 3, bank, 'ООО «Ромашка-Ритейл», магазин 7', 'Ромашка', [MILK(94.9), BREAD, SOAP])
  receiptOn(months[2], 7, cash, 'ИП Лютикова, «Васильки»', 'Васильки', [MILK(99), APPLES])

  // ─── Долги ───────────────────────────────────────────────────────────────

  const me: Person = { ...base(), name: 'Я', self: true }
  const anya: Person = { ...base(), name: 'Аня', starred: true }
  const borya: Person = { ...base(), name: 'Боря' }
  const vera: Person = { ...base(), name: 'Вера' }
  const people = [me, anya, borya, vera]

  const loan: Loan = {
    ...base(),
    personId: vera.id,
    direction: 'lent',
    money: rub(10000),
    date: addDays(day, -40),
    note: 'до зарплаты',
  }
  const repayments: Repayment[] = [{ ...base(), loanId: loan.id, money: rub(4000), date: addDays(day, -12) }]

  const room: Room = { ...base(), name: 'Дача', currency: BASE, personIds: [me.id, anya.id, borya.id] }
  const event: RoomEvent = {
    ...base(),
    roomId: room.id,
    name: 'Шашлыки',
    date: addDays(day, -20),
    personIds: [me.id, anya.id, borya.id],
  }
  const everyone = event.personIds.map((personId) => ({ personId }))
  const roomSpends: RoomSpend[] = [
    { ...base(), eventId: event.id, date: event.date, title: 'Мясо и овощи', payerId: me.id, amount: kop(6000), split: everyone },
    { ...base(), eventId: event.id, date: event.date, title: 'Аренда беседки', payerId: anya.id, amount: kop(3000), split: everyone },
  ]

  // Разделённый чек кафе (Р-68): лимонады — два Боре и один Вере, пицца —
  // без отметок, на всех. Доли считает та же функция, что и форма.
  const cafe = entries.find((each) => each.date === dateIn(months[2] ?? first, 12) && each.categoryId === categoryId('Кафе'))
  const cafeRooms: Room[] = []
  const cafeEvents: RoomEvent[] = []
  if (cafe?.date) {
    const dish = (text: string, product: string, goods: string, rubles: number, who?: LineMark[]): ReceiptLine => {
      const line: ReceiptLine = { text, product, qty: 1, unit: 'pcs', price: kop(rubles), sum: kop(rubles), goodsCategoryId: goodsId(goods) }
      if (who) line.who = who
      return line
    }
    const lemonade = dish('ЛИМОНАД 0,3Л', 'Лимонад', 'Напитки', 150, [{ personId: borya.id, parts: 2 }, { personId: vera.id }])
    const lines: ReceiptLine[] = [
      dish('ПИЦЦА БОЛЬШАЯ', 'Пицца', 'Готовая еда', 690),
      { ...lemonade, qty: 3, sum: lemonade.sum * 3 },
      dish('СУП ДНЯ', 'Суп', 'Готовая еда', 320, [{ personId: me.id }]),
    ]
    // Последнее блюдо добирает сумму операции — итог чека равен ей.
    const rest = cafe.money.amount - lines.reduce((total, line) => total + line.sum, 0)
    lines.push({ ...dish('ДЕСЕРТ ДНЯ', 'Десерт', 'Сладкое', 0, [{ personId: vera.id }]), price: rest, sum: rest })
    const receipt: Receipt = {
      ...base(),
      date: cafe.date,
      time: '20:10',
      shop: 'Кафе «Одуванчик»',
      accountId: cafe.accountId,
      total: cafe.money,
      categoryId: cafe.categoryId,
      lines,
      entryId: cafe.id,
      ext: `fiscal:7380000000000001:${receipts.length + 1}:${1000000 + receipts.length}`,
    }
    receipts.push(receipt)
    const personIds = [me.id, borya.id, vera.id]
    const cafeRoom: Room = { ...base(), name: 'Боря, Вера', currency: BASE, personIds }
    const dinner: RoomEvent = { ...base(), roomId: cafeRoom.id, name: receiptTitle(receipt), date: receipt.date, personIds }
    cafeRooms.push(cafeRoom)
    cafeEvents.push(dinner)
    roomSpends.push({
      id: receipt.id,
      updatedAt: at,
      eventId: dinner.id,
      date: receipt.date,
      title: receipt.shop,
      payerId: me.id,
      amount: receipt.total.amount,
      split: [...receiptShares(receipt, personIds, me.id)].map(([personId, share]) => ({ personId, share })),
    })
  }

  const roomTransfers: RoomTransfer[] = [
    { ...base(), roomId: room.id, date: addDays(day, -15), fromId: borya.id, toId: me.id, amount: kop(2000), note: 'на Северный банк' },
  ]

  return {
    profile,
    currencies,
    accounts,
    categories,
    recurring: [phone],
    rates,
    entries,
    balances,
    people,
    rooms: [room, ...cafeRooms],
    roomEvents: [event, ...cafeEvents],
    roomSpends,
    roomTransfers,
    loans: [loan],
    repayments,
    notes,
    specials,
    goodsCategories,
    receipts,
  }
}
