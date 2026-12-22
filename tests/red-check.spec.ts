import { expect, it } from 'vitest'
import { parseTestFailureCount, TEST_FILE } from '../scripts/red-check.mjs'

it('selects changed spec/test files and ignores production files', () => {
  expect(TEST_FILE.test('tests/foo.spec.ts')).toBe(true)
  expect(TEST_FILE.test('src/__tests__/foo.test.tsx')).toBe(true)
  expect(TEST_FILE.test('src/foo.ts')).toBe(false)
  expect(TEST_FILE.test('tests/fixtures/foo.ts')).toBe(false)
})

it('requires real assertion failures on base, not compile/import failures', () => {
  expect(parseTestFailureCount(' Test Files  1 failed | 2 passed (3)\n      Tests  2 failed | 9 passed (11)')).toBe(2)
  expect(parseTestFailureCount('\x1b[31m Tests  1 failed\x1b[0m')).toBe(1)
  expect(parseTestFailureCount('Test Files 1 failed\nTests  no tests')).toBe(0)
  expect(parseTestFailureCount('error TS2304: Cannot find name')).toBe(0)
})

it('falls back to the Test Files N failed summary without a Tests N failed count', () => {
  expect(parseTestFailureCount(' Test Files  2 failed | 1 passed (3)')).toBe(2)
  expect(parseTestFailureCount(' Test Files  2 failed | 1 passed (3)\n      Tests  1 failed | 9 passed (11)')).toBe(1)
})

it('does not use the Test Files fallback when Tests reports no tests', () => {
  expect(parseTestFailureCount('Test Files 1 failed\nTests  no tests')).toBe(0)
})
