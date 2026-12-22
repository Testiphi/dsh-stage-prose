// Synthetic Messages API events only. The fixture has no upstream connection.
export function sendMessagesFixture(res, { model, n, text, call, inputTokens = 10 }) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  const send = (type, data) => res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...data }) + '\n\n')
  send('message_start', { message: {
    id: 'msg_' + n, type: 'message', role: 'assistant', model, content: [],
    stop_reason: null, stop_sequence: null, usage: { input_tokens: inputTokens, output_tokens: 0 },
  } })
  let index = 0
  const block = (content_block, delta) => {
    send('content_block_start', { index, content_block })
    send('content_block_delta', { index, delta })
    send('content_block_stop', { index })
    index++
  }
  if (text) block({ type: 'text', text: '' }, { type: 'text_delta', text })
  if (call) {
    block({ type: 'tool_use', id: 'toolu_' + n, name: 'read', input: {} },
      { type: 'input_json_delta', partial_json: JSON.stringify({ file_path: 'fixture.txt' }) })
  }
  send('message_delta', {
    delta: { stop_reason: call ? 'tool_use' : 'end_turn', stop_sequence: null },
    usage: { output_tokens: 10 },
  })
  send('message_stop', {})
  res.end()
}
