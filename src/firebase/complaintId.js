import { doc, runTransaction } from 'firebase/firestore'
import { db } from './services'

const MIN_YEAR = 2000
const MAX_YEAR = 2100
const COMPLAINT_ID_PATTERN = /^CMP-(\d{4})-(\d{4,})$/

function formatId(year, num) {
  return `CMP-${year}-${String(num).padStart(4, '0')}`
}

export function parseComplaintId(value) {
  if (typeof value !== 'string') return null
  const match = COMPLAINT_ID_PATTERN.exec(value)
  if (!match) return null
  const year = Number(match[1])
  const sequence = Number(match[2])
  if (year < MIN_YEAR || year > MAX_YEAR) return null
  if (!Number.isSafeInteger(sequence) || sequence < 1) return null
  if (match[2] !== String(sequence).padStart(4, '0')) return null
  return { year, sequence }
}

export function isValidComplaintId(value) {
  return parseComplaintId(value) !== null
}

function corruptCounterError(year) {
  return new Error(
    `Complaint counter for ${year} is corrupt: lastNumber must be a non-negative integer.`
  )
}

export async function allocateComplaintId(transaction, customDb = db, options = {}) {
  const database = customDb ?? db
  const year = options?.year ?? new Date().getFullYear()
  if (!Number.isInteger(year) || year < MIN_YEAR || year > MAX_YEAR) {
    throw new Error(`Complaint counter year must be between ${MIN_YEAR} and ${MAX_YEAR}.`)
  }
  const ref = doc(database, 'counters', `issueCounter_${year}`)
  const snap = await transaction.get(ref)
  let nextNum = 1
  if (!snap.exists() && options?.legacyFallback) {
    const legacySnap = await transaction.get(doc(database, 'counters', 'issueCounter'))
    if (legacySnap.exists()) {
      const legacyLastNumber = legacySnap.data()?.lastNumber
      if (typeof legacyLastNumber !== 'number' || !Number.isInteger(legacyLastNumber) || legacyLastNumber < 0 || legacyLastNumber >= Number.MAX_SAFE_INTEGER) {
        throw corruptCounterError(year)
      }
      nextNum = legacyLastNumber + 1
    }
  }
  if (snap.exists()) {
    const lastNumber = snap.data()?.lastNumber
    if (
      typeof lastNumber !== 'number' ||
      !Number.isInteger(lastNumber) ||
      lastNumber < 0 ||
      lastNumber >= Number.MAX_SAFE_INTEGER
    ) {
      throw corruptCounterError(year)
    }
    nextNum = lastNumber + 1
  }
  transaction.set(ref, { lastNumber: nextNum }, { merge: true })
  return formatId(year, nextNum)
}

export async function generateComplaintId(customDb = db) {
  const database = customDb ?? db
  return runTransaction(database, (transaction) =>
    allocateComplaintId(transaction, database)
  )
}

// The complaint and counter share one read set and commit. A competing backfill
// retries against the winning complaint ID instead of allocating another one.
export async function ensureComplaintId(issueId, customDb = db) {
  const database = customDb ?? db
  const issueRef = doc(database, 'issues', issueId)
  return runTransaction(database, async (transaction) => {
    const issue = await transaction.get(issueRef)
    if (!issue.exists()) throw new Error('Complaint no longer exists')
    if (issue.data().complaintId) return issue.data().complaintId
    const complaintId = await allocateComplaintId(transaction, database)
    transaction.update(issueRef, { complaintId })
    return complaintId
  })
}

export function getDisplayId(complaint) {
  if (complaint?.complaintId) return complaint.complaintId
  return `CMP-${new Date().getFullYear()}-XXXX`
}
