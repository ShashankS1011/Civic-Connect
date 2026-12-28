const TRENDING_STATUSES = new Set(['Pending', 'In Progress', 'Reopened'])

const DEFAULT_GRAVITY = 1.5
const DEFAULT_OFFSET_HOURS = 2

function getTimestampMs(createdAt) {
  try {
    if (typeof createdAt?.toMillis === 'function') {
      const value = createdAt.toMillis()
      return Number.isFinite(value) ? value : NaN
    }

    if (typeof createdAt?.toDate === 'function') {
      const value = createdAt.toDate()?.getTime()
      return Number.isFinite(value) ? value : NaN
    }

    if (createdAt instanceof Date) return createdAt.getTime()

    if (typeof createdAt === 'number') {
      if (!Number.isFinite(createdAt)) return NaN
      return createdAt < 1e11 ? createdAt * 1000 : createdAt
    }

    if (typeof createdAt === 'string') {
      return new Date(createdAt).getTime()
    }

    if (typeof createdAt?.seconds === 'number') {
      if (!Number.isFinite(createdAt.seconds)) return NaN
      const nanoseconds = Number.isFinite(createdAt.nanoseconds)
        ? createdAt.nanoseconds / 1e6
        : 0
      return createdAt.seconds * 1000 + nanoseconds
    }
  } catch {
    return NaN
  }

  return NaN
}

function getUpvoteCount(issue) {
  if (!issue || typeof issue !== 'object') return 0

  if (
    typeof issue.upvotesCount === 'number' &&
    Number.isFinite(issue.upvotesCount)
  ) {
    return Math.max(0, issue.upvotesCount)
  }

  if (Array.isArray(issue.upvotedBy)) return issue.upvotedBy.length

  return 0
}

function normalizeOptions(options) {
  const source =
    options && typeof options === 'object' && !Array.isArray(options)
      ? options
      : {}

  const gravity =
    Number.isFinite(source.gravity) && source.gravity >= 0
      ? source.gravity
      : DEFAULT_GRAVITY
  const offsetHours =
    Number.isFinite(source.offsetHours) && source.offsetHours > 0
      ? source.offsetHours
      : DEFAULT_OFFSET_HOURS
  const priorityWeights =
    source.priorityWeights &&
    typeof source.priorityWeights === 'object' &&
    !Array.isArray(source.priorityWeights)
      ? source.priorityWeights
      : {}

  return { gravity, offsetHours, priorityWeights }
}

function getPriorityWeight(issue, priorityWeights) {
  if (typeof issue.priority !== 'string') return 1

  const priority = issue.priority.trim()
  if (!priority) return 1

  const candidates = [
    priority,
    priority.toLowerCase(),
    priority.charAt(0).toUpperCase() + priority.slice(1).toLowerCase(),
  ]

  for (const key of candidates) {
    if (Object.prototype.hasOwnProperty.call(priorityWeights, key)) {
      const weight = priorityWeights[key]
      return Number.isFinite(weight) && weight >= 0 ? weight : 1
    }
  }

  return 1
}

function normalizeNow(now) {
  if (Number.isFinite(now)) return now
  const parsed = getTimestampMs(now)
  return Number.isFinite(parsed) ? parsed : Date.now()
}

export function getTrendingScore(issue, now = Date.now(), options) {
  if (!issue || typeof issue !== 'object') return 0

  const createdAtMs = getTimestampMs(issue.createdAt)
  if (!Number.isFinite(createdAtMs)) return 0

  const { gravity, offsetHours, priorityWeights } = normalizeOptions(options)
  const ageInHours = Math.max(0, (normalizeNow(now) - createdAtMs) / 3600000)
  const score =
    (getUpvoteCount(issue) * getPriorityWeight(issue, priorityWeights)) /
    (ageInHours + offsetHours) ** gravity

  return Number.isFinite(score) ? score : 0
}

function compareTrendingIssues(a, b, now, options) {
  const scoreDifference =
    getTrendingScore(b, now, options) - getTrendingScore(a, now, options)
  if (scoreDifference !== 0) return scoreDifference

  const aTimestamp = getTimestampMs(a.createdAt)
  const bTimestamp = getTimestampMs(b.createdAt)
  const aTime = Number.isFinite(aTimestamp) ? aTimestamp : -Infinity
  const bTime = Number.isFinite(bTimestamp) ? bTimestamp : -Infinity

  if (aTime !== bTime) return aTime < bTime ? 1 : -1

  const upvoteDifference = getUpvoteCount(b) - getUpvoteCount(a)
  if (upvoteDifference !== 0) return upvoteDifference

  const aId = a.id == null ? '' : String(a.id)
  const bId = b.id == null ? '' : String(b.id)
  if (aId < bId) return -1
  if (aId > bId) return 1
  return 0
}

export function sortTrendingIssues(issues, now = Date.now(), options) {
  if (!Array.isArray(issues)) return []

  const normalizedNow = normalizeNow(now)
  const normalizedOptions = normalizeOptions(options)

  return issues
    .filter(
      (issue) =>
        issue &&
        typeof issue === 'object' &&
        TRENDING_STATUSES.has(issue.status),
    )
    .sort((a, b) => compareTrendingIssues(a, b, normalizedNow, normalizedOptions))
}
