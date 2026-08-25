declare module '*.png' {
  /** Metro resolves to an asset id (number); web bundlers to a URL string. */
  const source: unknown
  export default source
}
