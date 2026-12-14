let overrides: ReadonlyMap<string, string> | undefined

export function setGenuiMediaOverrides(next: ReadonlyMap<string, string> | undefined): void {
  overrides = next
}

export function genuiMediaSrc(src: string): string {
  return overrides?.get(src) ?? src
}
