import 'fake-indexeddb/auto'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { db } from './app/core.ts'
import type { Account, Category, Entry, Note, Recurring } from './app/model.ts'
import { offRemoval } from './modules/ledger/month-off.ts'
import type { RemindData } from './modules/ledger/remind.ts'
import { dayTopics, RECURRING_DAY_KEYS, reminders } from './notify.ts'
import { DAY_KEYS } from './shared/notify.ts'

// До загрузки модулей: клиент «Звонка» берёт часы, когда собирается.
vi.hoisted(() => vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 8, 8, 12) }))

/** Всё выдумано: счета, суммы, названия (CLAUDE.md, «Личные данные»). */
const AT = '2026-09-01T10:00:00.000Z'

const BANK: Account = { id: 'acc', updatedAt: AT, name: 'Синий банк', currency: 'RUB', kind: 'savings', order: 0 }
const LINK: Category = { id: 'cat', updatedAt: AT, name: 'Связь', side: 'expense', order: 0 }
const PHONE: Recurring = {
  id: 'r',
  updatedAt: AT,
  name: 'Связь',
  categoryId: LINK.id,
  accountId: BANK.id,
  expected: { amount: 60000, currency: 'RUB' },
  every: { months: 1 },
  from: '2026-01',
  order: 0,
}
/** Есть июль, августа нет: в сентябре пора внести месяц, и связь ещё не оплачена. */
const JULY: Entry = {
  id: 'e',
  updatedAt: AT,
  kind: 'expense',
  accountId: BANK.id,
  money: { amount: 1000, currency: 'RUB' },
  date: '2026-07-10',
}

const DATA: RemindData = { entries: [JULY], recurring: [PHONE], categories: [LINK], accounts: [BANK], notes: [] }

/** Отметка «не учитываю» (Р-107). */
const off = (month: string): Note => ({ id: `off-${month}`, updatedAt: AT, about: 'month', date: `${month}-01`, text: 'выписок не будет' })

/** Условные имена тем, у которых в этот день есть повод. */
const called = (data: RemindData, day: number, ringing: boolean) =>
  dayTopics(data, `2026-09-${String(day).padStart(2, '0')}`, ringing).flatMap((each) => (each.notice ? [each.tag] : []))

describe('по каким числам зовёт', () => {
  it.each([
    [2, [], []],
    [3, ['t1'], ['t1']],
    [4, ['t1'], []],
    [10, ['t1', 't2'], ['t1', 't2']],
    [11, ['t1', 't2'], []],
    [20, ['t1', 't2'], ['t1', 't2']],
    [21, ['t1', 't2'], []],
  ])('%i-е: без звонка — %j, со звонком — %j', (day, daily, rings) => {
    expect(called(DATA, day, false)).toEqual(daily)
    expect(called(DATA, day, true)).toEqual(rings)
  })

  it('пустая база молчит — и со звонком, и без него', () => {
    const empty: RemindData = { entries: [], recurring: [], categories: [], accounts: [], notes: [] }
    for (const day of [2, 3, 4, 10, 20, 21]) {
      expect(called(empty, day, false)).toEqual([])
      expect(called(empty, day, true)).toEqual([])
    }
  })

  it('записал — сегодняшнего повода больше нет', () => {
    const august: Entry = { ...JULY, id: 'e2', date: '2026-08-10' }
    const paid: Entry = { ...JULY, id: 'e3', date: '2026-09-05', recurringId: PHONE.id }
    expect(called({ ...DATA, entries: [JULY, august] }, 10, true)).toEqual(['t2'])
    expect(called({ ...DATA, entries: [JULY, august, paid] }, 10, true)).toEqual([])
  })

  it('месяц отмечен «не учитываю» — своя тема молчит, соседняя зовёт (Р-108)', () => {
    for (const ringing of [false, true]) {
      expect(called({ ...DATA, notes: [off('2026-08')] }, 10, ringing)).toEqual(['t2'])
      expect(called({ ...DATA, notes: [off('2026-09')] }, 10, ringing)).toEqual(['t1'])
      expect(called({ ...DATA, notes: [off('2026-08'), off('2026-09')] }, 10, ringing)).toEqual([])
    }
  })

  it('сумм в уведомлениях нет', () => {
    for (const { notice } of dayTopics(DATA, '2026-09-10', true)) {
      expect(`${notice?.title} ${notice?.body}`).not.toMatch(/600|₽|RUB/)
    }
  })

  it('у тем разные ключи дня: громкое одной не закрывает день другой', () => {
    const keys = dayTopics(DATA, '2026-09-10', false).flatMap((each) => [each.loudKey, each.quietKey])
    expect(new Set(keys).size).toBe(keys.length)
  })
})

