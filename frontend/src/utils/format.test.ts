import { describe, it, expect } from 'vitest'
import { formatTime, formatNumber } from './format'

describe('formatTime', () => {
  it('returns empty string for null/undefined', () => {
    expect(formatTime(null)).toBe('')
    expect(formatTime(undefined)).toBe('')
  })

  it('returns empty string for invalid date', () => {
    expect(formatTime('invalid')).toBe('')
  })

  it('formats datetime by default', () => {
    const date = new Date('2024-01-15T10:30:45')
    const result = formatTime(date)
    expect(result).toContain('2024')
    expect(result).toContain('01')
    expect(result).toContain('15')
  })

  it('formats date only', () => {
    const date = new Date('2024-01-15T10:30:45')
    const result = formatTime(date, 'date')
    expect(result).toContain('2024')
  })

  it('formats time only', () => {
    const date = new Date('2024-01-15T10:30:45')
    const result = formatTime(date, 'time')
    expect(result).toContain('10')
    expect(result).toContain('30')
  })

  it('handles ISO string input', () => {
    const result = formatTime('2024-01-15T10:30:45Z')
    expect(result).toBeTruthy()
  })
})

describe('formatNumber', () => {
  it('returns "0" for null/undefined', () => {
    expect(formatNumber(null)).toBe('0')
    expect(formatNumber(undefined)).toBe('0')
  })

  it('formats number with locale', () => {
    expect(formatNumber(1234567)).toBeTruthy()
  })

  it('handles zero', () => {
    expect(formatNumber(0)).toBe('0')
  })
})
