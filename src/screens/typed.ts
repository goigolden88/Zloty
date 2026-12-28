import { useEffect } from 'react'
import { askToLeave } from '../shared/ui/leave.ts'
import { useUnsaved } from '../shared/ui/useUnsaved.ts'

/**
 * Форма говорит о несохранённом сама, и под своим именем (Р-97).
 *
 * Уход с экрана сторожит ядро: `askToLeave` смотрит на все формы разом. Но
 * «Изменить» у соседней строки закрывает одну, а на экранах «Злотых» открыто
 * по две-три: вопрос из-за чужой, которая никуда не денется, приучил бы жать
 * «Уйти» не глядя. Поэтому кнопка, закрывающая форму, называет её — `closing`.
 */
export const FORM = {
  entry: 'entry',
  special: 'special',
  /** «Не учитывать месяц»: форма одного месяца, стрелки её закрывают. */
  monthOff: 'monthOff',
  subscription: 'subscription',
  event: 'event',
  transfer: 'transfer',
  /** Трата: у каждого события форма своя. */
  spend: (eventId: string) => `spend:${eventId}`,
  /** Деление чека: у каждого чека форма своя. */
  split: (receiptId: string) => `split:${receiptId}`,
  /** Ответ ИИ, вставленный на экране «Чек». */
  receipt: 'receipt',
  // «Долги».
  repayment: 'repayment',
  loan: 'loan',
  room: 'room',
  person: 'person',
  // «Капитал».
  note: 'note',
  noteEdit: 'noteEdit',
  /** Курс на дату экрана — и новый, и правка: другой снимок закрывает оба. */
  rate: 'rate',
  snapshot: 'snapshot',
  // «Счета и категории».
  account: 'account',
  category: 'category',
  /** Имя категории: в «Расходах», «Доходах» и товарных поле своё. */
  rename: (place: string) => `rename:${place}`,
  recurring: 'recurring',
  currency: 'currency',
  currencyEdit: 'currencyEdit',
  profile: 'profile',
}

/** Сколько форм с этим именем сейчас набрано: «Изменить событие» бывает открыто у двух. */
const typed = new Map<string, number>()

/** Форма набрана; вернёт — «больше нет». В компоненте — `useTyped`. */
export function holdTyped(form: string): () => void {
  typed.set(form, (typed.get(form) ?? 0) + 1)
  return () => {
    const left = (typed.get(form) ?? 0) - 1
    if (left > 0) typed.set(form, left)
    else typed.delete(form)
  }
}

/** Одна строка в форме: `useTyped(FORM.entry, differs(записанное, набранное))`. */
export function useTyped(form: string, dirty: boolean): void {
  useUnsaved(dirty)
  useEffect(() => (dirty ? holdTyped(form) : undefined), [form, dirty])
}

/** Сделать `go`, который закроет эти формы: набрано хоть в одной — сначала спросить. */
export function closing(forms: readonly string[], go: () => void): void {
  if (forms.some((form) => typed.has(form))) askToLeave(go)
  else go()
}