describe('месяц не внесён и регулярные ждут', () => {
  beforeAll(async () => {
    await db.put('accounts', BANK)
    await db.put('categories', LINK)
    await db.put('recurring', PHONE)
    await db.put('entries', JULY)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('на сервер уходят день, час и условное имя темы — ни записей, ни текстов', async () => {
    const sent: { path: string; body: string }[] = []
    vi.stubGlobal('Notification', { permission: 'granted', requestPermission: () => Promise.resolve('granted') })
    vi.stubGlobal('registration', {
      pushManager: {
        getSubscription: () => Promise.resolve(null),
        subscribe: () => Promise.resolve({ endpoint: 'https://push.example.test/1', options: {} }),
      },
    })
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
      sent.push({ path: new URL(url).pathname, body: String(init?.body ?? '') })
      return Promise.resolve(new Response(JSON.stringify({ key: 'AQID' })))
    })

    expect(await reminders.enableReminders()).toBe('on')
    // Первым уходит пустой план — само включение; следом — посчитанный.
    const text = sent.filter((each) => each.path === '/v1/plan').at(-1)?.body ?? '{}'
    const plan = JSON.parse(text) as { app: string; alarms: { id: string; topic: string; at: number }[] }
    expect(plan.app).toBe('zloty')
    expect(plan.alarms.map((each) => each.id).sort()).toEqual([
      't1-2026-09-10',
      't1-2026-09-20',
      't2-2026-09-10',
      't2-2026-09-20',
    ])
    expect(plan.alarms.map((each) => new Date(each.at).getHours())).toEqual([20, 20, 20, 20])
    expect(text).not.toMatch(/[а-яё]|60000|RUB/i)
  })

  it('отметил месяц — звонки переставлены без перезапуска, вернул — встали обратно (Р-108)', async () => {
    let alarms: string[] = []
    vi.stubGlobal('Notification', { permission: 'granted', requestPermission: () => Promise.resolve('granted') })
    vi.stubGlobal('registration', {
      pushManager: {
        getSubscription: () => Promise.resolve(null),
        subscribe: () => Promise.resolve({ endpoint: 'https://push.example.test/1', options: {} }),
      },
    })
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
      if (new URL(url).pathname === '/v1/plan') {
        const plan = JSON.parse(String(init?.body)) as { alarms: { id: string }[] }
        alarms = plan.alarms.map((each) => each.id).sort()
      }
      return Promise.resolve(new Response(JSON.stringify({ key: 'AQID' })))
    })
    // `start` слушает страницу: здесь её нет, а важны только правки базы.
    const page = { addEventListener: () => undefined, removeEventListener: () => undefined, visibilityState: 'visible' }
    vi.stubGlobal('window', page)
    vi.stubGlobal('document', page)

    await reminders.enableReminders()
    const stop = reminders.bell?.start()
    try {
      const all = ['t1-2026-09-10', 't1-2026-09-20', 't2-2026-09-10', 't2-2026-09-20']
      // Пересчёт при открытии — позади: дальше план меняет только правка базы.
      // Прежний план сервер уже знает от теста выше, второй раз он не уходит.
      await reminders.bell?.replan()
      await db.put('notes', off('2026-08'))
      await vi.waitFor(() => expect(alarms).toEqual(all.slice(2)), 5000)
      await db.updateMany('notes', (fresh) => offRemoval(fresh, '2026-08'))
      await vi.waitFor(() => expect(alarms).toEqual(all), 5000)
    } finally {
      stop?.()
    }
  }, 20_000)

  it('браузер разбудил — приходят оба напоминания, каждое один раз в день', async () => {
    const shown: string[] = []
    const registration = {
      scope: 'https://example.test/Zloty/',
      showNotification: (title: string) => {
        shown.push(title)
        return Promise.resolve()
      },
    } as unknown as ServiceWorkerRegistration

    const noon = new Date(2026, 8, 10, 13)
    expect(await reminders.remind(registration, { now: noon })).toBe('shown')
    expect(shown).toEqual(['Пора внести месяц', 'Регулярная не внесена'])
    // День каждой темы — под своим именем, а не под тем, что подставит ядро.
    expect(await db.settings.get(DAY_KEYS.loud)).toBe('2026-09-10')
    expect(await db.settings.get(RECURRING_DAY_KEYS.loud)).toBe('2026-09-10')

    expect(await reminders.remind(registration, { now: new Date(2026, 8, 10, 15) })).toBe('already')
    expect(shown).toHaveLength(2)
  })
})
