import { hash, hashPattern, idPattern, jsonBytes, mediaPattern, plain, type Pointer } from './contract.ts'
import { RecoveryStorage } from '../security/recovery-storage.ts'
import { verifyEvidence } from './evidence.ts'
import type { RevocationEffects } from './media-revocation.ts'
import { mediaRevocation, type MediaRevocation } from '../media/uses.ts'

type DomainEvent = { alvos: string[]; escopo: MediaRevocation }
export type Resumption = { responsavel: number; correlacao: string }
type DomainEffects = DomainEvent & { dominio: string; efeitos: RevocationEffects; retomada?: Resumption }
type Event = {
  ambiente: Pointer['ambiente']; linhagem: string; operacao: string
  sequencia: number; anterior: string | null
} & ({ versao: 1; alvo: string } | ({ versao: 2 } & DomainEvent) | ({ versao: 3 } & DomainEffects))

const key = (digest: string) => `diario/revogacoes/${digest}`

function parseEvent(bytes: Buffer, digest: string, pointer: Pointer): Event {
  const value: unknown = JSON.parse(bytes.toString())
  if (hash(bytes) !== digest || !plain(value) || ![1, 2, 3].includes(Number(value.versao)) ||
      value.ambiente !== pointer.ambiente || value.linhagem !== pointer.linhagem ||
      typeof value.operacao !== 'string' || !idPattern.test(value.operacao) ||
      !Number.isSafeInteger(value.sequencia) || Number(value.sequencia) <= 0 ||
      (value.anterior !== null && (typeof value.anterior !== 'string' || !hashPattern.test(value.anterior)))) {
    throw new Error('Evento do diário inválido.')
  }
  if (value.versao === 1) {
    if (Object.keys(value).length !== 7 || typeof value.alvo !== 'string' ||
        (!hashPattern.test(value.alvo) && !mediaPattern.test(value.alvo))) throw new Error('Alvo do diário inválido.')
  } else {
    const scope = mediaRevocation(value.escopo)
    if (!Array.isArray(value.alvos) ||
        new Set(value.alvos).size !== value.alvos.length ||
        value.alvos.some(key => typeof key !== 'string' || !scope.chaves.includes(key)) ||
        (scope.alcance === 'utilizacao' && value.alvos.length)) throw new Error('Alvos do diário incompatíveis.')
    if (value.versao === 2 && Object.keys(value).length !== 8) throw new Error('Evento do diário incompatível.')
    if (value.versao === 3) {
      const effects = value.efeitos
      const resume = value.retomada
      if (Object.keys(value).length !== (resume === undefined ? 10 : 11) ||
          (resume !== undefined && (!plain(resume) || Object.keys(resume).length !== 2 ||
            !Number.isSafeInteger(resume.responsavel) || Number(resume.responsavel) < 1 ||
            typeof resume.correlacao !== 'string' || !idPattern.test(resume.correlacao))) || typeof value.dominio !== 'string' || !idPattern.test(value.dominio) ||
          !plain(effects) || Object.keys(effects).length !== 4 || !Number.isSafeInteger(effects.referencias) ||
          Number(effects.referencias) < 0 || !Number.isSafeInteger(effects.retidas) || Number(effects.retidas) < 0 ||
          typeof effects.inconclusiva !== 'boolean' || !Array.isArray(effects.pendentes) ||
          effects.pendentes.some(key => typeof key !== 'string' || !scope.chaves.includes(key))) {
        throw new Error('Efeitos da revogação incompatíveis.')
      }
    } else if (value.versao !== 2) {
      throw new Error('Versão do diário incompatível.')
    }
  }
  return value as unknown as Event
}

const publicTargets = (event: Event) => event.versao === 1 ? [event.alvo] : event.alvos

