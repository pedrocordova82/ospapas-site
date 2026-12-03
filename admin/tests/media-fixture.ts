import type { DatabaseClient } from '../src/security/database.ts'
import { mediaIdentity } from '../src/media/objects.ts'
import { fetchObject } from '../src/media/storage.ts'

export async function fixtureMediaFile(client: DatabaseClient, logical: string) {
  const identity = await mediaIdentity(client, logical)
  return fetchObject(identity?.chave ?? logical, undefined, identity?.versao_fisica)
}
