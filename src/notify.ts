/**
 * Напоминания.
 *
 * Механика — звонок в выбранный час, запасное пробуждение браузера, тихие
 * часы, не чаще раза в день, журнал, разрешение — ядра (`shared/notify.ts`,
 * `shared/bell.ts`). Своё здесь — о чём напоминать: правила в
 * `modules/ledger/remind.ts` и тексты.
 *
 * Тем две, и они про разное: месяц, который не внесён, и регулярные,
 * которых ещё нет. У каждой свои ключи дня: громкое одной не глушит другую.
 *
 * Живёт на уровне приложения, рядом с `app.tsx`, а не в модуле: оно знает
 * и записи, и регулярные. Тот же объект зовут работник (`remind`, `ring`),
 * `app.tsx` (`bell.start`) и «Настройки».
 */

import { DAY_KEYS, createReminders, type Topic } from './shared/notify.ts'
import { db, sync } from './app/core.ts'
import {
  callsOn,
  MONTH_RING_DAYS,
  monthNotice,
  RECURRING_RING_DAYS,
  recurringNotice,
  type RemindData,
} from './modules/ledger/remind.ts'
import { zvonok } from './push.ts'

/**
 * Имена тем уходят на сервер вместе с датами, поэтому условные (Р-77; Я-51
 * «FamilyCore»): `t1` — месяц не внесён, `t2` — регулярные платежи. После
 * выпуска не меняются и не переиспользуются: следующая тема — `t3`.
 */
export const MONTH_TOPIC = 't1'
const RECURRING_TOPIC = 't2'

/**
 * День напоминания о регулярных — отдельно от дня напоминания о месяце
 * (`DAY_KEYS`): на общих ключах первая тема закрывала день и второй. Лежат
 * на устройствах — не переименовываются.
 */
export const RECURRING_DAY_KEYS = { loud: 'reminderRecurringDay', quiet: 'reminderRecurringQuietDay' } as const

/** Время напоминания, пока человек не выбрал своё. */
export const DEFAULT_TIME = '20:00'

/**
 * Темы на день. Чистая: ядро зовёт её и на дни вперёд — ставит будильники.
 * `ringing` — звонок включён, и звать можно реже (`callsOn`).
 */
export function dayTopics(data: RemindData, day: string, ringing: boolean): Topic[] {
  return [
    {
      notice: callsOn(day, ringing, MONTH_RING_DAYS) ? monthNotice(data, day) : null,
      tag: MONTH_TOPIC,
      target: '/import',
      loudKey: DAY_KEYS.loud,
      quietKey: DAY_KEYS.quiet,
    },
    {
      notice: callsOn(day, ringing, RECURRING_RING_DAYS) ? recurringNotice(data, day) : null,
      tag: RECURRING_TOPIC,
      // Блок «Регулярные» живёт на «Операциях»: тап по уведомлению ведёт
      // туда, где это можно закрыть, а не на главный экран.
      target: '/entries',
      loudKey: RECURRING_DAY_KEYS.loud,
      quietKey: RECURRING_DAY_KEYS.quiet,
    },
  ]
}

export const reminders = createReminders(
  db.settings,
  {
    async topics(day, ringing) {
      const [entries, recurring, categories, accounts, notes] = await Promise.all([
        db.getAll('entries'),
        db.getAll('recurring'),
        db.getAll('categories'),
        db.getAll('accounts'),
        // Отметки «месяц не учитывается» (Р-108).
        db.getAll('notes'),
      ])
      return dayTopics({ entries, recurring, categories, accounts, notes }, day, ringing)
    },
    idle: {
      title: 'Напоминать не о чем',
      body: 'Поводов на сегодня нет. Уведомление пришло, чтобы было видно: они доходят.',
      tag: MONTH_TOPIC,
      target: '/',
    },
  },
  {
    zvonok,
    db,
    time: DEFAULT_TIME,
    topics: [
      { topic: MONTH_TOPIC, label: 'Месяц не внесён' },
      { topic: RECURRING_TOPIC, label: 'Регулярные платежи' },
    ],
    // Повод исчез, пока звонок шёл: внесли на другом устройстве. Почему именно,
    // здесь не знают — и не утверждают.
    idle: {
      title: 'Напоминать уже не о чем',
      body: 'Повода, ради которого звонил телефон, больше нет. Сколько отложено — на «Месяце».',
      target: '/',
    },
    refresh: async () => sync?.syncNow(),
  },
)
