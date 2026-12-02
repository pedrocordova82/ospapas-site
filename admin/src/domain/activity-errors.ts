const privateQuery = /\b(?:filantropia(?:_galeria|_tipos_acao)?|confirmacao_evidencia|divulgacao_evidencia)\b/i

export function privateActivityError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  if ('query' in error && typeof error.query === 'string' && privateQuery.test(error.query)) return true
  if ('table' in error && typeof error.table === 'string' && privateQuery.test(error.table)) return true
  return 'cause' in error && error.cause !== error && privateActivityError(error.cause)
}
