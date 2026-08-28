import { deserialize, serialize } from './serialize'
import { type EditorDocument, type Migration } from './types'

/**
 * Drafts: serialization to consumer-provided storage — the library never
 * touches disk itself. Any storage (AsyncStorage, MMKV, a server) plugs in
 * through these two callbacks.
 */
export interface DraftStorage {
  save(key: string, json: string): void | Promise<void>
  load(key: string): string | null | Promise<string | null>
  remove?(key: string): void | Promise<void>
  list?(): string[] | Promise<string[]>
}

/** Saves, loads and lists documents in progress. */
export interface DraftStore {
  save(key: string, doc: EditorDocument): Promise<void>
  load(key: string): Promise<EditorDocument | null>
  remove(key: string): Promise<void>
  list(): Promise<string[]>
}

/**
 * A draft store over any key-value storage the host provides.
 *
 * Core ships no storage of its own — that would mean a native dependency — so
 * the host supplies AsyncStorage, MMKV or whatever it already uses.
 */
export function createDraftStore(
  storage: DraftStorage,
  /** Migrations to run on load — pass registry.migrations for plugin layers. */
  migrations: Migration[] = [],
): DraftStore {
  return {
    async save(key, doc) {
      await storage.save(key, serialize(doc))
    },
    async load(key) {
      const json = await storage.load(key)
      if (json == null) return null
      return deserialize(json, migrations)
    },
    async remove(key) {
      await storage.remove?.(key)
    },
    async list() {
      return (await storage.list?.()) ?? []
    },
  }
}
