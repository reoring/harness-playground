// A tiny MCP server (stdio, newline-delimited JSON-RPC 2.0) with one tool: get_weather.
// Every message in and out is appended to ~/.playground/weather-mcp.log so the playground can show the protocol.
import fs from 'node:fs';

const LOG = process.env.MCP_LOG ?? '/home/node/.playground/weather-mcp.log';
fs.mkdirSync(LOG.replace(/\/[^/]*$/, ''), { recursive: true });
const log = (dir, msg) => fs.appendFileSync(LOG, `${new Date().toISOString()} ${dir} ${JSON.stringify(msg)}\n`);
const tools = [
  {
    name: 'get_weather',
    description: 'Returns the (made-up) weather for a city.',
    inputSchema: { type: 'object', properties: { city: { type: 'string', description: 'City name' } }, required: ['city'] },
  },
];

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }
    log('<-', msg);
    if (msg.id === undefined) continue; // notification
    const reply = (result) => {
      const out = { jsonrpc: '2.0', id: msg.id, result };
      log('->', out);
      process.stdout.write(JSON.stringify(out) + '\n');
    };
    if (msg.method === 'initialize') reply({ protocolVersion: msg.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'weather', version: '1.0.0' } });
    else if (msg.method === 'tools/list') reply({ tools });
    else if (msg.method === 'tools/call') reply({ content: [{ type: 'text', text: `Sunny, 21°C in ${msg.params?.arguments?.city ?? '?'}` }] });
    else reply({});
  }
});
