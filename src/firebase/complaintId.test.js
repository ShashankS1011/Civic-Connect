import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { allocateComplaintId, ensureComplaintId, generateComplaintId, getDisplayId, isValidComplaintId, parseComplaintId } from './complaintId'
import { createTransactionStore } from './testSupport/transactionStore'

const backend = vi.hoisted(() => ({ store: null }))
vi.mock('./services', () => ({ db: {} }))
vi.mock('firebase/firestore', () => ({
  doc: (_db, ...parts) => parts.join('/'),
  runTransaction: (...args) => backend.store.runTransaction(...args),
}))
const counter = 'counters/issueCounter_2026'
const legacyCounter = 'counters/issueCounter'
const legacy = { status: 'Pending', description: 'Broken lamp', reportedBy: 'citizen', department: 'Electricity', updatedAt: 123 }
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 10, 3))
  backend.store = createTransactionStore({ 'issues/a': legacy })
})
afterEach(() => vi.useRealTimers())

it('initializes the counter and adds only the ticket ID to a legacy complaint', async () => {
  expect(await ensureComplaintId('a')).toBe('CMP-2026-0001')
  expect(backend.store.read('issues/a')).toEqual({ ...legacy, complaintId: 'CMP-2026-0001' })
  expect(backend.store.read(counter)).toEqual({ lastNumber: 1 })
})

it('returns an existing identifier without reading or incrementing the counter', async () => {
  backend.store.write('issues/a', { ...legacy, complaintId: 'CMP-2020-0042' })
  backend.store.history.length = 0
  expect(await ensureComplaintId('a')).toBe('CMP-2020-0042')
  expect(backend.store.read(counter)).toBeUndefined()
  expect(backend.store.history).toEqual([])
})

it.each([2, 5])('%i competing callers converge after actual read-version conflicts', async count => {
  const results = await Promise.all(Array.from({ length: count }, () => ensureComplaintId('a')))
  expect(new Set(results)).toEqual(new Set(['CMP-2026-0001']))
  expect(backend.store.read('issues/a').complaintId).toBe(results[0])
  expect(backend.store.read(counter).lastNumber).toBe(1)
  expect(backend.store.history.filter(write => write.key === 'issues/a')).toHaveLength(1)
  expect(backend.store.conflicts).toBeGreaterThan(0)
  expect(backend.store.attempts).toBeGreaterThan(count)
})

it('different legacy complaints allocate unique IDs despite counter contention', async () => {
  backend.store.write('issues/b', legacy)
  const results = await Promise.all([ensureComplaintId('a'), ensureComplaintId('b')])
  expect(new Set(results)).toEqual(new Set(['CMP-2026-0001', 'CMP-2026-0002']))
  expect(backend.store.read(counter).lastNumber).toBe(2)
  expect(backend.store.read('issues/a').complaintId).not.toBe(backend.store.read('issues/b').complaintId)
  expect(backend.store.conflicts).toBeGreaterThan(0)
})

it('retries when another actor assigns the ID before commit, preserving its exact ID', async () => {
  backend.store.beforeCommit = () => backend.store.write('issues/a', { ...legacy, complaintId: 'CMP-2026-0999' })
  expect(await ensureComplaintId('a')).toBe('CMP-2026-0999')
  expect(backend.store.read(counter)).toBeUndefined()
  expect(backend.store.attempts).toBe(2)
})

it('a metadata conflict reruns allocation without consuming an extra counter value', async () => {
  backend.store.beforeCommit = () => backend.store.write('issues/a', { ...legacy, status: 'In Progress' })
  expect(await ensureComplaintId('a')).toBe('CMP-2026-0001')
  expect(backend.store.attempts).toBe(2)
  expect(backend.store.read(counter).lastNumber).toBe(1)
  expect(backend.store.read('issues/a').status).toBe('In Progress')
})

it.each(['permission-denied', 'unavailable', 'aborted'])('rejects %s with neither document partially committed', async code => {
  backend.store.failCommit = new Error(code)
  await expect(ensureComplaintId('a')).rejects.toThrow(code)
  expect(backend.store.read('issues/a')).toEqual(legacy)
  expect(backend.store.read(counter)).toBeUndefined()
  expect(backend.store.history).toEqual([])
})

it('does not allocate for a missing complaint', async () => {
  await expect(ensureComplaintId('missing')).rejects.toThrow('Complaint no longer exists')
  expect(backend.store.history).toEqual([])
})

it('does not allocate when the complaint disappears during a retry', async () => {
  backend.store.beforeCommit = () => backend.store.remove('issues/a')
  await expect(ensureComplaintId('a')).rejects.toThrow('Complaint no longer exists')
  expect(backend.store.read(counter)).toBeUndefined()
  expect(backend.store.read('issues/a')).toBeUndefined()
})

it('shares counter semantics with normal generation, preserving counter metadata and ticket formatting', async () => {
  backend.store.write(counter, { lastNumber: 9999, label: 'global' })
  const results = await Promise.all([generateComplaintId(), ensureComplaintId('a')])
  expect(new Set(results)).toEqual(new Set(['CMP-2026-10000', 'CMP-2026-10001']))
  expect(backend.store.read(counter)).toEqual({ lastNumber: 10001, label: 'global' })
  expect(getDisplayId(backend.store.read('issues/a'))).toBe(results[1])
})

