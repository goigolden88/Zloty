import type { DateQuestion } from './odd-date.ts'

/**
 * Вопрос о необычной дате (Р-99) — внутри формы, на месте её кнопок: вписанное
 * никуда не девается, и о несохранённом (Р-97) форма говорит как прежде.
 */
export function OddDate({
  question,
  busy,
  onFix,
  onWrite,
}: {
  question: DateQuestion
  busy: boolean
  onFix: () => void
  onWrite: () => void
}) {
  return (
    <div className="note" role="alert">
      <p>{question.text}</p>
      <div className="row row--wrap">
        <button type="button" className="btn btn--primary" onClick={onFix}>
          Исправить дату
        </button>
        {question.writable && (
          <button type="button" className="btn" disabled={busy} onClick={onWrite}>
            Записать всё равно
          </button>
        )}
      </div>
    </div>
  )
}
