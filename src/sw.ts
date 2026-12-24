/**
 * Service worker «Злотых» — точка входа `injectManifest`. Кеш, работа без
 * сети, автообновление и тап по уведомлению — ядра (`shared/sw.ts`); звонок
 * сервера-будильника принимает клиент «Звонка» (Р-77); своё — о чём
 * напоминать (`notify.ts`).
 */

import { listen } from '../zvonok/client/worker.ts'
import { startWorker } from './shared/sw.ts'
import { reminders } from './notify.ts'
import { zvonok } from './push.ts'

startWorker({ remind: (registration) => reminders.remind(registration) })
listen(zvonok, reminders.ring)
