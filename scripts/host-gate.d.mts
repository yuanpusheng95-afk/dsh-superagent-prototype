export const defaultStateDb: () => string
export function hostAcceptanceVerdict(records: unknown[], activeGates: { id: string; command: string }[], prNumber: number, head: string, revision?: number): { verified: boolean; reason?: string; acceptanceId?: string; ticketId?: string }
export function checkHostAcceptance(input: { prNumber: number; head: string; dbPath?: string }): { verified: boolean; reason?: string; acceptanceId?: string; ticketId?: string; revision?: number }
