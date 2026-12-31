/** Normalizes Aliyun Codeup merge requests and comments into domain Triggers. */
import { createHash } from 'node:crypto'

export const SOURCE = 'codeup'
export const codeupKey = (...values) => createHash('sha256').update(JSON.stringify(values)).digest('hex').slice(0, 32)
const sameName = (left, right) => String(left ?? '').toLowerCase() === String(right ?? '').toLowerCase()
const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
export const mentions = (text, account) => !!account
  && new RegExp(`(?:^|[^a-zA-Z0-9_@])@${escapeRegExp(account)}(?![a-zA-Z0-9_-])`, 'i').test(String(text ?? ''))

const AUTOMATED_PREFIX = 'This is by an automated agent, not a human.'
const AGENT_MARKER = /<!--\s*dsh-superagent:[^>]+-->/
export const automatedBody = body => {
  const text = String(body ?? '').trim()
  return text.startsWith(AUTOMATED_PREFIX) || AGENT_MARKER.test(text)
}
export const isHumanAuthor = (author, account, body) => !author.bot && !sameName(author.id, account) && !automatedBody(body)
const repoKey = repo => `${repo.organizationId}/${repo.repositoryId}`

export const mergeRequestUrl = (mr, repo) => {
  if (mr.webUrl) return mr.webUrl
  const base = repo.webUrl?.replace(/\/+$/, '') || (repo.pathWithNamespace && repo.pathWithNamespace !== repo.repositoryId
    ? `https://codeup.aliyun.com/${repo.organizationId}/${repo.pathWithNamespace}` : '')
  return base ? `${base}/change/${mr.localId}` : ''
}
export const codeupChannel = (organizationId, repositoryId, localId, url, repository = '') => ({
  source: SOURCE, thread: `${SOURCE}:${localId}`,
  address: { organizationId, repositoryId: String(repositoryId), localId: String(localId),
    ...(repository ? { repository } : {}), ...(url ? { url } : {}) },
})
export const codeupThread = localId => `${SOURCE}:${localId}`

const commonMeta = (repo, localId) => ({ organizationId: repo.organizationId, repositoryId: String(repo.repositoryId),
  repository: repo.repository, localId, isPr: true, ...(repo.webUrl ? { webUrl: repo.webUrl } : {}) })

/** Builds the Trigger for a newly opened merge request's title and description. */
export function mergeRequestTrigger(mr, account, repo) {
  if (!mr.author || sameName(mr.author.id, account) || automatedBody(mr.description)) return undefined
  const text = [mr.title, mr.description].filter(Boolean).join('\n\n').trim()
  if (!text) return undefined
  const url = mergeRequestUrl(mr, repo)
  return {
    id: codeupKey('codeup-mr', repoKey(repo), String(mr.localId)),
    source: SOURCE, threads: [{ source: SOURCE, id: String(mr.localId) }],
    actor: { source: SOURCE, id: mr.author.id }, human: isHumanAuthor(mr.author, account, mr.description),
    ...(mentions(text, account) ? { addressed: 'mention' } : {}),
    at: mr.createdAt, text, channel: codeupChannel(repo.organizationId, repo.repositoryId, mr.localId, url, repo.repository),
    ...(url ? { url } : {}),
    meta: { ...commonMeta(repo, mr.localId), kind: 'merge_request', title: mr.title, ...(mr.author.name ? { authorName: mr.author.name } : {}) },
  }
}

/** Builds the Trigger for one merge request comment; its ID includes the edit version so a later edit is a new event. */
export function mergeRequestCommentTrigger(comment, mr, account, repo) {
  if (comment.deleted === true || !comment.author || sameName(comment.author.id, account) || automatedBody(comment.content)) return undefined
  const place = comment.path ? `${comment.path}${comment.line != null ? `:${comment.line}` : ''}` : ''
  const text = [place, comment.content].filter(Boolean).join('\n\n').trim()
  if (!text) return undefined
  const at = comment.updatedAt || comment.createdAt
  const url = comment.webUrl || mergeRequestUrl(mr, repo)
  return {
    id: codeupKey('codeup-comment', repoKey(repo), String(mr.localId), String(comment.id), comment.updatedAt || ''),
    source: SOURCE, threads: [{ source: SOURCE, id: String(mr.localId) }],
    actor: { source: SOURCE, id: comment.author.id }, human: isHumanAuthor(comment.author, account, comment.content),
    ...(mentions(comment.content, account) ? { addressed: 'mention' } : {}),
    at, text, channel: codeupChannel(repo.organizationId, repo.repositoryId, mr.localId, url, repo.repository),
    ...(url ? { url } : {}),
    meta: { ...commonMeta(repo, mr.localId), kind: 'comment', commentId: String(comment.id),
      ...(comment.parentId ? { inReplyTo: String(comment.parentId) } : {}),
      ...(comment.path ? { path: comment.path, line: comment.line ?? null } : {}) },
  }
}
