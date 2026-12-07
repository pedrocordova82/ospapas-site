import { createHmac } from 'node:crypto'

type Proof =
  | ['init', string]
  | ['register', string, string, string, string, number]
  | ['observe', string, string, number, string | null]
  | ['witness', string, string]
  | ['arm', string, string, string, number, string]
  | ['finish', string, 'concluida' | 'abortada']
  | ['diario_midia' | 'backup_midia', string]
  | ['cota_politica' | 'cota_envio', string, number, ...unknown[]]
  | ['autorizar_midia' | 'revogar_midia' | 'retomar_midia' | 'objeto_midia' | 'arquivo_midia' | 'reaproveitar_midia' | 'incidente_midia' | 'confirmar_objetos_midia', string, number, ...unknown[]]

export function coordinationKey() {
  const value = process.env.DB_COORDINATION_KEY
  if (!value || !/^[a-f0-9]{64}$/i.test(value)) {
    throw new Error('Configure DB_COORDINATION_KEY com 32 bytes codificados em hexadecimal.')
  }
  return Buffer.from(value, 'hex')
}

export function securityProof(value: Proof) {
  const message = JSON.stringify(value)
  const signature = createHmac('sha256', coordinationKey()).update(message).digest('hex')
  return [message, signature]
}
