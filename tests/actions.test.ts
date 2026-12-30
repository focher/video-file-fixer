import { expect, test } from 'vitest'
import { LIBRARY_ACTIONS, actionsFor } from '@shared/actions.js'

test('every action says which scopes it has', () => {
  for (const action of LIBRARY_ACTIONS) expect(action.scopes.length).toBeGreaterThan(0)
})

test('Repair is available in both scopes', () => {
  expect(actionsFor('file').map((a) => a.id)).toContain('repair')
  expect(actionsFor('selection').map((a) => a.id)).toContain('repair')
})

test('the force variants are not actions of their own', () => {
  const ids = LIBRARY_ACTIONS.map((a) => a.id)
  expect(ids).not.toContain('force-transcode')
  expect(ids).not.toContain('safe-remux')
})

test('Rescan is not an action', () => {
  expect(LIBRARY_ACTIONS.map((a) => a.id)).not.toContain('rescan')
})

test('no label or hint says Bulk', () => {
  for (const a of LIBRARY_ACTIONS) expect(`${a.label} ${a.hint}`).not.toMatch(/bulk/i)
})
