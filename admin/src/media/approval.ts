import { relationID } from '../access/policies.ts'

export function validAlt(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 250 && /[\p{L}\p{N}]/u.test(value)
}

export function eligiblePoster(
  image: Record<string, unknown> | null | undefined,
  regional: number | undefined,
  forPublication: boolean,
): image is Record<string, unknown> & { otimizado: string } {
  return image?.tipo === 'imagem' && image.fase === 'pronta' &&
    relationID(image.regional) === regional &&
    typeof image.digest === 'string' && /^[0-9a-f]{64}$/.test(image.digest) &&
    typeof image.otimizado === 'string' && image.otimizado.trim().length > 0 &&
    (!forPublication || (image.publicado === true && validAlt(image.alt)))
}

export function approvedPhoto(
  image: Record<string, unknown> | null | undefined,
  regional: number | undefined,
  contextualAlt?: unknown,
) {
  if (!eligiblePoster(image, regional, true) || !validAlt(image.alt)) return
  const alt = contextualAlt == null || contextualAlt === '' ? image.alt : contextualAlt
  if (!validAlt(alt)) return
  return { source: image.otimizado, alt: alt.trim() }
}

export function isApprovedVideo(doc: Record<string, unknown> | null | undefined, regional: number | undefined) {
  return doc?.tipo === 'video' && doc.fase === 'pronta' && doc.publicado === true &&
    relationID(doc.regional) === regional && typeof doc.digest === 'string' && /^[0-9a-f]{64}$/.test(doc.digest) &&
    typeof doc.otimizado === 'string' && Boolean(doc.otimizado.trim()) &&
    (doc.posterior != null || (typeof doc.poster === 'string' && Boolean(doc.poster.trim())))
}
