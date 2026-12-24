export function parseReflection(text: string): {
  lessons: { title: string; text: string; evidence: string }[]
  ruleCandidates: { id: string; title: string; text: string; rationale: string; caseIds: string[] }[]
  gateCandidates?: { id: string; title: string; command: string; timeoutSeconds: number; rationale: string; caseIds: string[] }[]
  testCandidates?: { id: string; title: string; path: string; content: string; rationale: string; caseIds: string[] }[]
}
export function parseLessonLedger(markdown: string): { title: string; dates: string[]; seen: number }[]
export function buildReflectionPrompt(input: { digest: string; lessons: string; activeRules: { id: string; title: string; text: string }[]; activeGates?: { id: string; name: string; command: string }[]; priorRules?: { id: string; title: string; text: string; status: string; operatorNote?: string }[]; priorGateCandidates?: { id: string; title: string; command: string; status: string; operatorNote?: string }[]; recurringLessons?: { title: string; dates: string[]; seen: number }[]; cases: { id: string; kind: string; title: string }[] }): string
export function stageRuleCandidates(db: import('node:sqlite').DatabaseSync, reflection: ReturnType<typeof parseReflection>, options?: { now?: string }): {
  id: string; createdAt: string; updatedAt: string; title: string; rationale: string
  proposal: { kind: 'rule'; rule: { id: string; title: string; text: string; enabled: boolean } }
  caseIds: string[]; status: string; replay: { status: string; summary: string; results: unknown[] }
}[]
export function autoPromoteRuleCandidates(db: import('node:sqlite').DatabaseSync, candidates: ReturnType<typeof stageRuleCandidates>, options?: { now?: string; by?: string; note?: string }): ReturnType<typeof stageRuleCandidates>
export function mergeNightlyLessons(markdown: string, date: string, lessons: { title?: string; text?: string; evidence?: string }[]): { markdown: string; added: string[] }
