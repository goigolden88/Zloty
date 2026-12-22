import { useState } from 'react'

/**
 * «Скопировать …» — текст друзьям в буфер: итог комнаты и разделённый чек
 * (Р-71). Текст собирается по нажатию, а не при каждой перерисовке. Не дал
 * браузер буфер — сказано одной и той же фразой.
 */
export function CopyText({ label, done, text }: { label: string; done: string; text: () => string }) {
  const [note, setNote] = useState('')

  async function copy() {
    try {
      await navigator.clipboard.writeText(text())
      setNote(done)
    } catch {
      setNote('Скопировать не вышло: браузер не дал доступ к буферу обмена')
    }
  }

  return (
    <>
      <div className="row">
        <button type="button" className="btn" onClick={() => void copy()}>
          {label}
        </button>
      </div>
      {note && <p className="muted">{note}</p>}
    </>
  )
}
