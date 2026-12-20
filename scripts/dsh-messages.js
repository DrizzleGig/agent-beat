// Minimal loopback Messages API events for isolated DSH and Claude Code trials.
export const sse = (res, events) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive',
  });
  for (const [event, data] of events) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  res.end();
};
const messageStart = (id, model = 'deepseek-flash') => ['message_start', {
  type: 'message_start',
  message: {
    id, type: 'message', role: 'assistant', model, content: [],
    stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 0 },
  },
}];
const messageDelta = stopReason => ['message_delta', {
  type: 'message_delta', delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 12 },
}];
const stop = ['message_stop', { type: 'message_stop' }];
export const textEvents = (id, text, model) => [
  messageStart(id, model),
  ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
  ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }],
  ['content_block_stop', { type: 'content_block_stop', index: 0 }],
  messageDelta('end_turn'), stop,
];
export const toolEvents = (id, toolName, input, model) => [
  messageStart(id, model),
  ['content_block_start', {
    type: 'content_block_start', index: 0,
    content_block: { type: 'tool_use', id, name: toolName, input: {} },
  }],
  ['content_block_delta', {
    type: 'content_block_delta', index: 0,
    delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) },
  }],
  ['content_block_stop', { type: 'content_block_stop', index: 0 }],
  messageDelta('tool_use'), stop,
];

const toolResultText = value => {
  if (!value || typeof value !== 'object') return '';
  if (Array.isArray(value)) return value.map(toolResultText).join('\n');
  let text = '';
  if (value.type === 'tool_result') text += toolResultText(value.content);
  if (typeof value.text === 'string') text += `${value.text}\n`;
  return text;
};
export const findToolResults = value => {
  if (!value || typeof value !== 'object') return [];
  if (Array.isArray(value)) return value.flatMap(findToolResults);
  const found = value.type === 'tool_result' ? [toolResultText(value)] : [];
  return found.concat(Object.values(value).flatMap(findToolResults));
};

// DSH may truncate a long Skill result. Check its tool response and the
// execution instructions a model actually received, independent of its intro.
export function receivedAgentBeatSkill(messages) {
  return findToolResults(messages).some(text => text.includes('<skill_content name="agent-beat">') &&
    text.includes('procedural guidance only') && text.includes('beat_compile') &&
    text.includes('awaiting-record') && text.includes('expectedRevision'));
}
