import * as pdfjsLib from 'pdfjs-dist';
import { PDFDocument } from 'pdf-lib';
import JSZip from 'jszip';
import type {
  AccountGroupSummary,
  GlobalAccountCatalogItem,
  MonthlyPdfDocument,
  ParsedPageInfo,
} from '../types';

// Configure PDF.js worker using Vite's asset URL resolution
pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url
).toString();

// External memory stores (kept outside React state to avoid state-diffing freezes and buffer duplication)
const pdfBinaryMap = new Map<string, Uint8Array>();
const pdfProxyMap = new Map<string, pdfjsLib.PDFDocumentProxy>();
const thumbnailCache = new Map<string, string>();

// Serial queue for canvas thumbnail rendering so we never block the main UI thread
let renderQueuePromise: Promise<unknown> = Promise.resolve();

function enqueueRender<T>(task: () => Promise<T>): Promise<T> {
  const next = renderQueuePromise.then(async () => {
    // Yield a frame to keep scrolling and clicks 100% responsive
    await new Promise((r) => setTimeout(r, 8));
    return task();
  });
  renderQueuePromise = next.catch(() => {});
  return next;
}

export function removeDocumentFromMemory(docId: string): void {
  pdfBinaryMap.delete(docId);
  const proxy = pdfProxyMap.get(docId);
  if (proxy) {
    proxy.destroy().catch(() => {});
    pdfProxyMap.delete(docId);
  }
  for (const key of thumbnailCache.keys()) {
    if (key.startsWith(`${docId}:`)) {
      thumbnailCache.delete(key);
    }
  }
}

export function clearAllDocumentsFromMemory(): void {
  for (const docId of Array.from(pdfBinaryMap.keys())) {
    removeDocumentFromMemory(docId);
  }
  pdfBinaryMap.clear();
  pdfProxyMap.clear();
  thumbnailCache.clear();
}

const MONTH_NAMES_PT: Record<string, string> = {
  '01': 'Janeiro',
  '02': 'Fevereiro',
  '03': 'Março',
  '04': 'Abril',
  '05': 'Maio',
  '06': 'Junho',
  '07': 'Julho',
  '08': 'Agosto',
  '09': 'Setembro',
  '10': 'Outubro',
  '11': 'Novembro',
  '12': 'Dezembro',
};

const MONTH_NAME_TO_NUM: Record<string, string> = {
  janeiro: '01',
  jan: '01',
  fevereiro: '02',
  fev: '02',
  marco: '03',
  março: '03',
  mar: '03',
  abril: '04',
  abr: '04',
  maio: '05',
  mai: '05',
  junho: '06',
  jun: '06',
  julho: '07',
  jul: '07',
  agosto: '08',
  ago: '08',
  setembro: '09',
  set: '09',
  outubro: '10',
  out: '10',
  novembro: '11',
  nov: '11',
  dezembro: '12',
  dez: '12',
};

/**
 * Normalizes a Brazilian bank account identifier so that variations like
 * "00000056-4", "56 - 4", "14.373-1", "14373 - 1", "13144-x" all map to a canonical key
 * ("56-4", "14373-1", "13144-X").
 */