export async function readRevocations(vault: RecoveryStorage, pointer: Pointer) {
  if (vault.environment !== pointer.ambiente) throw new Error('Ambiente do diário divergente.')
  const events = new Map<string, Event>()
  const targets = new Set<string>()
  const operations = new Set<string>()
  const domainOperations = new Set<string>()
  let digest = pointer.diario ?? null
  let ceiling = pointer.ativa.sequencia + 1
  while (digest) {
    if (events.size >= 10_000 || events.has(digest)) throw new Error('Cadeia do diário inválida.')
    const event = parseEvent(await vault.get(key(digest)), digest, pointer)
    if (event.sequencia >= ceiling || operations.has(event.operacao)) throw new Error('Ordem do diário inválida.')
    events.set(digest, event)
    operations.add(event.operacao)
    if (event.versao !== 1) {
      const domain = event.versao === 3 ? event.dominio : event.operacao
      if (domainOperations.has(domain)) throw new Error('Revogação duplicada no diário.')
      domainOperations.add(domain)
    }
    for (const target of publicTargets(event)) targets.add(target)
    ceiling = event.sequencia
    digest = event.anterior
  }
  if (targets.size !== pointer.revogados.length || pointer.revogados.some(target => !targets.has(target))) {
    throw new Error('Histórico de revogação incompleto.')
  }
  return events
}

export async function recordRevocation(
  pointer: Pointer, previous: Pointer | undefined,
  target: string | DomainEffects,
) {
  if (!pointer.linhagem) throw new Error('A revogação exige uma linhagem inicializada.')
  const vault = new RecoveryStorage(pointer.ambiente)
  try {
    if (previous) {
      const committed = await readRevocations(vault, previous)
      if (previous.diario) await verifyEvidence(vault, previous, committed)
    }
    const event: Event = {
      ...(typeof target === 'string' ? { versao: 1, alvo: target } as const : { versao: 3, ...target } as const),
      ambiente: pointer.ambiente, linhagem: pointer.linhagem,
      operacao: pointer.ativa.id, sequencia: pointer.ativa.sequencia,
      anterior: previous?.diario ?? null,
    }
    const bytes = jsonBytes(event)
    const digest = hash(bytes)
    parseEvent(bytes, digest, pointer)
    await vault.put(key(digest), bytes, true)
    return { digest, operations: vault.operations, bytes: bytes.length }
  } finally {
    vault.close()
  }
}

export async function recoveryRevocations(
  vault: RecoveryStorage, archived: Pointer | undefined, current: Pointer,
) {
  if (!current.linhagem || (archived && (archived.ambiente !== current.ambiente ||
      archived.linhagem !== current.linhagem || current.ativa.sequencia < archived.ativa.sequencia ||
      (current.revisao ?? 0) < (archived.revisao ?? 0) ||
      (current.ativa.sequencia === archived.ativa.sequencia && current.ativa.id !== archived.ativa.id)))) {
    throw new Error('Origem divergente do manifesto arquivado.')
  }
  const events = await readRevocations(vault, current)
  await verifyEvidence(vault, current, events)
  const later: Event[] = []
  for (const [digest, event] of events) {
    if (digest === archived?.diario) break
    later.push(event)
  }
  if (archived?.diario && (!events.has(archived.diario) ||
      events.get(archived.diario)!.sequencia > archived.ativa.sequencia)) {
    throw new Error('Âncora de revogação arquivada ausente.')
  }
  if (archived) {
    const prior = new Set([...events.values()].filter(event => event.sequencia <= archived.ativa.sequencia).flatMap(publicTargets))
    if (prior.size !== archived.revogados.length || archived.revogados.some(target => !prior.has(target)) ||
        later.some(event => event.sequencia <= archived.ativa.sequencia)) {
      throw new Error('Histórico arquivado divergente.')
    }
  }
  const media = [...events.values()].flatMap(event =>
    event.versao === 1 ? [] : [{ id: event.versao === 3 ? event.dominio : event.operacao, escopo: event.escopo }])
  const resumptions = [...events.values()].flatMap(event => event.versao === 3 && event.retomada
    ? [{ ...event.retomada, operacao: event.dominio }] : [])
  return { targets: current.revogados, later: later.length, media, resumptions }
}