it('rolls the counter over by year without renumbering an existing ID', async () => {
  const original = await ensureComplaintId('a')
  vi.setSystemTime(new Date(2027, 0, 1))
  expect(await ensureComplaintId('a')).toBe(original)
  expect(await generateComplaintId()).toBe('CMP-2027-0001')
})

it.each([
  [1, '0001'],
  [12, '0012'],
  [123, '0123'],
  [1234, '1234'],
  [10000, '10000'],
])(
  'formats complaint number %i with zero-padding',
  async (number, expected) => {
    backend.store.write(counter, { lastNumber: number - 1 })

    await expect(generateComplaintId()).resolves.toBe(
      `CMP-2026-${expected}`,
    )
  },
)

it.each([
  ['existing complaint ID', { complaintId: 'CMP-2020-0042' }, 'CMP-2020-0042'],
  ['missing complaint ID', { status: 'Pending' }, 'CMP-2026-XXXX'],
  ['empty complaint ID', { complaintId: '' }, 'CMP-2026-XXXX'],
  ['undefined complaint', undefined, 'CMP-2026-XXXX'],
  ['null complaint', null, 'CMP-2026-XXXX'],
])('handles %s correctly', (_description, complaint, expected) => {
  expect(getDisplayId(complaint)).toBe(expected)
})
describe('year scoped counter guards', () => {
  it('ignores the legacy global counter and starts the year counter at one', async () => {
    backend.store.write(legacyCounter, { lastNumber: 41 })
    await expect(generateComplaintId()).resolves.toBe('CMP-2026-0001')
    expect(backend.store.read(legacyCounter)).toEqual({ lastNumber: 41 })
    expect(backend.store.read(counter)).toEqual({ lastNumber: 1 })
  })

  it.each(['42', 1.5, -1, Number.NaN, Number.POSITIVE_INFINITY, null, true, {}, []])(
    'rejects a corrupt lastNumber value %s without writing',
    async (lastNumber) => {
      backend.store.write(counter, { lastNumber })
      await expect(generateComplaintId()).rejects.toThrow(/corrupt/)
      expect(backend.store.read(counter)).toEqual({ lastNumber })
    }
  )

  it('rejects a counter document with no lastNumber field', async () => {
    backend.store.write(counter, { label: 'broken' })
    await expect(generateComplaintId()).rejects.toThrow(/corrupt/)
    expect(backend.store.read(counter)).toEqual({ label: 'broken' })
  })

  it('accepts a custom database instance for generation and backfill', async () => {
    const customDb = { name: 'custom' }
    await expect(generateComplaintId(customDb)).resolves.toBe('CMP-2026-0001')
    backend.store.write('issues/custom', {})
    await expect(ensureComplaintId('custom', customDb)).resolves.toBe('CMP-2026-0002')
    await expect(ensureComplaintId('custom', customDb)).resolves.toBe('CMP-2026-0002')
    expect(backend.store.read(counter)).toEqual({ lastNumber: 2 })
  })
})

describe('parseComplaintId and isValidComplaintId', () => {
  it.each([
    ['CMP-2026-0001', { year: 2026, sequence: 1 }],
    ['CMP-2026-10000', { year: 2026, sequence: 10000 }],
    ['CMP-2000-0042', { year: 2000, sequence: 42 }],
    ['CMP-2100-9999', { year: 2100, sequence: 9999 }],
  ])('parses %s', (value, expected) => {
    expect(parseComplaintId(value)).toEqual(expected)
    expect(isValidComplaintId(value)).toBe(true)
  })

  it.each([
    '',
    'CMP-2026-0000',
    'CMP-2026-001',
    'CMP-2026-00001',
    'CMP-1999-0001',
    'CMP-2101-0001',
    'cmp-2026-0001',
    'CMP-26-0001',
    'CMP-2026-XXXX',
    'CMP-2026-0001 ',
    ' CMP-2026-0001',
    'CMP_2026_0001',
    null,
    undefined,
    20260001,
    {},
    [],
  ])('rejects %s', (value) => {
    expect(parseComplaintId(value)).toBeNull()
    expect(isValidComplaintId(value)).toBe(false)
  })
})

describe('allocateComplaintId options', () => {
  it('allocates in an explicitly requested year', async () => {
    const id = await backend.store.runTransaction({}, (transaction) => allocateComplaintId(transaction, {}, { year: 2027 }))
    expect(id).toBe('CMP-2027-0001')
    expect(backend.store.read('counters/issueCounter_2027')).toEqual({ lastNumber: 1 })
  })
  it('seeds from the legacy counter only when legacyFallback is requested', async () => {
    backend.store.write(legacyCounter, { lastNumber: 41 })
    const id = await backend.store.runTransaction({}, (transaction) => allocateComplaintId(transaction, {}, { year: 2026, legacyFallback: true }))
    expect(id).toBe('CMP-2026-0042')
    expect(backend.store.read(legacyCounter)).toEqual({ lastNumber: 41 })
    expect(backend.store.read(counter)).toEqual({ lastNumber: 42 })
  })
})
