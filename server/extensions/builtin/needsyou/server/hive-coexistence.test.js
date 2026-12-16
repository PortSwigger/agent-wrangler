import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { z } from 'zod/v4';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { BUILTIN, loadExtensions, createToolFilter } from '../../../index.js';
import { buildMcpServer } from '../../../../mcp/server.js';
import { activeTools } from '../../../../mcp/tools/index.js';
import { fakeHost, seq } from './test-helpers.js';

// Hive is installed separately, so this stands in for it with the same
// hideTool rule its manifest uses: a Hive participant does not see
// request_human_input (its requests go through hive_request_input), and
// nobody else sees the hive_* tools.
function hiveStub(participants, asked) {
  return {
    id: 'hive',
    label: 'Hive',
    help: 'Stand-in for the installed Hive extension.',
    defaultEnabled: true,
    dir: path.join(import.meta.dirname, 'hive-stub'),
    requires: ['schema:zod'],
    tools: [{
      name: 'hive_request_input',
      description: 'Ask for a decision inside your Hive.',
      inputSchema: { title: z.string() },
      handler: ({ caller }, args) => { asked.push({ caller, title: args.title }); return { content: [{ type: 'text', text: 'queued' }] }; },
    }],
    hideTool({ caller, tool }) {
      if (tool === 'request_human_input') return participants.has(caller);
      return tool.startsWith('hive_') && !participants.has(caller);
    },
  };
}

function setup() {
  const asked = [];
  const ext = loadExtensions({ cfg: {}, builtin: [...BUILTIN, hiveStub(new Set(['WORKER']), asked)] });
  const f = fakeHost({ sessions: [{ sessionId: 'WORKER' }, { sessionId: 'CARD1' }], idGen: seq() });
  const needsyouHost = { ...f.host, schema: { z } };
  const hostApiFor = (id) => (id === 'needsyou' ? needsyouHost : id === 'hive' ? { id: 'hive', schema: { z } } : undefined);
  const deps = { graph: () => ({ sessions: [] }), hostApiFor, ext: { hideTool: createToolFilter(ext, hostApiFor) } };
  return { ext, deps, store: f.store, asked };
}

async function connect(deps, caller, tools) {
  const server = buildMcpServer(deps, caller, { tools });
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '0' });
  await server.connect(serverT);
  await client.connect(clientT);
  return { client, close: async () => { await client.close(); await server.close(); } };
}

const names = async (client) => (await client.listTools()).tools.map((t) => t.name);

test('Needs You loads on by default beside Hive, with nothing quarantined', () => {
  const { ext } = setup();
  assert.deepEqual(ext.list.filter((e) => e.quarantine).map((e) => [e.id, e.quarantine]), []);
  const byId = Object.fromEntries(ext.list.map((e) => [e.id, e]));
  assert.equal(byId.needsyou.enabled, true);
  assert.equal(byId.hive.enabled, true);
  assert.deepEqual(ext.tools.filter((t) => t.extId === 'needsyou').map((t) => t.name), ['request_human_input', 'withdraw_human_request', 'list_my_human_requests']);
  assert.ok(ext.skillIds.includes('needs-you'));
});

test('a Hive participant asks through Hive, and Needs You records nothing', async () => {
  const { ext, deps, store, asked } = setup();
  const { client, close } = await connect(deps, 'WORKER', activeTools({ ext }));
  try {
    const listed = await names(client);
    assert.ok(!listed.includes('request_human_input'));
    assert.ok(listed.includes('hive_request_input'));
    const res = await client.callTool({ name: 'hive_request_input', arguments: { title: 'Ship it?' } });
    assert.equal(res.isError, undefined);
    assert.deepEqual(asked, [{ caller: 'WORKER', title: 'Ship it?' }]);
    assert.deepEqual(store.snapshot(), []);
  } finally { await close(); }
});

test('a session outside Hive still asks, lists and withdraws through Needs You', async () => {
  const { ext, deps, store, asked } = setup();
  const { client, close } = await connect(deps, 'CARD1', activeTools({ ext }));
  try {
    const listed = await names(client);
    for (const tool of ['request_human_input', 'list_my_human_requests', 'withdraw_human_request']) assert.ok(listed.includes(tool), tool);
    assert.ok(!listed.some((n) => n.startsWith('hive_')));
    const asked1 = await client.callTool({ name: 'request_human_input', arguments: { kind: 'decision', title: 'Migrate in place or behind a copy?' } });
    assert.equal(asked1.isError, undefined, asked1.content?.[0]?.text);
    const [item] = store.snapshot();
    assert.equal(item.sessionId, 'CARD1');
    assert.equal(item.state, 'open');
    const mine = await client.callTool({ name: 'list_my_human_requests', arguments: {} });
    assert.match(mine.content[0].text, new RegExp(item.id));
    const gone = await client.callTool({ name: 'withdraw_human_request', arguments: { id: item.id, reason: 'Answered in chat' } });
    assert.equal(gone.isError, undefined, gone.content?.[0]?.text);
    assert.equal(store.get(item.id).state, 'resolved');
    assert.equal(store.get(item.id).resolvedReason, 'withdrawn');
    assert.deepEqual(asked, []);
  } finally { await close(); }
});
