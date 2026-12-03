import { APIError, type CollectionBeforeChangeHook, type PayloadRequest } from 'payload'
import { mediaUseIssue } from '../media/uses.ts'
import { validAlt } from '../media/approval.ts'

export const unitTypes = [
  { label: 'Sede Nacional', value: 'sede' },
  { label: 'Regional', value: 'regional' },
  { label: 'Subsede', value: 'subsede' },
  { label: 'Subsede Representativa', value: 'subsede_representativa' },
]

function invalid(message: string): never {
  throw new APIError(message, 400)
}

export function whatsappNumber(value: unknown) {
  if (typeof value !== 'string' || !/^\+?[0-9() -]+$/.test(value.trim())) return
  const digits = value.replace(/\D/g, '')
  return /^[1-9][0-9]{6,14}$/.test(digits) ? digits : undefined
}

export function whatsappLink(value: unknown) {
  const number = whatsappNumber(value)
  return number ? `https://wa.me/${number}` : undefined
}

function httpURL(value: string) {
  try {
    const url = new URL(value)
    if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) return url
  } catch {
    return undefined
  }
}

export const validateUnit: CollectionBeforeChangeHook = ({ data, originalDoc, operation }) => {
  if (operation === 'create' && data.paginaPropria == null) {
    data.paginaPropria = data.tipo !== 'subsede_representativa'
  }
  if (typeof data.paginaPropria !== 'boolean' && Object.hasOwn(data, 'paginaPropria')) {
    invalid('Informe se a unidade possui página própria.')
  }
  if (Object.hasOwn(data, 'slug') &&
      (typeof data.slug !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(data.slug) ||
      (operation === 'update' && data.slug !== originalDoc?.slug))) invalid('Preserve o slug existente ou informe um slug válido.')
  if (Object.hasOwn(data, 'ordem') && (!Number.isSafeInteger(data.ordem) ||
      data.ordem < -2147483648 || data.ordem > 2147483647)) invalid('Informe uma ordem inteira válida.')

  if (Object.hasOwn(data, 'latitude') || Object.hasOwn(data, 'longitude')) {
    const latitude = Object.hasOwn(data, 'latitude') ? data.latitude : originalDoc?.latitude
    const longitude = Object.hasOwn(data, 'longitude') ? data.longitude : originalDoc?.longitude
    if (!(latitude == null && longitude == null) &&
        !(Number.isFinite(latitude) && Math.abs(latitude) <= 90 &&
          Number.isFinite(longitude) && Math.abs(longitude) <= 180)) invalid('Informe coordenadas válidas em par.')
  }
  if (typeof data.whatsapp === 'string' && data.whatsapp.trim()) {
    const number = whatsappNumber(data.whatsapp)
    if (!number) invalid('Informe um número de WhatsApp válido, com o código do país.')
  }
  if (typeof data.localizacao === 'string' && data.localizacao.trim() && !httpURL(data.localizacao.trim())) {
    invalid('Informe um link de localização HTTP ou HTTPS válido.')
  }
  if (typeof data.instagram === 'string' && data.instagram.trim()) {
    const value = data.instagram.trim()
    const url = httpURL(value)
    const account = url && ['instagram.com', 'www.instagram.com'].includes(url.hostname) &&
      !url.port && !url.search && !url.hash && /^\/[^/]+\/?$/.test(url.pathname)
      ? url.pathname.split('/')[1] : value.replace(/^@/, '')
    if (!/^[a-zA-Z0-9_](?:[a-zA-Z0-9_.]{0,28}[a-zA-Z0-9_])?$/.test(account) || account.includes('..')) {
      invalid('Informe um usuário ou link de perfil válido do Instagram.')
    }
  }
  return data
}

export function unitMediaIssue(req: PayloadRequest, unit: number, image: number) {
  return mediaUseIssue(req, { entidade: 'regionais', registro: unit, contexto: 'capa', midia: image })
}

export function unitPublicationIssue(doc: Record<string, unknown>, cover: number | undefined) {
  if (doc.paginaPropria === true) {
    if (typeof doc.sobre !== 'string' || !doc.sobre.trim() || !cover) return 'A página própria exige descrição e capa.'
    if (doc.altNoUso != null && doc.altNoUso !== '' && !validAlt(doc.altNoUso)) return 'Informe um texto alternativo descritivo.'
    return
  }
  if (doc.tipo === 'subsede_representativa' &&
      (![doc.cidade, doc.estado].every(v => typeof v === 'string' && v.trim()) ||
       !Array.isArray(doc.representantes) || !doc.representantes.length)) {
    return 'A representação exige cidade, estado e representantes.'
  }
  return 'A publicação de unidades sem página própria exige evolução coordenada do contrato público.'
}

export function organizationConflict(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return
  if ('constraint' in error) {
    if (error.constraint === 'regionais_sede_nacional') return 'Já existe uma Sede Nacional.'
    if (error.constraint === 'users_unidade_elegivel') return 'Revise as atribuições a uma unidade elegível.'
    if (error.constraint === 'representantes_mesma_unidade') return 'Resolva os vínculos de representação antes de transferir o membro.'
    if (error.constraint === 'patente_ativa') return 'Informe uma patente ativa.'
    if (error.constraint === 'users_escopo') return 'A unidade atribuída é incompatível com o perfil.'
    if (error.constraint === 'eventos_compromisso_unico') return 'Este compromisso já está vinculado a um evento.'
    if (error.constraint === 'categoria_aplicavel') return 'Categoria inativa ou incompatível com o módulo.'
    if (error.constraint === 'atividade_escopo') return 'O vínculo e a titularidade devem preservar o âmbito da atividade.'
  }
  if ('cause' in error) return organizationConflict(error.cause)
}
