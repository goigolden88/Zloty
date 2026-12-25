import { beforeEach, describe, expect, it, vi } from 'vitest'
import { askToLeave } from '../shared/ui/leave.ts'
import { closing, FORM, holdTyped } from './typed.ts'

// Вопрос ставит ядро и проверяет его само; здесь — только кого о нём просят.
vi.mock('../shared/ui/leave.ts', () => ({ askToLeave: vi.fn(), holdUnsaved: vi.fn() }))

const asked = vi.mocked(askToLeave)

beforeEach(() => asked.mockClear())

describe('closing — закрывающая кнопка спрашивает только о своей форме (Р-97)', () => {
  it('ничего не набрано — сразу', () => {
    const go = vi.fn()
    closing([FORM.entry], go)
    expect(go).toHaveBeenCalledOnce()
    expect(asked).not.toHaveBeenCalled()
  })

  it('набрано в ней — через вопрос', () => {
    const free = holdTyped(FORM.entry)
    const go = vi.fn()
    closing([FORM.subscription, FORM.entry], go)
    expect(go).not.toHaveBeenCalled()
    expect(asked).toHaveBeenCalledWith(go)
    free()
  })

  it('набрано в чужой — без вопроса: другой чек, другое событие', () => {
    const free = [holdTyped(FORM.split('чек-1')), holdTyped(FORM.spend('корт'))]
    const go = vi.fn()
    closing([FORM.split('чек-2'), FORM.spend('баня'), FORM.entry], go)
    expect(go).toHaveBeenCalledOnce()
    expect(asked).not.toHaveBeenCalled()
    for (const each of free) each()
  })

  it('две формы с одним именем: записали одну — о второй ещё спросит', () => {
    const [first, second] = [holdTyped(FORM.event), holdTyped(FORM.event)]
    first()
    closing([FORM.event], vi.fn())
    expect(asked).toHaveBeenCalledOnce()
    second()
    const go = vi.fn()
    closing([FORM.event], go)
    expect(go).toHaveBeenCalledOnce()
  })
})
