let counter = 0

/** A unique id. Prefixed so a project is readable when serialized. */
export function createVideoId(prefix = 'v'): string {
  counter = (counter + 1) % 0xffff
  return `${prefix}_${Date.now().toString(36)}${counter.toString(36)}${Math.random()
    .toString(36)
    .slice(2, 8)}`
}
