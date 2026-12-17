
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { WorkerMessageHandler } from 'pdfjs-dist/legacy/build/pdf.worker.mjs';
import { createServer } from 'vite';

const root = fileURLToPath(new URL('../', import.meta.url));

test('identifies bank statement accounts with damaged OCR labels and keeps summaries separate', async () => {
  const server = await createServer({
    root,
    configFile: false,
    resolve: { alias: [{ find: /^pdfjs-dist$/, replacement: 'pdfjs-dist/legacy/build/pdf.mjs' }] },
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, watch: null, ws: false },
  });
  const previousWorker = globalThis.pdfjsWorker;
  try {
    globalThis.pdfjsWorker = { WorkerMessageHandler };
    const { parseMonthlyPdfFile } = await server.ssrLoadModule('/src/utils/pdfEngine.ts');
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const addPage = (lines) => {
      const page = pdf.addPage();
      for (const [index, line] of lines.entries()) {
        page.drawText(line, { x: 40, y: 760 - 20 * index, font, size: 12 });
      }
    };
    addPage(['FUNDO MUNICIPAL DE AÇÃO SOCIAL', 'RESUMO BANCÁRIO', '12345-9 CONTA A']);
    for (const label of [
      'CoÍtâ coírefle 12345-9 CONTA A',
      'Conta conênE 23456-1 CONTA B',
      'Conla coíenlê 34567-2 CONTA C',
      'Contâ aonente 4567 8.3 CONTA D',
      'Contâconeore 56789-4 CONTA E',
    ]) {
      addPage(['Banco do BÍasil', 'Extrato dê Conta Corrênle', 'Cliente - Conta atual', label]);
    }

    const file = new File([await pdf.save()], 'Outubro.pdf', { type: 'application/pdf' });
    const result = await parseMonthlyPdfFile(file, undefined, { forcedMonthYear: '10/2025' });
    assert.deepEqual(result.pages.map((page) => page.accountNormalized), [
      'NAO-IDENTIFICADA', '12345-9', '23456-1', '34567-2', '45678-3', '56789-4',
    ]);
  } finally {
    globalThis.pdfjsWorker = previousWorker;
    await server.close();
  }
});

