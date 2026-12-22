export interface CopySpec {
  file: string
  from: string
  to: string
  scope: string
}
export function parseCopyIssue(body: unknown): CopySpec | undefined
export function applyCopyChange(text: string, spec: CopySpec | undefined): string | undefined
export function verifyCopyChange(baseText: string, headText: string, spec: CopySpec | undefined): boolean
