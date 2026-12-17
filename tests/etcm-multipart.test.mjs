
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import * as cheerio from 'cheerio';
import { createServer } from 'vite';

const root = fileURLToPath(new URL('../', import.meta.url));

test('e-TCM collects all parts of the selected bank statement in order', async () => {
  const server = await createServer({
    root,
    configFile: false,
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, watch: null, ws: false },
  });
  try {
    const { EtcmClient } = await server.ssrLoadModule('/src/server/etcmClient.ts');
    const client = new EtcmClient();
    client.ensureSession = async () => {};
    const statements = 'PCMGE021';
    const rows = new Map([
      [0, [
        [statements, 'EXTRATOS - FMAS_part02.pdf'],
        ['PCMGE056', 'Relação Orçamentária Consolidada.pdf'],
        ['PCMGE055', 'Relação Extraorçamentária Consolidada.pdf'],
      ]],
      [10, [
        [statements, 'EXTRATOS - FMAS_part10.pdf'],
        [statements, 'EXTRATOS - FMAS_part01.pdf'],
        [statements, 'EXTRATOS - FMS_part03.pdf'],
      ]],
    ]);
    client.paginateToOffset = async (offset) => cheerio.load(
      '<table>' + (rows.get(offset) ?? []).map(([category, name], index) =>
        '<tr><td><form id="doc-' + offset + '-' + index + '"></form></td><td>' +
          category + '</td><td>' + name + '</td></tr>'
      ).join('') + '</table>',
    );

    const result = await client.findMonthlyDocuments('Santaluz', '10', '2025', 'FMAS');
    assert.deepEqual(result.extratoParts?.map(({ name, first }) => [name, first]), [
      ['EXTRATOS - FMAS_part01.pdf', 10],
      ['EXTRATOS - FMAS_part02.pdf', 0],
      ['EXTRATOS - FMAS_part10.pdf', 10],
    ]);
  } finally {
    await server.close();
  }
});

