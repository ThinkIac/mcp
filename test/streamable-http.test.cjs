'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createMcpServer, createMcpHttpServer } = require('..');

async function startServer() {
  const mcp = createMcpServer([
    { name: 'echo', description: 'Echo args', inputSchema: { type: 'object', properties: { value: {} } }, handler: args => args },
    { name: 'boom', description: 'Always fails', inputSchema: { type: 'object' }, handler: () => { throw new Error('kaboom'); } },
    { name: 'hidden', condition: { no: true }, handler: () => 'hidden' },
  ], () => ({}), async condition => !condition.no);
  const { server } = await createMcpHttpServer({
    port: 0,
    bootstrap: async () => mcp,
    createContext: value => value,
    resolveConditions: async () => true,
    auth: {
      authenticate: async token => ({ credentialId: token, principal: { subject: 'u' }, scopes: ['mcp:connect', 'mcp:tools:read'], expiresAt: Date.now() + 60_000 }),
      authorize: async () => true,
    },
  });
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

async function rpc(base, body, headers = {}) {
  return fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { Authorization: 'Bearer one', Accept: 'application/json, text/event-stream', 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

async function initialize(base, protocolVersion = '2025-06-18') {
  const response = await rpc(base, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion, capabilities: {}, clientInfo: { name: 'test', version: '0.0.0' } } });
  assert.equal(response.status, 200);
  const sessionId = response.headers.get('mcp-session-id');
  assert.ok(sessionId, 'initialize returns Mcp-Session-Id');
  const payload = await response.json();
  assert.equal(payload.jsonrpc, '2.0');
  assert.equal(payload.id, 1);
  return { sessionId, payload };
}

test('initialize negotiates 2025-06-18, then initialized, tools/list and tools/call echo work', async () => {
  const { server, base } = await startServer();
  try {
    const { sessionId, payload } = await initialize(base);
    assert.equal(payload.result.protocolVersion, '2025-06-18');
    assert.deepEqual(payload.result.capabilities, { tools: {} });
    assert.deepEqual(payload.result.serverInfo, { name: '@thinkiac/module-mcp', version: '0.1.0' });
    const initialized = await rpc(base, { jsonrpc: '2.0', method: 'notifications/initialized' }, { 'mcp-session-id': sessionId });
    assert.equal(initialized.status, 202);
    const list = await rpc(base, { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }, { 'mcp-session-id': sessionId });
    const listed = await list.json();
    assert.deepEqual(listed.result.tools.map(tool => tool.name).sort(), ['boom', 'echo']);
    const call = await rpc(base, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'echo', arguments: { value: 3 } } }, { 'mcp-session-id': sessionId });
    const called = await call.json();
    assert.equal(called.result.isError, false);
    assert.equal(called.result.content[0].type, 'text');
    assert.deepEqual(JSON.parse(called.result.content[0].text), { value: 3 });
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('initialize negotiates 2025-03-26 and falls back to 2025-06-18 for unknown versions', async () => {
  const { server, base } = await startServer();
  try {
    const { payload } = await initialize(base, '2025-03-26');
    assert.equal(payload.result.protocolVersion, '2025-03-26');
    const { payload: fallback } = await initialize(base, '2099-01-01');
    assert.equal(fallback.result.protocolVersion, '2025-06-18');
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('ping returns an empty result', async () => {
  const { server, base } = await startServer();
  try {
    const { sessionId } = await initialize(base);
    const response = await rpc(base, { jsonrpc: '2.0', id: 9, method: 'ping' }, { 'mcp-session-id': sessionId });
    assert.deepEqual(await response.json(), { jsonrpc: '2.0', id: 9, result: {} });
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('tools/call with an unknown tool returns -32602', async () => {
  const { server, base } = await startServer();
  try {
    const { sessionId } = await initialize(base);
    const response = await rpc(base, { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'nope', arguments: {} } }, { 'mcp-session-id': sessionId });
    const payload = await response.json();
    assert.equal(payload.error.code, -32602);
    assert.match(payload.error.message, /Tool not found: nope/);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('tools/call with a failing tool returns isError true', async () => {
  const { server, base } = await startServer();
  try {
    const { sessionId } = await initialize(base);
    const response = await rpc(base, { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'boom', arguments: {} } }, { 'mcp-session-id': sessionId });
    const payload = await response.json();
    assert.equal(payload.result.isError, true);
    assert.equal(JSON.parse(payload.result.content[0].text).error, 'kaboom');
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('Streamable HTTP without Bearer returns 401', async () => {
  const { server, base } = await startServer();
  try {
    const response = await fetch(`${base}/mcp`, { method: 'POST', headers: { Accept: 'application/json', 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }) });
    assert.equal(response.status, 401);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('tools/list without a session returns 400 and with an unknown session returns 401', async () => {
  const { server, base } = await startServer();
  try {
    const missing = await rpc(base, { jsonrpc: '2.0', id: 6, method: 'tools/list', params: {} });
    assert.equal(missing.status, 400);
    assert.equal((await missing.json()).code, 'MISSING_SESSION');
    const invalid = await rpc(base, { jsonrpc: '2.0', id: 7, method: 'tools/list', params: {} }, { 'mcp-session-id': 'bogus' });
    assert.equal(invalid.status, 401);
    assert.equal((await invalid.json()).code, 'INVALID_SESSION');
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('invalid JSON returns -32700 with null id and HTTP 400', async () => {
  const { server, base } = await startServer();
  try {
    const response = await rpc(base, '{not json');
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('unknown method returns -32601 and initialize without protocolVersion returns -32602', async () => {
  const { server, base } = await startServer();
  try {
    const { sessionId } = await initialize(base);
    const unknown = await rpc(base, { jsonrpc: '2.0', id: 8, method: 'resources/list', params: {} }, { 'mcp-session-id': sessionId });
    assert.equal((await unknown.json()).error.code, -32601);
    const badInit = await rpc(base, { jsonrpc: '2.0', id: 10, method: 'initialize', params: {} });
    assert.equal((await badInit.json()).error.code, -32602);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('DELETE /mcp ends the session', async () => {
  const { server, base } = await startServer();
  try {
    const { sessionId } = await initialize(base);
    const deleted = await fetch(`${base}/mcp`, { method: 'DELETE', headers: { Authorization: 'Bearer one', 'mcp-session-id': sessionId } });
    assert.equal(deleted.status, 204);
    const after = await rpc(base, { jsonrpc: '2.0', id: 11, method: 'tools/list', params: {} }, { 'mcp-session-id': sessionId });
    assert.equal(after.status, 401);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('GET /mcp still returns the proprietary protocol and version payload', async () => {
  const { server, base } = await startServer();
  try {
    const response = await fetch(`${base}/mcp`, { headers: { Authorization: 'Bearer one' } });
    assert.deepEqual(await response.json(), { protocol: 'mcp', version: '2.0.0' });
  } finally { await new Promise(resolve => server.close(resolve)); }
});
