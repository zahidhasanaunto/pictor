import { SCHEMA_VERSION } from './document'
import { type EditorDocument, type Migration } from './types'

/**
 * Serialization is plain JSON of the document — selection, active tool and
 * any other ephemeral UI state live outside the document and can never leak
 * in here. Unknown layer types round-trip untouched.
 */
export function serialize(doc: EditorDocument): string {
  return JSON.stringify(doc)
}

/** The stored document was not a document, or could not be migrated. */
export class DeserializeError extends Error {}

function assertShape(doc: any): asserts doc is EditorDocument {
  if (typeof doc !== 'object' || doc === null) throw new DeserializeError('not an object')
  if (typeof doc.id !== 'string') throw new DeserializeError('missing document id')
  if (
    typeof doc.size !== 'object' ||
    typeof doc.size?.width !== 'number' ||
    typeof doc.size?.height !== 'number'
  )
    throw new DeserializeError('missing document size')
  if (!Array.isArray(doc.layers)) throw new DeserializeError('layers must be an array')
  if (typeof doc.schemaVersion !== 'number') throw new DeserializeError('missing schemaVersion')
}

/** Run `doc` through the migration chain until it reaches `target`. */
export function runMigrations(doc: any, migrations: Migration[], target = SCHEMA_VERSION): any {
  let current = doc
  while (current.schemaVersion < target) {
    const step = migrations.find((m) => m.from === current.schemaVersion)
    if (!step) {
      throw new DeserializeError(
        `no migration from schemaVersion ${current.schemaVersion} to ${target}`,
      )
    }
    current = { ...step.up(current), schemaVersion: step.to }
  }
  return current
}

/**
 * Parse a serialized document, running migrations to bring it up to date.
 *
 * Pass `registry.migrations` so plugin layer data is migrated too; without
 * them an older plugin layer survives untouched rather than being upgraded.
 */
export function deserialize(json: string, migrations: Migration[] = []): EditorDocument {
  let parsed: any
  try {
    parsed = JSON.parse(json)
  } catch (e) {
    throw new DeserializeError(`invalid JSON: ${(e as Error).message}`)
  }
  if (typeof parsed?.schemaVersion === 'number' && parsed.schemaVersion > SCHEMA_VERSION) {
    throw new DeserializeError(
      `document schemaVersion ${parsed.schemaVersion} is newer than supported ${SCHEMA_VERSION}`,
    )
  }
  const migrated =
    typeof parsed?.schemaVersion === 'number' ? runMigrations(parsed, migrations) : parsed
  assertShape(migrated)
  return migrated
}
