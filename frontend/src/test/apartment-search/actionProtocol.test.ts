import { serverMessageSchema, uiActionSchema } from '../../features/apartment-search/types/actionProtocol'

const identity = { type: 'action', task_id: '22345678-1234-4234-8234-123456789012', ss_id: '32345678-1234-4234-8234-123456789012' }
const unused = { element_id: null, text: null, value: null, key: null, direction: null, pixels: null, url: null }
const examples = [
  { action: 'type', element_id: 0, text: '' },
  { action: 'click', element_id: 8 },
  { action: 'select', element_id: 8, value: 'studio' },
  { action: 'press', element_id: 8, key: 'Enter' },
  { action: 'scroll', direction: 'down', pixels: 500 },
  { action: 'scroll', element_id: 8, direction: 'up', pixels: 500 },
  { action: 'navigate', url: 'https://www.apartments.com/new-york-ny/' },
  { action: 'back' },
  { action: 'filters_ready' },
]

it.each(examples)('accepts compact and fully nullable $action messages through the server envelope', example => {
  for (const fields of [example, { ...unused, ...example }]) {
    expect(serverMessageSchema.parse({ ...identity, ...fields })).toEqual({ ...identity, ...fields })
  }
})

it.each([
  { action: 'click' }, { action: 'click', element_id: null }, { action: 'click', element_id: -1 },
  { action: 'click', element_id: 1.5 }, { action: 'click', element_id: 1, text: 'extra' },
  { action: 'type', element_id: 1 }, { action: 'select', element_id: 1 },
  { action: 'press', element_id: 1, key: 'F12' }, { action: 'press', element_id: 1, key: 'Control+A' },
  { action: 'scroll', direction: 'left', pixels: 10 }, { action: 'scroll', direction: 'up', pixels: 0 },
  { action: 'scroll', direction: 'up', pixels: 5001 }, { action: 'scroll', direction: 'up', pixels: '500' },
  { action: 'back', element_id: 1 }, { action: 'execute', text: 'alert(1)' },
  ...['javascript:alert(1)', 'data:text/html,test', '/relative', 'https://user:pass@example.com/', 'https://example.com/\nnext', 'https:\\example.com'].map(url => ({ action: 'navigate', url })),
])('rejects invalid action parameters %j', example => {
  expect(uiActionSchema.safeParse({ ...identity, ...example }).success).toBe(false)
})

it.each(['Delete', 'Home', 'End', 'PageUp', 'PageDown', 'Space', 'a', '7', 'é'])('accepts supported key %s', key => {
  expect(uiActionSchema.safeParse({ ...identity, action: 'press', element_id: 1, key }).success).toBe(true)
})
