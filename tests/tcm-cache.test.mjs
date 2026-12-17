
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { createServer } from 'vite';

const projectRoot = fileURLToPath(new URL('../', import.meta.url));

test('e-TCM serves PDFs added after Vite starts, independently of its public file index', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'etcm-cache-test-'));
  const originalCwd = process.cwd();
  let server;
  try {
    process.chdir(workspace);
    const publicDir = path.join(workspace, 'public');
    await mkdir(path.join(publicDir, 'tcm-cache'), { recursive: true });
    server = await createServer({
      root: projectRoot,
      publicDir,
      cacheDir: path.join(workspace, '.vite'),
      configLoader: 'runner',
      optimizeDeps: { noDiscovery: true },
      server: { host: '127.0.0.1', port: 0, watch: null, ws: false },
    });
    await server.listen();
    const baseUrl = 'http://127.0.0.1:' + server.httpServer.address().port;
    const pdf = await readFile(path.join(projectRoot, 'public/samples/EXTRATOS_FMAS_NOV_2024.pdf'));
    const fileName = 'Extrato #1 - Março 100%.pdf';
    const directory = path.join(publicDir, 'tcm-cache', 'Monte Santo', '2024', '03');
    await mkdir(directory, { recursive: true });
    const filePath = path.join(directory, fileName);
    await writeFile(filePath, pdf);

    const download = await fetch(baseUrl + '/api/tcm/download-doc', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        formId: 'fixture', municipio: 'Monte Santo', ano: '2024', mes: '03', tipo: 'EXTRATO', fileName,
      }),
    });
    assert.equal(download.status, 200);
    const info = await download.json();
    assert.equal(info.cached, true);

    const pdfUrl = baseUrl + info.relativePath;
    const response = await fetch(pdfUrl);
    const bytes = new Uint8Array(await response.arrayBuffer());
    const task = getDocument({ data: bytes.slice() });
    try {
      const doc = await task.promise;
      assert.equal(doc.numPages, 29);
    } finally {
      await task.destroy();
    }
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'application/pdf');
    assert.deepEqual(Buffer.from(bytes), pdf);

    await writeFile(filePath, pdf.subarray(0, 64));
    const truncated = await fetch(pdfUrl);
    assert.equal(truncated.status, 502);
    assert.match((await truncated.json()).error, /inválido ou incompleto/);

    await rm(filePath);
    const missing = await fetch(pdfUrl);
    assert.equal(missing.status, 404);
    assert.match((await missing.json()).error, /não encontrado/);
  } finally {
    await server?.close();
    process.chdir(originalCwd);
    await rm(workspace, { recursive: true, force: true });
  }
});