export function normalizeAccountNumber(raw: string): string {
  if (!raw) return '';
  let cleaned = raw
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '');

  if (cleaned.includes('|')) {
    const parts = cleaned.split('|');
    cleaned = parts[parts.length - 1];
  }
  if (cleaned.includes('/')) {
    const parts = cleaned.split('/');
    // Handle 4833/006/00000019-0 vs 4107/-2
    if (parts.length >= 3) {
      cleaned = parts[parts.length - 1];
    }
  }

  // Convert OCR dot/prime separator before check digit: e.g. 41311.9 -> 41311-9, 865'.7 -> 8651-7
  cleaned = cleaned
    .replace(/['`´]\.?(\d)$/, '1-$1')
    .replace(/\.([\dX])$/, '-$1')
    .replace(/\./g, '');

  const match = cleaned.match(/^0*(\d+)-?([\dX])$/);
  if (match) {
    return `${match[1]}-${match[2]}`;
  }
  return cleaned;
}

/**
 * Repairs OCR-damaged Banco do Brasil account tokens and descriptions,
 * including heavily degraded scanned monthly statements (e.g. Santaluz 02, 03, 04, 09/2024).
 */
function repairOcrAccountRawToken(rawToken: string, descHint = ''): string {
  let s = rawToken.trim().replace(/\s+/g, '');
  if (!s) return '';

  // Known severe OCR merges/corruptions
  if (/^41[0Oo][sS5][G60Oo][0Oo]$/i.test(s) || /^4[1Íí]050[-.{]?0?$/i.test(s)) {
    return '41056-0';
  }
  if (/^42811[.,]?[G6{]$/i.test(s) || /^42[S58],?[l1I]1-6$/i.test(s)) {
    return '42811-6';
  }
  if (/^[,a-zA-Z0-9]{4,8}$/.test(s) && /GTV292800020230*(?:1|@)/i.test(descHint)) {
    return '43846-5';
  }
  if (/^36m7\{$/i.test(s)) return '35867-3';
  if (/^329n4$/i.test(s) || /^3297\$\{\.?$/.test(s) || /^3297\+4$/.test(s)) {
    return '32975-4';
  }
  if (/^3297[íi1tT]{1,2}[-.]?[40Oo]$/i.test(s)) return '32977-0';
  if (/^,1414[G0]6$/i.test(s) || /^44140[ô6]$/i.test(s)) return '44140-6';
  if (/^44,141-3$/.test(s)) return '44441-3';

  // Structural OCR endings & separators
  s = s
    .replace(/^['`,.]+/, '')
    .replace(/[.]$/, '')
    .replace(/^E(?=[0-9&íìîïÍlI|!]{3,})/i, '8')
    .replace(/8&5[1íìîïÍlI|!][-.]?7/, '8651-7')
    .replace(/^865['`´]\.?7$/, '8651-7')
    .replace(/^4107\/[-.]?2$/, '41077-2')
    .replace(/^110[Íí17]7-2$/i, '41077-2')
    .replace(/^4[ií|1!]{1,2}882[-.{]?0?$/i, '43882-0')
    .replace(/^4[ií|1!]{1,2}84[G6]5$/i, '43846-5')
    .replace(/^438,\s*[l1I]\{\)-5$/i, '43840-5')
    .replace(/['`´]!?(\d)/g, '1$1')
    .replace(/-\s*['`´][lI1i]$/i, '-1')
    .replace(/\$\{\.?$/, '5-4')
    .replace(/\{[\)\.]?$/, '-0')
    .replace(/-\s*[üu^°º~]$/i, '-0')
    .replace(/[\^°º~]$/, '-0')
    .replace(/[\+\$\*]([\dXOo])$/, '9-$1')
    .replace(/[ôêÊÇG]([\dXxOoSs])$/, '6-$1')
    .replace(/^3[ôo]2093$/i, '36209-3')
    .replace(/^36M9A$/i, '36209-3');

  // Preserve trailing -X check digit while mapping internal OCR letters to digits
  const hasTrailingX = /[-.]?[Xx]$/.test(s);
  const body = hasTrailingX ? s.replace(/[-.]?[Xx]$/, '') : s;

  let cleanBody = body
    .replace(/&/g, '6')
    .replace(/[OQoD]/g, '0')
    .replace(/[íìîïÍÌÎÏlI|!tr]/g, '1')
    .replace(/[Ss§]/g, '5')
    .replace(/[ôêG]/g, '6')
    .replace(/[AB]/g, '8')
    .replace(/g/g, '9')
    .replace(/[,/]/g, '')
    .replace(/–/g, '-')
    .replace(/\.(\d)$/, '-$1')
    .replace(/\./g, '');

  if (hasTrailingX) {
    cleanBody = cleanBody.replace(/-$/, '');
    s = `${cleanBody}-X`;
  } else {
    s = cleanBody;
  }

  // If 5-7 digits without hyphen, insert hyphen before last digit (BB check digit)
  if (/^\d{5,7}$/.test(s)) {
    s = `${s.slice(0, -1)}-${s.slice(-1)}`;
  }

  return normalizeAccountNumber(s);
}

function splitAccountAndInlineDescription(rawLine: string): {
  accToken: string;
  desc: string;
} {
  const cleaned = rawLine
    .replace(/(?:Per[íi1l€]odo|P[e€x][ríi1l]?[íi1l]?o?d[o0]|Prtudo|Pxeído|M[êeâà!]s\s*[\/y'i]?\s*ano).*$/i, '')
    .trim();

  // Check if a known municipal/program description starts inline (even with zero spaces after check digit)
  const knownDescIdx = cleaned.search(
    /(?:FUNDO|FUNOO|SANTALUZ|SANIALUZ|SANÍALUZ|SANTAIUZ|SANTÁI|SANTÂ|SÂNTATUEL|SANTATUEL|BLOCO|IGDSUAS|IGOSUAS|TGDSUAS|S[1Iíi]?G[TWV]\s*2928|SrGW2e8|SGry292|s1GTV2928|[iI]?MONTE\s*SA|[iI]?VIONTE\s*SA|IWONTE\s*SA|IMONTESANTO|PM\s*MONTE|PMMONTE|CONV\s+SUFOTUR)/i
  );
  if (knownDescIdx > 0) {
    return {
      accToken: cleaned.slice(0, knownDescIdx).replace(/[.\s']+$/, '').trim(),
      desc: cleaned.slice(knownDescIdx).replace(/^[.\s']+/, '').trim(),
    };
  }

  // Standard split: account token (possibly containing internal OCR spaces like "4281 1.6" or "4 131 í-9") + uppercase words
  const alphaTailMatch = cleaned.match(
    /^([0-9A-Za-zÀ-ÿ.,'`´\-–+|!{}$&/«»\s]{3,16}?)\s+([A-Za-zÀ-ÿ]{3,}.*)$/
  );
  if (alphaTailMatch) {
    return {
      accToken: alphaTailMatch[1].trim(),
      desc: alphaTailMatch[2].trim(),
    };
  }

  return { accToken: cleaned, desc: '' };
}

function extractBbHeaderAccountAndDesc(txt: string): {
  rawAcc: string;
  normAcc: string;
  desc: string;
  agency: string;
} | null {
  const agMatch = txt.match(
    /Ag[êeéâóàa]n[cçd]?[ií1l]?[aâh][\s:]+([0-9A-Za-z'«»{}&]{3,7}\s*[-–.]?\s*[0-9X])/i
  );
  const agency = agMatch
    ? agMatch[1].replace(/\s+/g, '').replace(/F/i, '3-')
    : '';

  // 1. Standard clean match first
  const cleanMatch = txt.match(
    /Conta(?:\s+corrente)?[\s:]+([0-9.]+\s*-\s*[0-9X])(?![0-9])([^\n\r]*)/i
  );
  if (cleanMatch) {
    const rawAcc = cleanMatch[1].replace(/\s+/g, '');
    const normAcc = normalizeAccountNumber(rawAcc);
    const desc = (cleanMatch[2] || '')
      .replace(/^[.\s]+/, '')
      .replace(/(?:Per[íi1l]odo|M[êe]s\/ano).*$/i, '')
      .trim();
    return { rawAcc, normAcc, desc, agency };
  }

  const headerSlice = txt.slice(0, 900);
  const lines = headerSlice
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  // 2. Line-by-line scan for OCR-mangled "Conta [corrente] <acc> [desc]"
  const tryParseCandidate = (rawCand: string) => {
    const cleaned = rawCand
      .replace(/^c[o0óôl][ríiÍl1fnt]{1,4}[eêéaíiog€I][nmlr]?[tlrÍíI]{1,2}[eêéuo€IE]\s+/i, '')
      .trim();
    const { accToken, desc: rawDesc } = splitAccountAndInlineDescription(cleaned);
    let desc = rawDesc;
    if (/s1GTV292800020230|SrGW2e800020230001|SGry29280@2023/i.test(desc)) {
      desc = 'SIGTV292800020230001';
    }
    const normAcc = repairOcrAccountRawToken(accToken, desc);
    if (/^\d{2,10}-[\dX]$/i.test(normAcc)) {
      return { rawAcc: normAcc, normAcc, desc, agency };
    }
    const dKey = canonicalDescriptionKey(desc || cleaned);
    if (dKey && dKey.startsWith('DESC_')) {
      return {
        rawAcc: `__DESC__:${dKey}`,
        normAcc: `__DESC__:${dKey}`,
        desc: desc || cleaned,
        agency,
      };
    }
    return null;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (
      /^(?:Banco\s+do|G3\d|Acesse\s+em|Extrato|Ex[tl]rato|E[xí]rato|Consultas|Gonsultas|Cl[ií1l]{1,2}[aeêo][nmlr]?[tlrÍí]?[aeêo]?|Clio[ií]r|qúIlto)/i.test(
        line
      ) ||
      /(?:^|\.\s*)Co[íi]?[nrt]?[tlL]a?\s*atu[ae]l/i.test(line)
    ) {
      continue;
    }
    if (/^(?:Lanç|Lânç|Lenç|Sem\s+lan|Data\s+Hist|Dt\.\s*bal|BB\s+[RHB]F|N[ÃA]O\s+HOUVE)/i.test(line)) {
      break;
    }

    // Match OCR variants of "Conta" or "Conta corrente" or "Contacorrente" at start of line
    const contaLabelMatch = line.match(
      /^[CGÇcç][o0óòôõaüqm.,'{!ÍíltI1rnüdh]{1,7}[aâáeEêo](?:[@\s]*c[o0óôl][ríiÍl1fnt]{1,4}[eêéaíiog€I][nmlr]?[tlrÍíI]{1,2}[eêéuo€IE])?[\s:]+(.+)$/i
    );
    if (contaLabelMatch) {
      const rest = contaLabelMatch[1].trim();
      if (!/^atu[ae]l\b/i.test(rest)) {
        const parsed = tryParseCandidate(rest);
        if (parsed) return parsed;
      }
    }
  }

  // 3. Fallback: inline after OCR-tolerant "Agência <code...>" on the same or next line
  const afterAgMatch = headerSlice.match(
    /(?:A[g€s6(o]|&)[êeéâóàa6iíj][nml]?[cçdq(]?[ií1l]?[aâáeü][\s:]+[^\s|]+(?:\s*[-–.]\s*[0-9X{])?\s*(?:[CGÇcç][^\s]{2,14}(?:\s+c[o0óôl][^\s]{4,10})?[\s:]*)?([^\n\r]+)/i
  );
  if (afterAgMatch) {
    const parsed = tryParseCandidate(afterAgMatch[1].trim());
    if (parsed) return parsed;
  }

  return null;
}

/**
 * Canonicalizes an account description so OCR variants across pages/months map to the same key.
 */
function canonicalDescriptionKey(desc: string): string {
  if (!desc) return '';
  const up = desc
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Z0-9]/g, '');

  if (
    !up ||
    up === 'CONTACORRENTE' ||
    up === 'CONTACORRENTEBB' ||
    up === 'CONTACAIXAECONOMICA' ||
    up === 'FUNDOMDEASDESANTALUZ'
  ) {
    return '';
  }

  if (/FUN[DO0]{2}M[D0]EASOCIAL|FUNDOMASFMAS/.test(up)) return 'DESC_FMAS_PRINCIPAL';
  if (/CRIANCAFELIZ/.test(up)) return 'DESC_CRIANCA_FELIZ';
  if (/BPCESCOLA/.test(up)) return 'DESC_BPC_ESCOLA';
  if (/IGDSUAS|IGOSUAS|TGDSUAS/.test(up)) return 'DESC_IGDSUAS';
  if (/IGDPAB|IGGPAB/.test(up)) return 'DESC_IGDPAB';
  if (/PROCADSUAS|PROOADSUAS|PBOCADSUAS/.test(up)) return 'DESC_PROCAD_SUAS';
  if (/COVIDACO|COVIOACO/.test(up)) return 'DESC_COVID_ACO';
  if (/COVIDEPI/.test(up)) return 'DESC_COVID_EPI';
  if (/ACESUASTRAB/.test(up)) return 'DESC_ACESUAS_TRAB';
  if (/PROTECAOSBASICA|PHOTECAOSBASICA|PROIECAOSBAS/.test(up)) return 'DESC_BLOCO_PSB';
  if (/PSEMCEPSEAC|PSEAICEPSEAC|PSEIMCEPSEAC|BLOCODAPSEMC/.test(up)) return 'DESC_BLOCO_PSEMC';
  if (/BLMACFNAS|SANTATUELMAC|MACFNAS|MACTNAS|MACENAS/.test(up)) return 'DESC_BL_MAC_FNAS';
  if (/BLPSBFNAS/.test(up)) return 'DESC_BL_PSB_FNAS';
  if (/BLGBFFNAS/.test(up)) return 'DESC_BL_GBF_FNAS';
  if (/BLGSUASFNAS/.test(up)) return 'DESC_BL_GSUAS_FNAS';
  if (/S[IT1]G[TWV]G32021/.test(up)) return 'DESC_SIGTV_G32021';
  if (/292800020230*1|2E800020230001/.test(up)) return 'DESC_SIGTV_0001';
  if (/292800020230*2|29280002023M2/.test(up)) return 'DESC_SIGTV_0002';
  if (/FUNDOMH[IT1]SSANTALUZ/.test(up)) return 'DESC_FMHIS';
  if (/FUNDOMCADOLESCENTE/.test(up)) return 'DESC_FMCA';

  return up.length >= 8 ? `RAW_${up}` : '';
}

function accountHammingDistance(a: string, b: string): number {
  if (a.length !== b.length) return 99;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) diff++;
  }
  return diff;
}

function rebuildDocumentAccountsMap(doc: MonthlyPdfDocument): MonthlyPdfDocument {
  const accountsMap: Record<string, AccountGroupSummary> = {};
  for (const p of doc.pages) {
    const key = p.accountNormalized;
    if (!accountsMap[key]) {
      accountsMap[key] = {
        accountNormalized: key,
        accountRaw: p.accountRaw,
        description: p.accountDescription,
        bankName: p.bankName,
        agency: p.agency,
        extratoPages: [],
        conciliacaoPages: [],
        allPages: [],
        declaredReportTotal: p.reportPageTotal,
      };
    }
    const group = accountsMap[key];
    if (
      (!group.description || group.description === 'Conta Corrente') &&
      p.accountDescription &&
      p.accountDescription !== 'Conta Corrente'
    ) {
      group.description = p.accountDescription;
    }
    if (p.pageType === 'CONCILIACAO') {
      group.conciliacaoPages.push(p.pageNumber);
    } else {
      group.extratoPages.push(p.pageNumber);
      if (p.reportPageTotal > group.declaredReportTotal) {
        group.declaredReportTotal = p.reportPageTotal;
      }
    }
    group.allPages.push(p.pageNumber);
  }
  return { ...doc, accountsMap };
}

/**
 * Reconciles OCR-distorted account numbers both within a single PDF (pairing CC + Investment pages)
 * and across all loaded monthly PDFs (using majority vote by program description & 1-digit typo snapping).
 */
export function reconcileDocumentsAccounts(
  docs: MonthlyPdfDocument[]
): MonthlyPdfDocument[] {
  if (docs.length === 0) return docs;

  // 1. Build global vote table: descKey -> { accountNormalized -> count } and global account frequency
  const descVotes = new Map<string, Map<string, number>>();
  const accountDocFreq = new Map<string, number>();
  const bestDescForAccount = new Map<string, string>();

  for (const doc of docs) {
    const seenInDoc = new Set<string>();
    for (const p of doc.pages) {
      const acc = p.accountNormalized;
      if (
        !acc ||
        acc === 'NAO-IDENTIFICADA' ||
        acc === 'CONCILIACAO-GERAL' ||
        acc === 'SEM-CONTA' ||
        acc.startsWith('__DESC__:')
      ) {
        continue;
      }
      seenInDoc.add(acc);
      const dKey = canonicalDescriptionKey(p.accountDescription);
      if (dKey) {
        if (!descVotes.has(dKey)) descVotes.set(dKey, new Map());
        const m = descVotes.get(dKey)!;
        m.set(acc, (m.get(acc) || 0) + 1);
        if (
          !bestDescForAccount.has(acc) &&
          p.accountDescription &&
          p.accountDescription !== 'Conta Corrente'
        ) {
          bestDescForAccount.set(acc, p.accountDescription);
        }
      }
    }
    for (const acc of seenInDoc) {
      accountDocFreq.set(acc, (accountDocFreq.get(acc) || 0) + 1);
    }
  }

  // Authoritative account per canonical description
  const canonicalAccByDesc = new Map<string, string>();
  for (const [dKey, votes] of descVotes.entries()) {
    const sorted = [...votes.entries()].sort((a, b) => {
      const freqDiff = (accountDocFreq.get(b[0]) || 0) - (accountDocFreq.get(a[0]) || 0);
      if (freqDiff !== 0) return freqDiff;
      return b[1] - a[1];
    });
    if (sorted[0]) {
      canonicalAccByDesc.set(dKey, sorted[0][0]);
    }
  }

  // Known trusted accounts (appearing in >= 2 docs, or >= 2 pages in a single doc)
  const trustedAccounts = new Set<string>();
  for (const [acc, freq] of accountDocFreq.entries()) {
    if (freq >= 2) trustedAccounts.add(acc);
  }
  if (docs.length === 1) {
    const pageCounts = new Map<string, number>();
    for (const p of docs[0].pages) {
      pageCounts.set(p.accountNormalized, (pageCounts.get(p.accountNormalized) || 0) + 1);
    }
    for (const [acc, cnt] of pageCounts.entries()) {
      if (cnt >= 2) trustedAccounts.add(acc);
    }
    for (const acc of canonicalAccByDesc.values()) {
      trustedAccounts.add(acc);
    }
  }

  // 2. Repair pages in each document and propagate to continuation pages
  return docs.map((doc) => {
    let changed = false;
    const newPages = doc.pages.map((p) => ({ ...p }));

    // Existing trusted accounts already present on start pages in this doc
    for (let i = 0; i < newPages.length; i++) {
      const p = newPages[i];
      if (p.pageType === 'CONCILIACAO' || p.pageType === 'EXTRATO_CONTINUACAO') {
        continue;
      }

      let targetAcc = p.accountNormalized;
      const dKey = canonicalDescriptionKey(p.accountDescription);

      // Rule A: Description-based snap
      if (dKey && canonicalAccByDesc.has(dKey)) {
        const authAcc = canonicalAccByDesc.get(dKey)!;
        if (authAcc !== targetAcc) {
          // Only keep distinct account if BOTH are trusted multi-month accounts (e.g. municipality switched account number mid-year like 43846-5 -> 43840-5)
          if (!trustedAccounts.has(targetAcc)) {
            targetAcc = authAcc;
          }
        }
      }

      // Rule B: 1-digit OCR typo snap for descriptionless pages ("Sem lançamentos no período")
      if (
        !trustedAccounts.has(targetAcc) &&
        targetAcc !== 'NAO-IDENTIFICADA' &&
        trustedAccounts.size > 0
      ) {
        const candidates = [...trustedAccounts].filter(
          (cand) => accountHammingDistance(cand, targetAcc) === 1
        );
        if (candidates.length === 1) {
          targetAcc = candidates[0];
        }
      }

      if (targetAcc !== p.accountNormalized) {
        const oldAcc = p.accountNormalized;
        p.accountNormalized = targetAcc;
        p.accountRaw = targetAcc;
        if (
          (!p.accountDescription || p.accountDescription === 'Conta Corrente') &&
          bestDescForAccount.has(targetAcc)
        ) {
          p.accountDescription = bestDescForAccount.get(targetAcc)!;
        }
        changed = true;

        // Propagate to immediately following continuation pages
        for (let j = i + 1; j < newPages.length; j++) {
          if (
            newPages[j].pageType === 'EXTRATO_CONTINUACAO' &&
            newPages[j].accountNormalized === oldAcc
          ) {
            newPages[j].accountNormalized = targetAcc;
            newPages[j].accountRaw = targetAcc;
          } else {
            break;
          }
        }
      }
    }

    return changed ? rebuildDocumentAccountsMap({ ...doc, pages: newPages }) : doc;
  });
}

/**
 * Determines whether a page is definitely the start of a new bank statement
 * (and therefore must NEVER inherit the previous page's account as a continuation).
 */
function isNewStatementHeaderPage(txt: string): boolean {
  const topSlice = txt.slice(0, 650);
  const compactTop = topSlice.replace(/\s+/g, '');
  if (/E[xíi1l]t[ríi1l]?a[tl1I]od[eêéa]Con[tl1I]a/i.test(compactTop)) return true;
  if (/Consul[tl]as[-–—•]*[lI1ií]nves[tl]/i.test(compactTop)) return true;
  if (/Gov[Cc]on[tl]aCaixa/i.test(compactTop)) return true;
  if (
    /CA[IÍ1!l][X\\]A[-–—]*[EH]x[tl]r[aí]tod[eê][FK]undos|sidmfextr|ExtratoFundode[lI1i]nvest/i.test(
      compactTop
    )
  ) {
    // Page 2 of Caixa Extrato de Fundos repeats the browser URL header at the top ("2of2" / "Correspondência")
    if (/2of[2z]|Correspond[êe]ncia/i.test(compactTop)) {
      return false;
    }
    return true;
  }
  if (/Extratoporper[íi1l]odo/i.test(compactTop)) return true;
  if (/Clien[tl]e[-–—]*Con[tl]aatual/i.test(compactTop)) return true;
  if (/(?:M[êe]s|ly[êe]s)\/anorefe?r[êe]ncia/i.test(compactTop)) return true;
  if (
    /Ag[êeéâ]n[cç]ia[\s:]+\d/i.test(topSlice) &&
    /Per[íi1l]odo\s+(?:do\s+extrato|solicitado)/i.test(topSlice)
  ) {
    return true;
  }
  return false;
}

/**
 * Extracts pagination (e.g., 1/4, 2/4, 1/7..7/7) from the footer of a bank statement page.
 */
export function extractReportPagination(text: string): {
  current: number;
  total: number;
} | null {
  const bbFooterMatch = text.match(
    /(?:2F009-0[.,]bb|\.bb|index\.html[^\s]*)\s+([0-9íÍlI]+)\s*(?:\/|(?<=1)7(?=1))\s*(\d{1,2})\b/i
  );
  if (bbFooterMatch) {
    const rawCur = bbFooterMatch[1].replace(/[íÍlI]/g, '1');
    const cur = parseInt(rawCur, 10);
    const tot = parseInt(bbFooterMatch[2], 10);
    if (!isNaN(cur) && !isNaN(tot) && cur >= 1 && tot >= cur && tot <= 60) {
      return { current: cur, total: tot };
    }
  }

  const tokens = text.split(/\s+/);
  for (let i = tokens.length - 1; i >= 0; i--) {
    const tok = tokens[i].replace(/Acesse.*$/i, '');
    const m = tok.match(/^([0-9íÍlI]{1,2})\/(\d{1,2})$/);
    if (m) {
      const cur = parseInt(m[1].replace(/[íÍlI]/g, '1'), 10);
      const tot = parseInt(m[2], 10);
      const prevTok = i > 0 ? tokens[i - 1] : '';
      if (tot >= 20 && tot <= 30 && /per[íi]odo|extrato/i.test(prevTok)) {
        continue;
      }
      if (!isNaN(cur) && !isNaN(tot) && cur >= 1 && tot >= cur && tot <= 50) {
        return { current: cur, total: tot };
      }
    }
  }

  return null;
}

/**
 * Detects the statement period (MM/YYYY) from page text or file name.
 */
export function detectPeriodFromTextOrName(
  pagesText: string[],
  fileName: string
): { monthYear: string; label: string; sortKey: string } {
  const bracketMonthYear = fileName.match(/\[0*(\d{1,2})[-_\/](20\d{2})\]/);
  if (bracketMonthYear) {
    const mNum = bracketMonthYear[1].padStart(2, '0');
    const year = bracketMonthYear[2];
    if (MONTH_NAMES_PT[mNum]) {
      return {
        monthYear: `${mNum}/${year}`,
        label: `${MONTH_NAMES_PT[mNum]} / ${year}`,
        sortKey: `${year}-${mNum}`,
      };
    }
  }

  const combined = pagesText.slice(0, 8).join('\n');

  const monthWordMatch = combined.match(
    /(?:refe?r[êe]ncia|Per[íi]odo|M[êe]s)[\s:]+([A-Za-zçÇíÍ]+)\s*[\/\-]\s*(20\d{2})/i
  );
  if (monthWordMatch) {
    const rawMName = monthWordMatch[1]
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/jaimeiro|janlro/, 'janeiro');
    const year = monthWordMatch[2];
    const mNum = MONTH_NAME_TO_NUM[rawMName];
    if (mNum) {
      return {
        monthYear: `${mNum}/${year}`,
        label: `${MONTH_NAMES_PT[mNum]} / ${year}`,
        sortKey: `${year}-${mNum}`,
      };
    }
  }

  const numPeriodMatch = combined.match(
    /Per[íi]odo(?:\s+solicitado|\s+do\s+extrato)?[\s\n:]*([01]?\d)\s*[\/1]\s*(20\d{2})/i
  );
  if (numPeriodMatch) {
    const mNum = numPeriodMatch[1].padStart(2, '0');
    const year = numPeriodMatch[2];
    if (MONTH_NAMES_PT[mNum]) {
      return {
        monthYear: `${mNum}/${year}`,
        label: `${MONTH_NAMES_PT[mNum]} / ${year}`,
        sortKey: `${year}-${mNum}`,
      };
    }
  }

  const dateMatches = [
    ...combined.matchAll(/\b\d{2}\/(0[1-9]|1[0-2])\/(20\d{2})\b/g),
  ];
  if (dateMatches.length >= 2) {
    const freq: Record<string, number> = {};
    for (const dm of dateMatches) {
      const key = `${dm[1]}/${dm[2]}`;
      freq[key] = (freq[key] || 0) + 1;
    }
    const best = Object.entries(freq).sort((a, b) => b[1] - a[1])[0]?.[0];
    if (best) {
      const [mNum, year] = best.split('/');
      return {
        monthYear: `${mNum}/${year}`,
        label: `${MONTH_NAMES_PT[mNum]} / ${year}`,
        sortKey: `${year}-${mNum}`,
      };
    }
  }

  const lowerName = fileName.toLowerCase();
  for (const [key, mNum] of Object.entries(MONTH_NAME_TO_NUM)) {
    const regex = new RegExp(`(?:^|[^a-z])${key}(?:$|[^a-z])`, 'i');
    if (regex.test(lowerName)) {
      const yMatch = lowerName.match(/20\d{2}/);
      const year = yMatch ? yMatch[0] : '2024';
      return {
        monthYear: `${mNum}/${year}`,
        label: `${MONTH_NAMES_PT[mNum]} / ${year}`,
        sortKey: `${year}-${mNum}`,
      };
    }
  }

  const bracketMonth = fileName.match(/\[0*(\d{1,2})\]/);
  if (bracketMonth) {
    const mNum = bracketMonth[1].padStart(2, '0');
    if (MONTH_NAMES_PT[mNum]) {
      return {
        monthYear: `${mNum}/2025`,
        label: `${MONTH_NAMES_PT[mNum]} / 2025`,
        sortKey: `2025-${mNum}`,
      };
    }
  }

  return {
    monthYear: 'Mês Único',
    label: fileName.replace(/\.pdf$/i, ''),
    sortKey: `9999-${fileName}`,
  };
}

/**
 * Extracts structured text from a PDF.js page, preserving visual reading order.
 */
async function extractPageStructuredText(
  page: pdfjsLib.PDFPageProxy
): Promise<string> {
  const textContent = await page.getTextContent();
  const items = textContent.items as Array<{
    str: string;
    transform: number[];
  }>;

  if (!items || items.length === 0) return '';

  const horizontalItems: typeof items = [];
  const verticalMarginItems: typeof items = [];

  for (const item of items) {
    if (!item.str || !item.str.trim()) continue;
    const isRotated =
      Math.abs(item.transform[1]) > 0.1 || Math.abs(item.transform[2]) > 0.1;
    if (isRotated) {
      verticalMarginItems.push(item);
    } else {
      horizontalItems.push(item);
    }
  }

  horizontalItems.sort((a, b) => {
    const yDiff = b.transform[5] - a.transform[5];
    if (Math.abs(yDiff) > 4.5) return yDiff;
    return a.transform[4] - b.transform[4];
  });

  const lines: string[] = [];
  let currentLineY: number | null = null;
  let currentLineTokens: string[] = [];

  for (const item of horizontalItems) {
    const y = item.transform[5];
    if (currentLineY === null || Math.abs(currentLineY - y) <= 4.5) {
      currentLineTokens.push(item.str.trim());
      if (currentLineY === null) currentLineY = y;
    } else {
      lines.push(currentLineTokens.join(' '));
      currentLineTokens = [item.str.trim()];
      currentLineY = y;
    }
  }
  if (currentLineTokens.length > 0) {
    lines.push(currentLineTokens.join(' '));
  }

  if (verticalMarginItems.length > 0) {
    lines.push(verticalMarginItems.map((i) => i.str.trim()).join(' '));
  }

  return lines.join('\n');
}

export async function mergePdfParts(parts: Blob[]): Promise<Uint8Array> {
  const merged = await PDFDocument.create();
  for (const part of parts) {
    const source = await PDFDocument.load(await part.arrayBuffer(), { ignoreEncryption: true });
    const pages = await merged.copyPages(source, source.getPageIndices());
    for (const page of pages) merged.addPage(page);
  }
  return merged.save();
}

/**
 * Parses a PDF file into a MonthlyPdfDocument without blocking the UI thread.
 */
export async function parseMonthlyPdfFile(
  file: File,
  onPageProgress?: (currentPage: number, totalPages: number) => void,
  options?: { forcedMonthYear?: string; docCategory?: 'EXTRATO' | 'APLICACAO' }
): Promise<MonthlyPdfDocument> {
  const docId = `${file.name}-${file.size}-${Date.now()}-${Math.random()
    .toString(36)
    .slice(2, 7)}`;

  const rawBuffer = await file.arrayBuffer();
  const uint8 = new Uint8Array(rawBuffer);
  // Save a copy of the binary bytes for pdf-lib cropping later
  pdfBinaryMap.set(docId, uint8.slice());

  // Open a single shared PDFDocumentProxy for PDF.js operations
  const loadingTask = pdfjsLib.getDocument({ data: uint8.slice() });
  const pdfDoc = await loadingTask.promise;
  pdfProxyMap.set(docId, pdfDoc);

  const totalPages = pdfDoc.numPages;
  const rawPagesText: string[] = [];

  for (let i = 1; i <= totalPages; i++) {
    if (onPageProgress) {
      onPageProgress(i, totalPages);
    }
    const page = await pdfDoc.getPage(i);
    const txt = await extractPageStructuredText(page);
    rawPagesText.push(txt);
    page.cleanup();

    // Yield to browser main thread every 3 pages so UI never freezes
    if (i % 3 === 0) {
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  let periodInfo = detectPeriodFromTextOrName(rawPagesText, file.name);
  if (options?.forcedMonthYear) {
    const [mNum, year] = options.forcedMonthYear.split('/');
    if (mNum && year && MONTH_NAMES_PT[mNum]) {
      periodInfo = {
        monthYear: `${mNum}/${year}`,
        label: `${MONTH_NAMES_PT[mNum]} / ${year}`,
        sortKey: `${year}-${mNum}`,
      };
    }
  }

  let activeAccountNormalized = '';
  let activeAccountRaw = '';
  let activeAccountDesc = '';
  let activeBankName = 'Banco do Brasil';
  let activeAgency = '';
  let activeReportTotal = 1;
  let activeReportCurrent = 0;

  const parsedPages: ParsedPageInfo[] = [];

  for (let idx = 0; idx < totalPages; idx++) {
    const pageNumber = idx + 1;
    const txt = rawPagesText[idx];

    // 1. Check if SIAFIC Conciliação Bancária
    const isConciliacao =
      /Concilia[çc][ãa]o\s+Banc[áa]ria/i.test(txt) ||
      (/SALDO\s+CONT[ÁA]BIL/i.test(txt) && /SALDO\s+DO\s+BANCO/i.test(txt)) ||
      (idx > 0 &&
        parsedPages[idx - 1]?.pageType === 'CONCILIACAO' &&
        /P[áa]gina\s*:\s*\d+\s*de\s*\d+/i.test(txt));

    if (isConciliacao) {
      const accMatch = txt.match(
        /N[º°o"”']*\s*da\s*Conta\s*:\s*([0-9.\s]+-\s*[0-9X])/i
      );
      const isGeneralMultiAccountConciliacao =
        !accMatch &&
        (/P[áa]gina\s*:\s*\d+\s*de\s*\d+/i.test(txt) ||
          /Entidade\s*:/i.test(txt));

      const descMatch = txt.match(/Descri[çc][ãa]o\s*:\s*([^\n\r]+)/i);
      const agMatch = txt.match(/Ag[êe]ncia\s*:\s*([0-9]+-[0-9X]|[0-9]+)/i);
      const bankMatch = txt.match(/Banco\s*:\s*([^\n\r]+)/i);

      const rawAcc = accMatch
        ? accMatch[1].trim()
        : isGeneralMultiAccountConciliacao
        ? 'CONCILIACAO-GERAL'
        : activeAccountRaw;
      const normAcc = accMatch
        ? normalizeAccountNumber(rawAcc)
        : isGeneralMultiAccountConciliacao
        ? 'CONCILIACAO-GERAL'
        : activeAccountNormalized || 'SEM-CONTA';
      const desc = descMatch
        ? descMatch[1].replace(/\s+SALDO.*$/i, '').trim()
        : isGeneralMultiAccountConciliacao
        ? 'Conciliação Bancária Geral (FMAS)'
        : activeAccountDesc;
      const agency = agMatch ? agMatch[1].trim() : activeAgency;
      const bank = bankMatch
        ? bankMatch[1].toUpperCase().includes('CAIXA')
          ? 'Caixa Econômica Federal'
          : 'Banco do Brasil'
        : activeBankName;

      parsedPages.push({
        pageNumber,
        accountNormalized: normAcc,
        accountRaw: rawAcc || normAcc,
        accountDescription: desc,
        bankName: bank,
        agency,
        period: periodInfo.monthYear,
        pageType: 'CONCILIACAO',
        reportPageCurrent: 1,
        reportPageTotal: 1,
        reportPaginationLabel: 'Conciliação Bancária',
        isTrailingEmptyContinuation: false,
        hasTransactions: true,
        rawText: txt,
      });
      continue;
    }

    // 2. Check if Caixa Econômica Federal statement header (Classic, GovConta Caixa, or CAIXA Extrato de Fundos)
    const caixaClassicMatch = txt.match(
      /Conta\s*:\s*(\d{3,5})\s*[\|1Il]\s*[0-9Oo]{2,4}\s*[\|1Il]\s*([0-9Oo]+\s*-\s*[0-9XsS])/i
    );
    const caixaGovMatch = txt.match(
      /Conta\s+Refer[êeã]n[cç]i[aã]\s*[:;]\s*(\d{3,5})\s*\/\s*[0-9Oo]{2,4}\s*\/\s*([0-9Oo]+\s*-\s*[0-9XsS])/i
    );
    const caixaFundosMatch = txt.match(
      /Conta\s*:\s*(\d{3,4})[.,][0Oo]*([1-9][0-9Oo]*\s*-\s*[0-9XsS])/i
    );
    const caixaAny = caixaClassicMatch || caixaGovMatch || caixaFundosMatch;

    if (caixaAny) {
      const agency = caixaAny[1].trim();
      const rawAcc = caixaAny[2].trim().replace(/-[sS]$/, '-5');
      const normAcc = normalizeAccountNumber(rawAcc);
      const clientMatch =
        txt.match(/Cliente\s*:\s*([^\n\r]+)/i) ||
        txt.match(/Nome\s*:\s*([^\n\r]+)/i);
      const desc = clientMatch
        ? clientMatch[1].replace(/\s+Conta\s+Refer.*$/i, '').trim()
        : 'Conta Caixa Econômica';
      const pag = extractReportPagination(txt) || { current: 1, total: 1 };

      activeAccountNormalized = normAcc;
      activeAccountRaw = rawAcc;
      activeAccountDesc = desc;
      activeBankName = 'Caixa Econômica Federal';
      activeAgency = agency;
      activeReportCurrent = pag.current;
      activeReportTotal = pag.total;

      parsedPages.push({
        pageNumber,
        accountNormalized: normAcc,
        accountRaw: rawAcc,
        accountDescription: desc,
        bankName: activeBankName,
        agency,
        period: periodInfo.monthYear,
        pageType: 'EXTRATO_INICIO',
        reportPageCurrent: pag.current,
        reportPageTotal: pag.total,
        reportPaginationLabel: `${pag.current}/${pag.total}`,
        isTrailingEmptyContinuation: false,
        hasTransactions: true,
        rawText: txt,
      });
      continue;
    }

    // 3. Check if Banco do Brasil statement start page (or Investment Fund statement)
    const bbHeader = extractBbHeaderAccountAndDesc(txt);
    const pag = extractReportPagination(txt);

    if (bbHeader) {
      const { rawAcc, normAcc, desc: inlineDesc, agency: extractedAg } = bbHeader;
      const agency = extractedAg || activeAgency;

      const curPag = pag ? pag.current : 1;
      const totPag = pag ? pag.total : 1;

      activeAccountNormalized = normAcc;
      activeAccountRaw = rawAcc;
      activeAccountDesc = inlineDesc || activeAccountDesc || 'Conta Corrente BB';
      activeBankName = 'Banco do Brasil';
      activeAgency = agency;
      activeReportCurrent = curPag;
      activeReportTotal = totPag;

      parsedPages.push({
        pageNumber,
        accountNormalized: normAcc,
        accountRaw: rawAcc,
        accountDescription: inlineDesc || 'Conta Corrente',
        bankName: activeBankName,
        agency,
        period: periodInfo.monthYear,
        pageType: curPag === 1 ? 'EXTRATO_INICIO' : 'EXTRATO_CONTINUACAO',
        reportPageCurrent: curPag,
        reportPageTotal: totPag,
        reportPaginationLabel: `${curPag}/${totPag}`,
        isTrailingEmptyContinuation: false,
        hasTransactions:
          !/Sem\s+lan[çc]amentos\s+no\s+per[íi]odo|CONTA\s+NAO\s+FOI\s+MOVIMENTADA/i.test(
            txt
          ),
        rawText: txt,
      });
      continue;
    }

    // Guard: If this page has a new statement header (e.g. "Extrato de Conta Corrente")
    // but its account number could not be parsed, do NOT bleed the previous account onto it!
    if (isNewStatementHeaderPage(txt)) {
      activeAccountNormalized = '';
      activeAccountRaw = '';
      activeAccountDesc = '';
      activeReportCurrent = 1;
      activeReportTotal = pag?.total || 1;

      parsedPages.push({
        pageNumber,
        accountNormalized: 'NAO-IDENTIFICADA',
        accountRaw: 'Não identificada',
        accountDescription: 'Cabeçalho de extrato com OCR ilegível',
        bankName: 'Banco do Brasil',
        agency: activeAgency,
        period: periodInfo.monthYear,
        pageType: 'EXTRATO_INICIO',
        reportPageCurrent: pag?.current || 1,
        reportPageTotal: pag?.total || 1,
        reportPaginationLabel: pag ? `${pag.current}/${pag.total}` : '1/1',
        isTrailingEmptyContinuation: false,
        hasTransactions: true,
        rawText: txt,
      });
      continue;
    }

    // 4. Continuation page (2/N .. N/N)
    if (activeAccountNormalized) {
      const inferredCur = pag
        ? pag.current
        : Math.min(
            activeReportCurrent + 1,
            Math.max(activeReportTotal, activeReportCurrent + 1)
          );
      const inferredTot = pag
        ? pag.total
        : Math.max(activeReportTotal, inferredCur);
      activeReportCurrent = inferredCur;
      activeReportTotal = inferredTot;

      const hasDateRows =
        /\b\d{2}\/\d{2}\/\d{4}\b/.test(txt) ||
        /Transa[çc][ãa]o\s+efetuada|Resumo\s+do\s+m[êe]s|Rentabilidade|Valor\s+da\s+Cota/i.test(
          txt
        );

      parsedPages.push({
        pageNumber,
        accountNormalized: activeAccountNormalized,
        accountRaw: activeAccountRaw,
        accountDescription: activeAccountDesc,
        bankName: activeBankName,
        agency: activeAgency,
        period: periodInfo.monthYear,
        pageType: 'EXTRATO_CONTINUACAO',
        reportPageCurrent: inferredCur,
        reportPageTotal: inferredTot,
        reportPaginationLabel: `${inferredCur}/${inferredTot}`,
        isTrailingEmptyContinuation: !hasDateRows,
        hasTransactions: hasDateRows,
        rawText: txt,
      });
    } else {
      parsedPages.push({
        pageNumber,
        accountNormalized: 'NAO-IDENTIFICADA',
        accountRaw: 'Não identificada',
        accountDescription: 'Página sem cabeçalho de conta',
        bankName: 'Desconhecido',
        agency: '',
        period: periodInfo.monthYear,
        pageType: 'DESCONHECIDO',
        reportPageCurrent: pag?.current || 1,
        reportPageTotal: pag?.total || 1,
        reportPaginationLabel: pag ? `${pag.current}/${pag.total}` : '1/1',
        isTrailingEmptyContinuation: false,
        hasTransactions: false,
        rawText: txt,
      });
    }
  }

  const accountsMap: Record<string, AccountGroupSummary> = {};
  for (const p of parsedPages) {
    const key = p.accountNormalized;
    if (!accountsMap[key]) {
      accountsMap[key] = {
        accountNormalized: key,
        accountRaw: p.accountRaw,
        description: p.accountDescription,
        bankName: p.bankName,
        agency: p.agency,
        extratoPages: [],
        conciliacaoPages: [],
        allPages: [],
        declaredReportTotal: p.reportPageTotal,
      };
    }
    const group = accountsMap[key];
    if (!group.description && p.accountDescription) {
      group.description = p.accountDescription;
    }
    if (p.pageType === 'CONCILIACAO') {
      group.conciliacaoPages.push(p.pageNumber);
    } else {
      group.extratoPages.push(p.pageNumber);
      if (p.reportPageTotal > group.declaredReportTotal) {
        group.declaredReportTotal = p.reportPageTotal;
      }
    }
    group.allPages.push(p.pageNumber);
  }

  // Detect whether this PDF is an Extrato de Aplicação Financeira ("APL - FMAS") vs Extrato Conta Corrente
  let resolvedCategory: 'EXTRATO' | 'APLICACAO' =
    options?.docCategory || 'EXTRATO';
  if (!options?.docCategory) {
    const lowerName = file.name.toLowerCase();
    if (/\bapl\b|aplicac|aplicaç|investimento/i.test(lowerName)) {
      resolvedCategory = 'APLICACAO';
    } else if (!/corrente|\bcc\b/i.test(lowerName) && totalPages > 0) {
      let investPages = 0;
      let ccPages = 0;
      for (const t of rawPagesText) {
        const compact = t.slice(0, 650).replace(/\s+/g, '');
        if (/Consul[tl]as[-–—•]*[lI1ií]nves[tl]|CA[IÍ1!l][X]A[-–—]*ExtratodeFundos/i.test(compact)) {
          investPages++;
        }
        if (/E[xíi1l]t[ríi1l]?a[tl1I]od[eêéa]Con[tl1I]a|Gov[Cc]on[tl]aCaixa/i.test(compact)) {
          ccPages++;
        }
      }
      if (investPages > 0 && ccPages === 0) {
        resolvedCategory = 'APLICACAO';
      }
    }
  }

  const initialDoc: MonthlyPdfDocument = {
    id: docId,
    fileName: file.name,
    fileSize: file.size,
    docCategory: resolvedCategory,
    detectedMonthYear: periodInfo.monthYear,
    detectedMonthLabel: periodInfo.label,
    sortKey: periodInfo.sortKey,
    totalPages,
    pages: parsedPages,
    accountsMap,
    status: 'ready',
  };

  return reconcileDocumentsAccounts([initialDoc])[0];
}

/**
 * Builds a catalog of all unique accounts across all loaded monthly PDFs (Conta Corrente + Aplicação).
 */
export function buildGlobalAccountCatalog(
  docs: MonthlyPdfDocument[]
): GlobalAccountCatalogItem[] {
  const map = new Map<string, GlobalAccountCatalogItem>();
  const monthsByAccount = new Map<string, Set<string>>();

  for (const doc of docs) {
    if (doc.status !== 'ready') continue;
    const isAplicacao = doc.docCategory === 'APLICACAO';
    for (const group of Object.values(doc.accountsMap)) {
      const key = group.accountNormalized;
      if (
        key === 'CONCILIACAO-GERAL' ||
        key === 'NAO-IDENTIFICADA' ||
        key === 'SEM-CONTA'
      ) {
        continue;
      }
      if (!map.has(key)) {
        map.set(key, {
          accountNormalized: key,
          aliases: [group.accountRaw],
          description: group.description,
          bankName: group.bankName,
          agency: group.agency,
          monthsPresent: 0,
          totalExtratoPages: 0,
          totalAplicacaoPages: 0,
          totalConciliacaoPages: 0,
        });
        monthsByAccount.set(key, new Set<string>());
      }
      const item = map.get(key)!;
      const mSet = monthsByAccount.get(key)!;
      mSet.add(`${doc.sortKey}:${doc.detectedMonthYear}`);

      if (!item.aliases.includes(group.accountRaw)) {
        item.aliases.push(group.accountRaw);
      }
      if (
        (!item.description || item.description === 'Conta Corrente') &&
        group.description &&
        group.description !== 'Conta Corrente'
      ) {
        item.description = group.description;
      }
      if (!item.agency && group.agency) {
        item.agency = group.agency;
      }
      item.monthsPresent = mSet.size;
      if (isAplicacao) {
        item.totalAplicacaoPages += group.extratoPages.length;
      } else {
        item.totalExtratoPages += group.extratoPages.length;
      }
      item.totalConciliacaoPages += group.conciliacaoPages.length;
    }
  }

  return Array.from(map.values()).sort((a, b) => {
    const totalB = b.totalExtratoPages + b.totalAplicacaoPages;
    const totalA = a.totalExtratoPages + a.totalAplicacaoPages;
    if (totalB !== totalA) {
      return totalB - totalA;
    }
    return a.accountNormalized.localeCompare(b.accountNormalized, undefined, {
      numeric: true,
    });
  });
}

/**
 * Renders a specific 1-indexed page of a cached PDFDocumentProxy using a serialized queue and memory cache.
 */
export async function renderPdfPageThumbnail(
  docId: string,
  pageNumber: number,
  scale = 0.65
): Promise<string> {
  const cacheKey = `${docId}:${pageNumber}:${scale}`;
  const cached = thumbnailCache.get(cacheKey);
  if (cached) return cached;

  return enqueueRender(async () => {
    const doubleCheck = thumbnailCache.get(cacheKey);
    if (doubleCheck) return doubleCheck;

    const pdfDoc = pdfProxyMap.get(docId);
    if (!pdfDoc) {
      throw new Error('Documento PDF não encontrado na memória.');
    }

    const page = await pdfDoc.getPage(pageNumber);
    const viewport = page.getViewport({ scale });

    const canvas = document.createElement('canvas');
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    const ctx = canvas.getContext('2d')!;

    await page.render({
      canvasContext: ctx,
      viewport,
    }).promise;

    const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
    page.cleanup();

    // Release canvas backing store immediately
    canvas.width = 1;
    canvas.height = 1;

    if (scale <= 1.0) {
      thumbnailCache.set(cacheKey, dataUrl);
    }
    return dataUrl;
  });
}

/**
 * Losslessly extracts specific 1-indexed pages from a stored document into a new PDF Uint8Array.
 */
export async function extractPagesToPdfBytes(
  docId: string,
  pageNumbersOneIndexed: number[]
): Promise<Uint8Array> {
  const sourceBytes = pdfBinaryMap.get(docId);
  if (!sourceBytes) {
    throw new Error('Bytes do PDF não encontrados.');
  }

  const srcDoc = await PDFDocument.load(sourceBytes, {
    ignoreEncryption: true,
  });
  const outDoc = await PDFDocument.create();

  const zeroIndexed = pageNumbersOneIndexed
    .map((p) => p - 1)
    .filter((p) => p >= 0 && p < srcDoc.getPageCount());

  const copiedPages = await outDoc.copyPages(srcDoc, zeroIndexed);
  for (const page of copiedPages) {
    outDoc.addPage(page);
  }

  return await outDoc.save();
}

/**
 * Generates a clean filename for an extracted monthly account PDF.
 */
export function buildMonthlyOutputFilename(
  doc: MonthlyPdfDocument,
  accountNormalized: string,
  indexInList: number
): string {
  const safeAcc = accountNormalized.replace(/[^0-9A-Za-z\-]/g, '_');
  const prefixType = doc.docCategory === 'APLICACAO' ? 'Aplicacao' : 'Extrato';
  if (doc.sortKey && !doc.sortKey.startsWith('9999')) {
    return `${doc.sortKey}_${prefixType}_Conta_${safeAcc}.pdf`;
  }
  const monthPrefix = String(indexInList + 1).padStart(2, '0');
  const cleanOriginal = doc.fileName
    .replace(/\.pdf$/i, '')
    .replace(/[^0-9A-Za-z_\-]/g, '_');
  return `Mes_${monthPrefix}_${prefixType}_Conta_${safeAcc}_${cleanOriginal}.pdf`;
}

/**
 * Packages multiple monthly extracted PDFs into a single .ZIP file for 1-click download of all 12 months.
 */
export async function buildBatchZipForAccount(
  items: Array<{
    doc: MonthlyPdfDocument;
    selectedPages: number[];
    outputFileName: string;
  }>
): Promise<Blob> {
  const zip = new JSZip();

  for (const item of items) {
    if (item.selectedPages.length === 0) continue;
    const pdfBytes = await extractPagesToPdfBytes(
      item.doc.id,
      item.selectedPages
    );
    zip.file(item.outputFileName, pdfBytes);
    await new Promise((r) => setTimeout(r, 0));
  }

  return await zip.generateAsync({ type: 'blob' });
}

/**
 * Merges all extracted pages across all months into a single consolidated PDF.
 */
export async function buildConsolidatedPdfForAccount(
  items: Array<{
    doc: MonthlyPdfDocument;
    selectedPages: number[];
  }>
): Promise<Uint8Array> {
  const outDoc = await PDFDocument.create();

  for (const item of items) {
    if (item.selectedPages.length === 0) continue;
    const sourceBytes = pdfBinaryMap.get(item.doc.id);
    if (!sourceBytes) continue;

    const srcDoc = await PDFDocument.load(sourceBytes, {
      ignoreEncryption: true,
    });
    const zeroIndexed = item.selectedPages
      .map((p) => p - 1)
      .filter((p) => p >= 0 && p < srcDoc.getPageCount());
    const copied = await outDoc.copyPages(srcDoc, zeroIndexed);
    for (const p of copied) {
      outDoc.addPage(p);
    }
    await new Promise((r) => setTimeout(r, 0));
  }

  return await outDoc.save();
}

/**
 * Packages all 4 types of accounting documents for all 12 months into a structured ZIP archive:
 * 1. 01_Extratos_Conta_<conta>/ (cropped Conta Corrente PDF per month)
 * 2. 02_Extratos_Aplicacao_Conta_<conta>/ (cropped Aplicação Financeira PDF per month)
 * 3. 03_Relacao_Pagamentos_Orcamentarios/ (consolidated budget payment list per month)
 * 4. 04_Relacao_Pagamentos_Extraorcamentarios/ (consolidated extra-budget payment list per month)
 */
export async function buildCompleteYearPackageZip(
  accountNormalized: string,
  year: string,
  monthlyPackages: Array<{
    monthNum: number;
    monthPadded: string;
    monthLabel: string;
    extratoDoc?: MonthlyPdfDocument;
    selectedPages?: number[];
    aplicacaoDoc?: MonthlyPdfDocument;
    selectedAplicacaoPages?: number[];
    relacaoOrcamentaria?: { name: string; url?: string; localPath?: string };
    relacaoExtraorcamentaria?: { name: string; url?: string; localPath?: string };
  }>,
  onProgress?: (msg: string) => void
): Promise<Blob> {
  const zip = new JSZip();
  const safeAcc = accountNormalized.replace(/[^0-9A-Za-z\-]/g, '_');

  const dirExtratos = zip.folder(`01_Extratos_Conta_${safeAcc}`);
  const dirAplicacoes = zip.folder(`02_Extratos_Aplicacao_Conta_${safeAcc}`);
  const dirOrcamentarios = zip.folder('03_Relacao_Pagamentos_Orcamentarios');
  const dirExtraorcamentarios = zip.folder('04_Relacao_Pagamentos_Extraorcamentarios');

  for (const pkg of monthlyPackages) {
    const mes = pkg.monthPadded;

    // 1. Extrato bancário de conta corrente (recortado pela conta)
    if (pkg.extratoDoc && pkg.selectedPages && pkg.selectedPages.length > 0) {
      if (onProgress) onProgress(`Processando extrato CC do Mês ${mes}...`);
      const pdfBytes = await extractPagesToPdfBytes(pkg.extratoDoc.id, pkg.selectedPages);
      const outName = `${year}-${mes}_Extrato_Conta_${safeAcc}.pdf`;
      dirExtratos?.file(outName, pdfBytes);
    }

    // 2. Extrato de aplicação financeira (recortado pela conta)
    if (
      pkg.aplicacaoDoc &&
      pkg.selectedAplicacaoPages &&
      pkg.selectedAplicacaoPages.length > 0
    ) {
      if (onProgress) onProgress(`Processando aplicação financeira do Mês ${mes}...`);
      const pdfBytes = await extractPagesToPdfBytes(
        pkg.aplicacaoDoc.id,
        pkg.selectedAplicacaoPages
      );
      const outName = `${year}-${mes}_Aplicacao_Conta_${safeAcc}.pdf`;
      dirAplicacoes?.file(outName, pdfBytes);
    }

    // 3. Relação Orçamentária
    if (pkg.relacaoOrcamentaria) {
      if (onProgress) onProgress(`Incluindo Relação Orçamentária do Mês ${mes}...`);
      try {
        let buf: ArrayBuffer | null = null;
        if (pkg.relacaoOrcamentaria.url) {
          const res = await fetch(pkg.relacaoOrcamentaria.url);
          if (res.ok) buf = await res.arrayBuffer();
        } else if (pkg.relacaoOrcamentaria.localPath) {
          const res = await fetch(`/api/tcm/serve-local-pdf?filePath=${encodeURIComponent(pkg.relacaoOrcamentaria.localPath)}`);
          if (res.ok) buf = await res.arrayBuffer();
        }
        if (buf) {
          const outName = `${year}-${mes}_Relacao_Pagamentos_Orcamentarios.pdf`;
          dirOrcamentarios?.file(outName, buf);
        }
      } catch (e) {
        console.warn('Erro ao embutir relacao orcamentaria no zip:', e);
      }
    }

    // 3. Relação Extraorçamentária
    if (pkg.relacaoExtraorcamentaria) {
      if (onProgress) onProgress(`Incluindo Relação Extraorçamentária do Mês ${mes}...`);
      try {
        let buf: ArrayBuffer | null = null;
        if (pkg.relacaoExtraorcamentaria.url) {
          const res = await fetch(pkg.relacaoExtraorcamentaria.url);
          if (res.ok) buf = await res.arrayBuffer();
        } else if (pkg.relacaoExtraorcamentaria.localPath) {
          const res = await fetch(`/api/tcm/serve-local-pdf?filePath=${encodeURIComponent(pkg.relacaoExtraorcamentaria.localPath)}`);
          if (res.ok) buf = await res.arrayBuffer();
        }
        if (buf) {
          const outName = `${year}-${mes}_Relacao_Pagamentos_Extraorcamentarios.pdf`;
          dirExtraorcamentarios?.file(outName, buf);
        }
      } catch (e) {
        console.warn('Erro ao embutir relacao extraorcamentaria no zip:', e);
      }
    }

    await new Promise((r) => setTimeout(r, 0));
  }

  if (onProgress) onProgress('Compactando arquivo final (.ZIP)...');
  return await zip.generateAsync({ type: 'blob' });
}

