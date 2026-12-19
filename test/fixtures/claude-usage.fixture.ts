/** claude-code-action execution files: a JSON array of SDK messages (NDJSON is tolerated too). */

const init = { type: 'system', subtype: 'init', model: 'claude-opus-5-5' }

export const executionSuccess = JSON.stringify([
  init,
  { type: 'assistant', message: { content: [{ type: 'text', text: 'done' }] } },
  { type: 'result', subtype: 'success', num_turns: 7, total_cost_usd: 0.123456, is_error: false },
])

export const executionMaxTurnsNdjson = [
  JSON.stringify(init),
  JSON.stringify({ type: 'result', subtype: 'error_max_turns', num_turns: 12, total_cost_usd: 0.4, is_error: true }),
].join('\n')

export const executionNoResult = JSON.stringify([init])

export const executionOddValues = JSON.stringify([
  { type: 'result', subtype: 'success | <b>x</b>', num_turns: '7', total_cost_usd: 'free' },
])
