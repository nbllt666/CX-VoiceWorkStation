export const PAGES = [
  'compose',
  'cover',
  'duet',
  'voices',
  'library',
  'models',
  'protocol',
  'settings',
] as const

export type PageId = (typeof PAGES)[number]

export const DEFAULT_PAGE: PageId = 'compose'

export function isPageId(value: string | null | undefined): value is PageId {
  return Boolean(value && (PAGES as readonly string[]).includes(value))
}

export function readPageFromLocation(): PageId {
  if (typeof window === 'undefined') return DEFAULT_PAGE
  const hash = window.location.hash.replace(/^#\/?/, '')
  return isPageId(hash) ? hash : DEFAULT_PAGE
}

export function pageHash(page: PageId): string {
  return `#/${page}`
}

export function navigateToPage(page: PageId): void {
  if (typeof window === 'undefined') return
  const target = pageHash(page)
  if (window.location.hash === target) return
  window.location.hash = target
}
