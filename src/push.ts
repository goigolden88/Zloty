/**
 * Клиент «Звонка» — сервера-будильника семьи (Р-77; Я-51 «FamilyCore»).
 *
 * Сервер знает адрес доставки уведомлений, часовой пояс, время и условное имя
 * темы — ни записей, ни текстов. Код клиента — подмодуль `zvonok/`, отсюда не
 * правится; ядро получает его готовым объектом в `notify.ts`.
 */

import { createZvonok } from '../zvonok/client/index.ts'

export const zvonok = createZvonok({
  server: 'https://zvonok.goigolden88.workers.dev',
  // По этому имени сервер помнит телефон: после выпуска не меняется.
  app: 'zloty',
})
