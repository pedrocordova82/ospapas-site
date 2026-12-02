import { APIError, type Field } from 'payload'

type Point = { ano: number; mes?: number; dia?: number }
export type Periodo = { inicio?: Point; fim?: Point; previsao?: Omit<Point, 'dia'>; indefinido?: true }

function point(value: unknown, forecast = false): Point | undefined {
  if (value == null) return
  if (typeof value !== 'object' || Array.isArray(value)) invalid()
  const { ano, mes, dia, ...rest } = value as Point
  if (Object.keys(rest).length || !Number.isInteger(ano) || ano < 1 || ano > 9999) invalid()
  if (mes === undefined && dia === undefined) return { ano }
  if (mes === undefined || !Number.isInteger(mes) || mes < 1 || mes > 12) invalid()
  if (dia === undefined) return { ano, mes }
  const leap = ano % 4 === 0 && (ano % 100 !== 0 || ano % 400 === 0)
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
  if (forecast || !Number.isInteger(dia) || dia < 1 || dia > days[mes - 1]) invalid()
  return { ano, mes, dia }
}

function invalid(): never {
  throw new APIError('Informe uma data civil válida e um período compatível com a precisão conhecida.', 400)
}

function compare(a: Point, b: Point) {
  return a.ano - b.ano ||
    (a.mes !== undefined && b.mes !== undefined ? a.mes - b.mes : 0) ||
    (a.mes !== undefined && a.mes === b.mes && a.dia !== undefined && b.dia !== undefined ? a.dia - b.dia : 0)
}

export function periodo(value: unknown, allowUndefined = false): Periodo | undefined {
  if (value == null) return
  if (typeof value !== 'object' || Array.isArray(value)) invalid()
  const { inicio, fim, previsao, indefinido, ...rest } = value as Periodo
  if (Object.keys(rest).length) invalid()
  if (indefinido === true && allowUndefined && inicio == null && fim == null) {
    const expected = point(previsao, true)
    return expected ? { indefinido: true, previsao: expected } : { indefinido: true }
  }
  if (indefinido != null || previsao != null) invalid()
  const start = point(inicio)
  const end = point(fim)
  if (!start || (end && compare(start, end) > 0)) invalid()
  return end ? { inicio: start, fim: end } : { inicio: start }
}

export function formatarPeriodo(value: Periodo | undefined) {
  const format = ({ ano, mes, dia }: Point) =>
    [dia, mes, ano].filter(n => n != null).map((n, i, all) => String(n).padStart(i === all.length - 1 ? 4 : 2, '0')).join('/')
  if (value?.indefinido) return value.previsao ? `A definir (previsão: ${format(value.previsao)})` : 'A definir'
  if (!value?.inicio) return ''
  return [value.inicio, value.fim].filter(p => p !== undefined).map(format).join(' a ')
}

export function compararPeriodos(a: Periodo | undefined, b: Periodo | undefined) {
  const key = (p?: Point) => p ? p.ano * 10000 + (p.mes ?? 0) * 100 + (p.dia ?? 0) : Infinity
  const first = key(a?.inicio ?? a?.previsao)
  const second = key(b?.inicio ?? b?.previsao)
  if (first !== second) return first - second
  if (Boolean(a?.indefinido) !== Boolean(b?.indefinido)) return Number(Boolean(a?.indefinido)) - Number(Boolean(b?.indefinido))
  const endA = key(a?.fim), endB = key(b?.fim)
  return endA === endB ? 0 : endA - endB
}

export function abrangeMes(value: Periodo | undefined, ano: number, mes: number) {
  const start = value?.inicio ?? value?.previsao
  return Boolean(start && compare(start, { ano, mes }) <= 0 && compare(value?.fim ?? start, { ano, mes }) >= 0)
}

export const temporalField: Field = { name: 'periodo', type: 'json' }
