import assert from 'node:assert/strict'
import { test } from 'node:test'
import { abrangeMes, compararPeriodos, formatarPeriodo, periodo } from '../src/domain/temporal.ts'

test('precisão temporal preserva os componentes conhecidos e valida o calendário civil', () => {
  for (const date of [{ ano: 1900, mes: 2, dia: 29 }, { ano: 2024, mes: 4, dia: 31 }, { ano: 2024, dia: 10 },
    { ano: 2024, mes: 0 }, { ano: 0 }, { ano: 2024, mes: 1, dia: 1, hora: 12 }]) {
    assert.throws(() => periodo({ inicio: date }), /data civil/)
  }
  for (const date of [{ ano: 2000, mes: 2, dia: 29 }, { ano: 2024, mes: 2 }, { ano: 1987 }]) {
    assert.deepEqual(periodo({ inicio: date }), { inicio: date })
  }
  assert.equal(formatarPeriodo(periodo({ inicio: { ano: 1987 } })), '1987')
  assert.equal(formatarPeriodo(periodo({ inicio: { ano: 2024, mes: 2 } })), '02/2024')
  assert.equal(periodo(null), undefined)
})

test('períodos parciais atravessam meses e anos sem presumir seus limites', () => {
  const interval = periodo({ inicio: { ano: 2024, mes: 12 }, fim: { ano: 2025, mes: 2 } })
  assert.equal(formatarPeriodo(interval), '12/2024 a 02/2025')
  assert.ok(abrangeMes(interval, 2025, 1))
  assert.ok(abrangeMes(interval, 2024, 12))
  assert.equal(abrangeMes(interval, 2025, 3), false)
  assert.throws(() => periodo({ inicio: { ano: 2025 }, fim: { ano: 2024, mes: 3 } }), /período compatível/)
  assert.deepEqual(periodo({ inicio: { ano: 2025 }, fim: { ano: 2025, mes: 3 } })?.inicio, { ano: 2025 })
  assert.ok(compararPeriodos(interval, periodo({ inicio: { ano: 2025 } })) < 0)
  assert.equal(compararPeriodos(undefined, undefined), 0)
})

test('previsão só acompanha uma data a definir na Agenda e nunca representa data confirmada', () => {
  assert.deepEqual(periodo({ indefinido: true }, true), { indefinido: true })
  const forecast = periodo({ indefinido: true, previsao: { ano: 2027, mes: 3 } }, true)
  assert.equal(formatarPeriodo(forecast), 'A definir (previsão: 03/2027)')
  assert.ok(abrangeMes(forecast, 2027, 3))
  assert.throws(() => periodo({ indefinido: true }), /data civil/)
  assert.throws(() => periodo({ indefinido: true, previsao: { ano: 2027, mes: 3, dia: 10 } }, true), /data civil/)
})
