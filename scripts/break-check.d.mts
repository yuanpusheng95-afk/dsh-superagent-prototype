export function addedLinesFromDiff(diff: string): Map<string, Set<number>>
export function mutationCandidates(source: string, fileName: string, addedLines: Set<number>): { line: number; start: number; end: number; from: string; to: string; replacement: string }[]
