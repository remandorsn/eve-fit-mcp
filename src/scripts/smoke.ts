import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const transport = new StdioClientTransport({
  command: process.execPath,
  args: ['dist/index.js'],
});
const client = new Client({ name: 'smoke', version: '0.0.1' });
await client.connect(transport);

const tools = await client.listTools();
console.log('TOOLS:', tools.tools.map((t) => t.name).join(', '));

const search = await client.callTool({
  name: 'eve_search_items',
  arguments: { query: 'Rifter', limit: 3 },
});
console.log('SEARCH:\n' + (search.content as { text: string }[])[0]!.text);

const fit = await client.callTool({
  name: 'eve_evaluate_fit',
  arguments: {
    hullTypeId: 587,
    high: [
      { typeId: 2881, chargeTypeId: 183 },
      { typeId: 2881, chargeTypeId: 183 },
      { typeId: 2881, chargeTypeId: 183 },
    ],
    mid: [{ typeId: 440 }, { typeId: 527 }, { typeId: 3831 }],
    low: [{ typeId: 519 }, { typeId: 519 }],
    rigs: [{ typeId: 31674 }],
  },
});
console.log('FIT:\n' + (fit.content as { text: string }[])[0]!.text);

const item = await client.callTool({
  name: 'eve_get_item',
  arguments: { typeId: 2881 },
});
console.log('ITEM:\n' + (item.content as { text: string }[])[0]!.text.split('\n').slice(0, 8).join('\n'));

if (process.argv.includes('--prices')) {
  const price = await client.callTool({
    name: 'eve_price_fit',
    arguments: { typeIds: [587, 2881, 440] },
  });
  console.log('PRICE:\n' + (price.content as { text: string }[])[0]!.text);
}

await client.close();
console.log('SMOKE OK');
