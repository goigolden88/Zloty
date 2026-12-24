import { db } from '../app/core.ts'
import { AskAi } from '../shared/screens/AskAi.tsx'
import { today, type Period } from '../shared/core/dates.ts'
import { ASK_QUESTIONS, ASK_UNKNOWN, askMarkdown } from './ask.ts'

/**
 * «Спросить ИИ» `#/ai` — общий экран ядра (Я-50 «FamilyCore»): вопрос
 * и операции за период одним текстом, за ними — динамика по месяцам
 * и капитал (Р-80). Вход — значок в шапке «Месяца».
 *
 * Вид записи один («Учёт») — разделов на выбор нет, чипов разделов тоже.
 */
export function Ask() {
  async function markdown(period: Period): Promise<string> {
    const data = (await db.exportAll()).data
    return askMarkdown(data, today(), period)
  }

  return <AskAi questions={ASK_QUESTIONS} markdown={markdown} unknown={ASK_UNKNOWN} />
}
