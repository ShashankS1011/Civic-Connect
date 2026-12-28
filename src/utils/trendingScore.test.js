import { describe, expect, it } from 'vitest'
import { getTrendingScore, sortTrendingIssues } from './trendingScore'

describe('getTrendingScore', () => {
  const now = new Date('2026-11-28T12:00:00Z').getTime()

  it('calculates the gravity score using the specified formula', () => {
    const issue = {
      upvotesCount: 16,
      createdAt: new Date(now - 2 * 3600000),
    }

    expect(getTrendingScore(issue, now)).toBeCloseTo(16 / 4 ** 1.5)
  })

  it('supports Firestore timestamps', () => {
    const issue = {
      upvotesCount: 8,
      createdAt: { seconds: now / 1000 - 3600 },
    }

    expect(getTrendingScore(issue, now)).toBeCloseTo(8 / 3 ** 1.5)
  })

  it('falls back to the upvotedBy array length', () => {
    const issue = {
      upvotedBy: ['a', 'b', 'c'],
      createdAt: new Date(now),
    }

    expect(getTrendingScore(issue, now)).toBeCloseTo(3 / 2 ** 1.5)
  })

  it('returns zero for invalid creation timestamps', () => {
    expect(
      getTrendingScore({ upvotesCount: 10, createdAt: null }, now),
    ).toBe(0)
    expect(
      getTrendingScore({ upvotesCount: 10, createdAt: 'not a date' }, now),
    ).toBe(0)
    expect(getTrendingScore({ upvotesCount: 10 }, now)).toBe(0)
  })

  it('returns zero for null and malformed issues', () => {
    expect(getTrendingScore(null, now)).toBe(0)
    expect(getTrendingScore(undefined, now)).toBe(0)
    expect(getTrendingScore('issue', now)).toBe(0)
    expect(
      getTrendingScore(
        {
          upvotesCount: 10,
          createdAt: {
            toMillis: () => {
              throw new Error('broken timestamp')
            },
          },
        },
        now,
      ),
    ).toBe(0)
  })

  it('clamps future timestamps to zero age', () => {
    const issue = {
      upvotesCount: 8,
      createdAt: new Date(now + 24 * 3600000),
    }

    expect(getTrendingScore(issue, now)).toBeCloseTo(8 / 2 ** 1.5)
  })

  it('supports configurable gravity and offset hours', () => {
    const issue = {
      upvotesCount: 16,
      createdAt: new Date(now - 2 * 3600000),
    }

    expect(
      getTrendingScore(issue, now, { gravity: 1, offsetHours: 6 }),
    ).toBeCloseTo(16 / 8)
  })

  it('supports configurable priority weights', () => {
    const issue = {
      priority: 'Critical',
      upvotesCount: 8,
      createdAt: new Date(now),
    }

    expect(
      getTrendingScore(issue, now, {
        priorityWeights: { Critical: 3, High: 2 },
      }),
    ).toBeCloseTo((8 * 3) / 2 ** 1.5)
    expect(getTrendingScore(issue, now)).toBeCloseTo(8 / 2 ** 1.5)
  })

  it('falls back to defaults for invalid options', () => {
    const issue = {
      priority: 'Critical',
      upvotesCount: 8,
      createdAt: new Date(now),
    }

    expect(
      getTrendingScore(issue, now, {
        gravity: Number.NaN,
        offsetHours: 0,
        priorityWeights: { Critical: Number.NaN },
      }),
    ).toBeCloseTo(8 / 2 ** 1.5)
  })
})

describe('sortTrendingIssues', () => {
  const now = new Date('2026-11-28T12:00:00Z').getTime()

  it('ranks issues by gravity score, not raw upvote count', () => {
    const issues = [
      {
        id: 'old',
        status: 'Pending',
        upvotesCount: 20,
        createdAt: new Date(now - 48 * 3600000),
      },
      {
        id: 'fresh',
        status: 'In Progress',
        upvotesCount: 10,
        createdAt: new Date(now),
      },
    ]

    expect(sortTrendingIssues(issues, now).map((issue) => issue.id)).toEqual([
      'fresh',
      'old',
    ])
  })

  it('excludes resolved, rejected, and merged issues', () => {
    const issues = [
      'Pending',
      'In Progress',
      'Reopened',
      'Resolved',
      'Rejected',
      'Merged - Duplicate',
    ].map((status) => ({
      id: status,
      status,
      upvotesCount: 5,
      createdAt: new Date(now),
    }))

    expect(sortTrendingIssues(issues, now).map((issue) => issue.status)).toEqual(
      ['Pending', 'In Progress', 'Reopened'],
    )
  })

  it('does not mutate the original array', () => {
    const issues = [
      { id: 'a', status: 'Pending', upvotesCount: 1, createdAt: new Date(now) },
      { id: 'b', status: 'Pending', upvotesCount: 5, createdAt: new Date(now) },
    ]

    const original = [...issues]
    sortTrendingIssues(issues, now)

    expect(issues).toEqual(original)
  })

  it('returns an empty array for non-array input', () => {
    expect(sortTrendingIssues(null, now)).toEqual([])
    expect(sortTrendingIssues(undefined, now)).toEqual([])
    expect(sortTrendingIssues({}, now)).toEqual([])
  })

  it('ignores malformed entries', () => {
    const issues = [
      null,
      'issue',
      { id: 'valid', status: 'Pending', upvotesCount: 1, createdAt: new Date(now) },
    ]

    expect(sortTrendingIssues(issues, now).map((issue) => issue.id)).toEqual([
      'valid',
    ])
  })

  it('orders tied scores by newest timestamp, then upvotes, then id', () => {
    const issues = [
      { id: 'b', status: 'Pending', upvotesCount: 0, createdAt: new Date(now) },
      { id: 'a', status: 'Pending', upvotesCount: 0, createdAt: new Date(now) },
      {
        id: 'older',
        status: 'Pending',
        upvotesCount: 0,
        createdAt: new Date(now - 3600000),
      },
    ]

    expect(sortTrendingIssues(issues, now).map((issue) => issue.id)).toEqual([
      'a',
      'b',
      'older',
    ])
  })

  it('keeps invalid timestamps deterministic and after valid timestamps', () => {
    const issues = [
      { id: 'missing-b', status: 'Pending', upvotesCount: 0 },
      { id: 'valid', status: 'Pending', upvotesCount: 0, createdAt: new Date(now) },
      {
        id: 'invalid-a',
        status: 'Pending',
        upvotesCount: 0,
        createdAt: 'not a date',
      },
    ]

    const first = sortTrendingIssues(issues, now).map((issue) => issue.id)
    const second = sortTrendingIssues([...issues].reverse(), now).map(
      (issue) => issue.id,
    )

    expect(first).toEqual(['valid', 'invalid-a', 'missing-b'])
    expect(second).toEqual(first)
  })

  it('applies custom options while sorting', () => {
    const issues = [
      {
        id: 'normal',
        status: 'Pending',
        priority: 'Low',
        upvotesCount: 10,
        createdAt: new Date(now),
      },
      {
        id: 'critical',
        status: 'Pending',
        priority: 'Critical',
        upvotesCount: 4,
        createdAt: new Date(now),
      },
    ]

    expect(
      sortTrendingIssues(issues, now, {
        priorityWeights: { Critical: 3 },
      }).map((issue) => issue.id),
    ).toEqual(['critical', 'normal'])
  })
})
