import test from 'node:test'
import assert from 'node:assert/strict'
import { applyEvent } from '../src/tasks.js'

const blank = () => ({ sessionId: null, answer: '', finalReason: null, toolCalls: 0, events: [] })

test('session events bind the session id', () => {
  const task = blank()
  applyEvent(task, { type: 'session', sessionId: 'session-abc' })
  assert.equal(task.sessionId, 'session-abc')
})

test('text events accumulate until the final answer replaces them', () => {
  const task = blank()
  applyEvent(task, { type: 'text', text: 'part one ' })
  applyEvent(task, { type: 'text', text: 'part two' })
  assert.equal(task.answer, 'part one part two')
  applyEvent(task, { type: 'final', sessionId: 'session-abc', text: 'the answer', reason: { kind: 'completed' } })
  assert.equal(task.answer, 'the answer')
  assert.equal(task.sessionId, 'session-abc')
  assert.deepEqual(task.finalReason, { kind: 'completed' })
})

test('tool calls are counted and events are bounded', () => {
  const task = blank()
  for (let i = 0; i < 250; i++) applyEvent(task, { type: 'tool_call', name: `tool-${i}` })
  assert.equal(task.toolCalls, 250)
  assert.equal(task.events.length, 200)
  assert.equal(task.events.at(-1).name, 'tool-249')
})

test('error events carry a terminal reason', () => {
  const task = blank()
  applyEvent(task, { type: 'error', message: 'no model configured' })
  assert.deepEqual(task.finalReason, { kind: 'error', message: 'no model configured' })
})

test('unknown event types are recorded but do not throw', () => {
  const task = blank()
  applyEvent(task, { type: 'mystery', payload: 1 })
  assert.equal(task.events.length, 1)
  assert.equal(task.answer, '')
})