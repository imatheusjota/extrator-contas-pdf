import type { IncomingMessage, ServerResponse } from 'http';
import fs from 'fs';
import path from 'path';
import { etcmClient, classifyDocumentType, hasCompletePdfBytes } from './etcmClient';

const CACHE_ROOT = path.resolve('public', 'tcm-cache');
if (!fs.existsSync(CACHE_ROOT)) {
  fs.mkdirSync(CACHE_ROOT, { recursive: true });
}

function cachedPdfPath(municipio: string, ano: string, mes: string, fileName: string) {
  const parts = [municipio, ano, mes, fileName];
  if (parts.some((part) => typeof part !== 'string' || !part ||
    part === '.' || part === '..' || /[\\/:*?"<>|\x00-\x1f]/.test(part) || /[. ]$/.test(part))) {
    return undefined;
  }
  return path.join(CACHE_ROOT, ...parts);
}

async function readCachedPdf(filePath: string) {
  try {
    return await fs.promises.readFile(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return undefined;
  }
}

function parseJsonBody<T>(req: IncomingMessage): Promise<T> {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk: Buffer | string) => {
      body += chunk;
    });
    req.on('end', () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res: ServerResponse, data: unknown, status = 200) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
  });
  res.end(JSON.stringify(data));
}

function sendError(res: ServerResponse, error: string, status = 500) {
  sendJson(res, { error }, status);
}

export async function handleTcmApi(
  req: IncomingMessage,
  res: ServerResponse,
  next: () => void
): Promise<void> {
  const url = new URL(req.url || '', `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname;

  if (!pathname.startsWith('/api/tcm')) {
    return next();
  }

  try {
    // 1. GET /api/tcm/status
    if (pathname === '/api/tcm/status' && req.method === 'GET') {
      sendJson(res, {
        status: 'online',
        cacheDir: CACHE_ROOT,
        time: new Date().toISOString(),
      });
      return;
    }

    // 1b. GET /api/tcm/options
    if (pathname === '/api/tcm/options' && req.method === 'GET') {
      const options = await etcmClient.fetchFormOptions();
      sendJson(res, options);
      return;
    }

    // 2. GET /api/tcm/local-inventory
    // Scans Downloads and local samples for existing municipal files
    if (pathname === '/api/tcm/local-inventory' && req.method === 'GET') {
      const downloadsDir = path.resolve(process.env.USERPROFILE || 'C:\\Users\\cosme', 'Downloads');
      const files: Array<{
        name: string;
        path: string;
        size: number;
        tipo: string;
        mes?: string;
        ano?: string;
      }> = [];

      if (fs.existsSync(downloadsDir)) {
        const entries = fs.readdirSync(downloadsDir);
        for (const name of entries) {
          if (!name.toLowerCase().endsWith('.pdf')) continue;
          const fullPath = path.join(downloadsDir, name);
          const stat = fs.statSync(fullPath);
          const tipo = classifyDocumentType('', name);

          if (tipo !== 'OUTRO') {
            files.push({
              name,
              path: fullPath,
              size: stat.size,
              tipo,
            });
          }
        }
      }

      sendJson(res, { success: true, files });
      return;
    }

    // 3. POST /api/tcm/search-month
    if (pathname === '/api/tcm/search-month' && req.method === 'POST') {
      const body = await parseJsonBody<{
        municipio: string;
        mes: string;
        ano: string;
        unidade?: string;
      }>(req);

      const { municipio, mes, ano, unidade = 'FMAS' } = body;
      if (!municipio || !mes || !ano) {
        return sendError(res, 'Parâmetros município, mês e ano são obrigatórios.', 400);
      }

      const paddedMes = String(Number(mes)).padStart(2, '0');
      const result = await etcmClient.findMonthlyDocuments(municipio, paddedMes, String(ano), unidade);
      sendJson(res, { success: true, ...result });
      return;
    }

    // 4. POST /api/tcm/download-doc
    if (pathname === '/api/tcm/download-doc' && req.method === 'POST') {
      const body = await parseJsonBody<{
        formId: string;
        municipio: string;
        ano: string;
        mes: string;
        unidade?: string;
        tipo: string;
        fileName: string;
        first?: number;
      }>(req);

      const { formId, municipio, ano, mes, unidade = 'FMAS', tipo, fileName, first } = body;
      if (!formId || !fileName) {
        return sendError(res, 'formId e fileName são obrigatórios.', 400);
      }

      const paddedMes = String(Number(mes)).padStart(2, '0');
      const safeName = fileName.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/[. ]+$/, '');
      const targetPath = cachedPdfPath(municipio, String(ano), paddedMes, safeName);
      if (!targetPath) return sendError(res, 'Caminho do documento inválido.', 400);

      const params = new URLSearchParams({ municipio, ano: String(ano), mes: paddedMes, fileName: safeName });
      const relativePath = '/api/tcm/cached-pdf?' + params.toString();
      const saved = await readCachedPdf(targetPath);
      const cached = !!saved && hasCompletePdfBytes(saved);
      let size = saved?.length ?? 0;
      if (!cached) {
        await etcmClient.ensureSession(municipio, paddedMes, String(ano), unidade);
        console.log('[e-TCM API] Baixando ' + fileName + ' (' + formId + ', offset ' + (first ?? 0) + ')...');
        const downloaded = await etcmClient.downloadByFormId(formId, targetPath, first);
        size = downloaded.length;
      }

      sendJson(res, { success: true, cached, size, relativePath, fileName: safeName, tipo });
      return;
    }

    // Serve recém-baixados sem depender do índice de arquivos públicos do Vite.
    if (pathname === '/api/tcm/cached-pdf' && req.method === 'GET') {
      const fileName = url.searchParams.get('fileName') ?? '';
      const filePath = cachedPdfPath(
        url.searchParams.get('municipio') ?? '',
        url.searchParams.get('ano') ?? '',
        url.searchParams.get('mes') ?? '',
        fileName
      );
      if (!filePath) return sendError(res, 'Caminho do documento inválido.', 400);

      const bytes = await readCachedPdf(filePath);
      if (!bytes) return sendError(res, 'PDF não encontrado no cache.', 404);
      if (!hasCompletePdfBytes(bytes)) {
        return sendError(res, 'O PDF do cache está inválido ou incompleto. Execute a coleta novamente.', 502);
      }

      res.writeHead(200, {
        'Content-Type': 'application/pdf',
        'Content-Length': bytes.length,
        'Content-Disposition': "inline; filename*=UTF-8''" + encodeURIComponent(fileName).replace(/[!'()*]/g,
          (char) => '%' + char.charCodeAt(0).toString(16).toUpperCase()),
        'Cache-Control': 'no-store',
      });
      res.end(bytes);
      return;
    }

    // GET /api/tcm/serve-local-pdf?filePath=...
    if (pathname === '/api/tcm/serve-local-pdf' && req.method === 'GET') {
      const filePath = url.searchParams.get('filePath');
      if (!filePath || !fs.existsSync(filePath)) {
        return sendError(res, 'Arquivo não encontrado.', 404);
      }

      const stat = fs.statSync(filePath);
      res.writeHead(200, {
        'Content-Type': 'application/pdf',
        'Content-Length': stat.size,
        'Content-Disposition': `inline; filename="${encodeURIComponent(path.basename(filePath))}"`,
      });
      fs.createReadStream(filePath).pipe(res);
      return;
    }

    sendError(res, 'Rota não encontrada.', 404);
  } catch (err: any) {
    console.error('[e-TCM API Error]', err);
    sendError(res, err.message || 'Erro interno no servidor e-TCM.', 500);
  }
}
