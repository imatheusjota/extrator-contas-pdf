import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Upload,
  FileText,
  Search,
  Download,
  FolderArchive,
  CheckCircle2,
  Trash2,
  Layers,
  Filter,
  Sparkles,
  ExternalLink,
  AlertCircle,
  Eye,
  Plus,
  Globe,
  RefreshCw,
  FolderOpen,
  ArrowRight,
  ShieldCheck,
  FileSpreadsheet,
} from 'lucide-react';
import {
  AuxiliaryDocumentRef,
  GlobalAccountCatalogItem,
  MonthAccountingPackage,
  MonthlyPdfDocument,
  ParsedPageInfo,
} from './types';
import {
  buildBatchZipForAccount,
  buildCompleteYearPackageZip,
  buildConsolidatedPdfForAccount,
  buildGlobalAccountCatalog,
  buildMonthlyOutputFilename,
  clearAllDocumentsFromMemory,
  extractPagesToPdfBytes,
  mergePdfParts,
  normalizeAccountNumber,
  parseMonthlyPdfFile,
  reconcileDocumentsAccounts,
  removeDocumentFromMemory,
} from './utils/pdfEngine';
import { PageThumbnailCard } from './components/PageThumbnailCard';
import { PageZoomModal } from './components/PageZoomModal';
import type { MonthSearchResult, TcmDocItem } from './server/etcmClient';

const MONTH_NAMES_FULL = [
  'Janeiro',
  'Fevereiro',
  'Março',
  'Abril',
  'Maio',
  'Junho',
  'Julho',
  'Agosto',
  'Setembro',
  'Outubro',
  'Novembro',
  'Dezembro',
];

export function App() {
  const [documents, setDocuments] = useState<MonthlyPdfDocument[]>([]);
  const [isParsing, setIsParsing] = useState<boolean>(false);
  const [parsingProgress, setParsingProgress] = useState<string>('');
  const [selectedAccount, setSelectedAccount] = useState<string>('');
  const [accountSearchQuery, setAccountSearchQuery] = useState<string>('');

  // e-TCM Crawling Parameters
  const [tcmMunicipio, setTcmMunicipio] = useState<string>('Monte Santo');
  const [tcmUnidade, setTcmUnidade] = useState<string>('FMAS');
  const [tcmAno, setTcmAno] = useState<string>('2024');
  const [tcmMunicipiosList, setTcmMunicipiosList] = useState<string[]>([
    'Feira de Santana',
    'Monte Santo',
    'Santaluz',
  ]);
  const [tcmAnosList, setTcmAnosList] = useState<string[]>([
    '2026', '2025', '2024', '2023', '2022', '2021', '2020', '2019', '2018', '2017', '2016', '2015', '2014', '2013', '2012',
  ]);
  const [isTcmLoading, setIsTcmLoading] = useState<boolean>(false);
  const [tcmStatusMessage, setTcmStatusMessage] = useState<string>('');

  useEffect(() => {
    let cancelled = false;
    fetch('/api/tcm/options')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { municipios?: string[]; anos?: string[] } | null) => {
        if (cancelled || !data) return;
        if (Array.isArray(data.municipios) && data.municipios.length > 0) {
          setTcmMunicipiosList(data.municipios);
          const match = data.municipios.find(
            (m) => m.toLowerCase() === tcmMunicipio.toLowerCase()
          );
          if (match && match !== tcmMunicipio) {
            setTcmMunicipio(match);
          }
        }
        if (Array.isArray(data.anos) && data.anos.length > 0) {
          setTcmAnosList(data.anos);
          if (!data.anos.includes(tcmAno)) {
            setTcmAno(data.anos[0]);
          }
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  // Auxiliary documents (Relações Orçamentária e Extraorçamentária) indexed by month padded ("01" to "12")
  const [auxiliaryDocs, setAuxiliaryDocs] = useState<
    Record<
      string,
      {
        relacaoOrcamentaria?: AuxiliaryDocumentRef;
        relacaoExtraorcamentaria?: AuxiliaryDocumentRef;
      }
    >
  >({});

  // Extraction rules
  const [includeConciliacao, setIncludeConciliacao] = useState<boolean>(true);
  const [includeTrailingBlank, setIncludeTrailingBlank] = useState<boolean>(true);

  // Manual page overrides per document ID: Record<docId, Record<pageNumber, boolean>>
  const [manualOverrides, setManualOverrides] = useState<
    Record<string, Record<number, boolean>>
  >({});

  // Show all pages toggle per document ID
  const [showAllPagesForDoc, setShowAllPagesForDoc] = useState<
    Record<string, boolean>
  >({});

  // Zoom modal state
  const [zoomState, setZoomState] = useState<{
    docId: string;
    fileName: string;
    pageInfo: ParsedPageInfo;
    imageUrl: string;
  } | null>(null);

  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [dragActive, setDragActive] = useState<boolean>(false);
  const [activeMonthNum, setActiveMonthNum] = useState<number>(1);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Sort documents chronologically by detected month/year
  const sortedDocuments = useMemo(() => {
    return [...documents].sort((a, b) => a.sortKey.localeCompare(b.sortKey));
  }, [documents]);

  // Build global catalog of all accounts found across the uploaded monthly PDFs
  const accountCatalog: GlobalAccountCatalogItem[] = useMemo(() => {
    return buildGlobalAccountCatalog(sortedDocuments);
  }, [sortedDocuments]);

  // Filter catalog by search query
  const filteredCatalog = useMemo(() => {
    if (!accountSearchQuery.trim()) return accountCatalog;
    const q = accountSearchQuery.trim().toLowerCase();
    const normQ = normalizeAccountNumber(q).toLowerCase();
    return accountCatalog.filter(
      (item) =>
        item.accountNormalized.toLowerCase().includes(q) ||
        (normQ && item.accountNormalized.toLowerCase().includes(normQ)) ||
        item.description.toLowerCase().includes(q) ||
        item.aliases.some((a) => a.toLowerCase().includes(q))
    );
  }, [accountCatalog, accountSearchQuery]);

  // Active target account (normalized)
  const activeAccountNormalized = useMemo(() => {
    if (selectedAccount) return selectedAccount;
    if (accountSearchQuery.trim()) {
      const exactOrFirst = filteredCatalog[0];
      if (exactOrFirst) return exactOrFirst.accountNormalized;
      return normalizeAccountNumber(accountSearchQuery.trim());
    }
    return accountCatalog[0]?.accountNormalized || '14373-1';
  }, [selectedAccount, accountSearchQuery, filteredCatalog, accountCatalog]);

  const activeAccountMeta = useMemo(() => {
    return accountCatalog.find(
      (c) => c.accountNormalized === activeAccountNormalized
    );
  }, [accountCatalog, activeAccountNormalized]);

  // Handle adding PDF files incrementally so UI stays fluid
  const handleFilesSelected = async (fileList: FileList | File[]) => {
    const pdfFiles = Array.from(fileList).filter(
      (f) =>
        f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf')
    );
    if (pdfFiles.length === 0) return;

    setIsParsing(true);
    const newlyParsed: MonthlyPdfDocument[] = [];

    for (let i = 0; i < pdfFiles.length; i++) {
      const f = pdfFiles[i];
      try {
        const parsed = await parseMonthlyPdfFile(f, (curPage, totPages) => {
          setParsingProgress(
            `Arquivo ${i + 1}/${pdfFiles.length} (${f.name}) — Lendo página ${curPage} de ${totPages}...`
          );
        });
        newlyParsed.push(parsed);
        await new Promise((r) => setTimeout(r, 15));
      } catch (err: unknown) {
        console.error('Erro ao processar PDF:', f.name, err);
      }
    }

    setDocuments((prev) => reconcileDocumentsAccounts([...prev, ...newlyParsed]));

    if (!selectedAccount && newlyParsed.length > 0) {
      const catalog = buildGlobalAccountCatalog(newlyParsed);
      const preferred =
        catalog.find((c) => c.accountNormalized === '14373-1') || catalog[0];
      if (preferred) {
        setSelectedAccount(preferred.accountNormalized);
      }
    }

    setIsParsing(false);
    setParsingProgress('');
  };

  // Sync files from local Downloads folder automatically
  const handleSyncLocalInventory = async () => {
    setIsTcmLoading(true);
    setTcmStatusMessage('Lendo inventário de arquivos locais na pasta Downloads...');

    try {
      const res = await fetch('/api/tcm/local-inventory');
      if (!res.ok) throw new Error('Não foi possível consultar o inventário local.');
      const data = await res.json();
      const files: Array<{ name: string; path: string; size: number; tipo: string }> =
        data.files || [];

      setTcmStatusMessage(`Encontrados ${files.length} arquivos contábeis locais. Indexando...`);

      const extratosToFetch: typeof files = [];
      const newAuxMap = { ...auxiliaryDocs };

      // Helper to deduce month from file name (e.g. "11_24", "MARÇO", "NOV", "[3]")
      const parseMonthFromName = (name: string): string => {
        const m1 = name.match(/0*(\d{1,2})_\d{2}/);
        if (m1) return m1[1].padStart(2, '0');
        const m2 = name.match(/\[0*(\d{1,2})\]/);
        if (m2) return m2[1].padStart(2, '0');
        const lower = name.toLowerCase();
        if (lower.includes('mar') || lower.includes('março')) return '03';
        if (lower.includes('abr') || lower.includes('abril')) return '04';
        if (lower.includes('mai') || lower.includes('maio')) return '05';
        if (lower.includes('jun') || lower.includes('junho')) return '06';
        if (lower.includes('jul') || lower.includes('julho')) return '07';
        if (lower.includes('ago') || lower.includes('agosto')) return '08';
        if (lower.includes('set') || lower.includes('setembro')) return '09';
        if (lower.includes('out') || lower.includes('outubro')) return '10';
        if (lower.includes('nov') || lower.includes('novembro')) return '11';
        if (lower.includes('dez') || lower.includes('dezembro')) return '12';
        return '01';
      };

      for (const f of files) {
        const mesPadded = parseMonthFromName(f.name);
        if (!newAuxMap[mesPadded]) newAuxMap[mesPadded] = {};

        if (f.tipo === 'RELACAO_ORCAMENTARIA') {
          newAuxMap[mesPadded].relacaoOrcamentaria = {
            name: f.name,
            localPath: f.path,
            size: f.size,
          };
        } else if (f.tipo === 'RELACAO_EXTRAORCAMENTARIA') {
          newAuxMap[mesPadded].relacaoExtraorcamentaria = {
            name: f.name,
            localPath: f.path,
            size: f.size,
          };
        } else if (f.tipo === 'EXTRATO' || f.tipo === 'APLICACAO') {
          // Check if not already in documents list
          const already = documents.some((d) => d.fileName === f.name);
          if (!already) {
            extratosToFetch.push(f);
          }
        }
      }

      setAuxiliaryDocs(newAuxMap);

      // Ingest the local extrato / aplicação PDFs
      if (extratosToFetch.length > 0) {
        const newlyParsed: MonthlyPdfDocument[] = [];
        for (let i = 0; i < extratosToFetch.length; i++) {
          const ef = extratosToFetch[i];
          setTcmStatusMessage(
            `Carregando documento local ${i + 1}/${extratosToFetch.length}: ${ef.name}...`
          );
          const pdfRes = await fetch(
            `/api/tcm/serve-local-pdf?filePath=${encodeURIComponent(ef.path)}`
          );
          if (!pdfRes.ok) continue;
          const blob = await pdfRes.blob();
          const fileObj = new File([blob], ef.name, { type: 'application/pdf' });
          const parsed = await parseMonthlyPdfFile(fileObj, undefined, {
            docCategory: ef.tipo === 'APLICACAO' ? 'APLICACAO' : 'EXTRATO',
          });
          newlyParsed.push(parsed);
        }
        setDocuments((prev) => reconcileDocumentsAccounts([...prev, ...newlyParsed]));
      }

      setTcmStatusMessage(
        `✓ Sincronização concluída! Arquivos de despesas e extratos vinculados aos meses.`
      );
    } catch (err: any) {
      console.error(err);
      setTcmStatusMessage(`Erro: ${err.message || 'Falha ao sincronizar'}`);
    } finally {
      setIsTcmLoading(false);
    }
  };

  // Crawl online e-TCM for a specific month or all 12 months
  const handleCrawlEtcm = async (singleMonth?: number) => {
    setIsTcmLoading(true);
    const monthsToProcess = singleMonth
      ? [singleMonth]
      : Array.from({ length: 12 }, (_, i) => i + 1);

    const failures: string[] = [];
    const post = async <T,>(route: string, body: object): Promise<T> => {
      const res = await fetch('/api/tcm/' + route, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(data?.error || 'Falha na comunicação com o e-TCM (HTTP ' + res.status + ').');
      }
      return res.json();
    };

    const reportFailure = (context: string, error: unknown) => {
      console.error(context, error);
      failures.push(context + ': ' + (error instanceof Error ? error.message : 'Falha de comunicação.'));
    };

    try {
      const newAuxMap = { ...auxiliaryDocs };
      for (const m of monthsToProcess) {
        const mesPadded = String(m).padStart(2, '0');
        const period = mesPadded + '/' + tcmAno;
        const query = { municipio: tcmMunicipio, mes: mesPadded, ano: tcmAno, unidade: tcmUnidade };
        setTcmStatusMessage('Consultando e-TCM: ' + tcmMunicipio + ' (' + tcmUnidade + ') - ' + period + '...');

        let searchData: MonthSearchResult;
        try {
          searchData = await post<MonthSearchResult>('search-month', query);
        } catch (error) {
          reportFailure('Consulta de ' + period, error);
          continue;
        }

        const download = async (doc: TcmDocItem) => {
          setTcmStatusMessage('Baixando ' + doc.name + ' (' + period + ')...');
          return post<{ relativePath: string; size: number }>('download-doc', {
            ...query, formId: doc.formId, tipo: doc.tipo, fileName: doc.name, first: doc.first,
          });
        };

        const downloadAndParseAccountPdf = async (
          mainDoc: TcmDocItem,
          partsList: TcmDocItem[] | undefined,
          docCategory: 'EXTRATO' | 'APLICACAO',
          combinedFallbackName: string
        ) => {
          try {
            const statements = partsList?.length ? partsList : [mainDoc];
            const blobs: Blob[] = [];
            for (const part of statements) {
              const downloaded = await download(part);
              const response = await fetch(downloaded.relativePath);
              if (!response.ok) {
                const data = await response.json().catch(() => null);
                throw new Error(data?.error || 'Falha ao ler ' + part.name + ' (HTTP ' + response.status + ').');
              }
              if (response.headers.get('content-type')?.split(';')[0] !== 'application/pdf') {
                throw new Error('O servidor não entregou o PDF ' + part.name + '.');
              }
              blobs.push(await response.blob());
            }
            const combined = statements.length > 1;
            const name = combined ? combinedFallbackName : mainDoc.name;
            const prefixTag = docCategory === 'APLICACAO' ? 'APL' : 'EXT';
            const uniqueMonthFileName = `[${mesPadded}-${tcmAno}][${prefixTag}] ${name}`;
            const pdf = combined ? await mergePdfParts(blobs) : blobs[0];
            const fileObj = new File([pdf], uniqueMonthFileName, { type: 'application/pdf' });
            const parsed = await parseMonthlyPdfFile(fileObj, undefined, {
              forcedMonthYear: period,
              docCategory,
            });
            setDocuments((prev) =>
              reconcileDocumentsAccounts([
                ...prev.filter(
                  (d) =>
                    !(
                      (d.docCategory ?? 'EXTRATO') === docCategory &&
                      (d.fileName === uniqueMonthFileName || d.detectedMonthYear === period)
                    )
                ),
                parsed,
              ])
            );
          } catch (error) {
            reportFailure(period + ' - ' + mainDoc.name, error);
          }
        };

        if (searchData.extrato) {
          await downloadAndParseAccountPdf(
            searchData.extrato,
            searchData.extratoParts,
            'EXTRATO',
            'Extratos Bancários.pdf'
          );
        }

        if (searchData.aplicacao) {
          await downloadAndParseAccountPdf(
            searchData.aplicacao,
            searchData.aplicacaoParts,
            'APLICACAO',
            'Extratos Aplicação Financeira.pdf'
          );
        }

        const monthlyAux = { ...newAuxMap[mesPadded] };
        for (const key of ['relacaoOrcamentaria', 'relacaoExtraorcamentaria'] as const) {
          const doc = searchData[key];
          if (!doc) continue;
          try {
            const downloaded = await download(doc);
            monthlyAux[key] = { name: doc.name, url: downloaded.relativePath, size: downloaded.size };
          } catch (error) {
            reportFailure(period + ' - ' + doc.name, error);
          }
        }
        newAuxMap[mesPadded] = monthlyAux;
        setAuxiliaryDocs({ ...newAuxMap });
        await new Promise((resolve) => setTimeout(resolve, 200));
      }

      setTcmStatusMessage(failures.length
        ? 'Coleta e-TCM encerrada com ' + failures.length + ' falha(s). ' + failures[0]
        : '✓ Coleta e-TCM finalizada com sucesso!');
    } finally {
      setIsTcmLoading(false);
    }
  };

  // Compute which pages are selected for a given document and the active account
  const getSelectedPagesForDoc = (doc: MonthlyPdfDocument): number[] => {
    if (!activeAccountNormalized) return [];
    const docOverrides = manualOverrides[doc.id] || {};

    const result: number[] = [];
    for (const p of doc.pages) {
      if (docOverrides[p.pageNumber] !== undefined) {
        if (docOverrides[p.pageNumber]) {
          result.push(p.pageNumber);
        }
        continue;
      }

      if (p.accountNormalized !== activeAccountNormalized) continue;
      if (p.pageType === 'CONCILIACAO' && !includeConciliacao) continue;
      if (p.isTrailingEmptyContinuation && !includeTrailingBlank) continue;

      result.push(p.pageNumber);
    }

    return result.sort((a, b) => a - b);
  };

  const handleTogglePageSelection = (
    doc: MonthlyPdfDocument,
    pageNumber: number
  ) => {
    const currentlySelected = getSelectedPagesForDoc(doc).includes(pageNumber);
    setManualOverrides((prev) => ({
      ...prev,
      [doc.id]: {
        ...(prev[doc.id] || {}),
        [pageNumber]: !currentlySelected,
      },
    }));
  };

  const handleRemoveDocument = (docId: string) => {
    removeDocumentFromMemory(docId);
    setDocuments((prev) => prev.filter((d) => d.id !== docId));
  };

  const handleClearAll = () => {
    clearAllDocumentsFromMemory();
    setDocuments([]);
    setAuxiliaryDocs({});
    setManualOverrides({});
    setShowAllPagesForDoc({});
  };

  // Download a single month's cropped PDF
  const handleDownloadSingleMonthPdf = async (
    doc: MonthlyPdfDocument,
    indexInList: number
  ) => {
    const selectedPages = getSelectedPagesForDoc(doc);
    if (selectedPages.length === 0) return;

    const pdfBytes = await extractPagesToPdfBytes(doc.id, selectedPages);
    const blob = new Blob([pdfBytes], { type: 'application/pdf' });
    const url = URL.createObjectURL(blob);
    const outName = buildMonthlyOutputFilename(
      doc,
      activeAccountNormalized,
      indexInList
    );

    const a = document.createElement('a');
    a.href = url;
    a.download = outName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  };

  // Preview a single month's cropped PDF in a new browser tab
  const handlePreviewSingleMonthPdf = async (doc: MonthlyPdfDocument) => {
    const selectedPages = getSelectedPagesForDoc(doc);
    if (selectedPages.length === 0) return;

    const pdfBytes = await extractPagesToPdfBytes(doc.id, selectedPages);
    const blob = new Blob([pdfBytes], { type: 'application/pdf' });
    const url = URL.createObjectURL(blob);
    window.open(url, '_blank');
  };

  // Download all 12 monthly Conta Corrente PDFs of the selected account in a .ZIP
  const handleDownloadAllExtratosAsZip = async () => {
    if (!activeAccountNormalized) return;
    setIsExporting(true);
    try {
      const ccDocs = sortedDocuments.filter(
        (d) => (d.docCategory ?? 'EXTRATO') === 'EXTRATO'
      );
      const items = ccDocs
        .map((doc, idx) => ({
          doc,
          selectedPages: getSelectedPagesForDoc(doc),
          outputFileName: buildMonthlyOutputFilename(
            doc,
            activeAccountNormalized,
            idx
          ),
        }))
        .filter((item) => item.selectedPages.length > 0);

      if (items.length === 0) return;

      const zipBlob = await buildBatchZipForAccount(items);
      const url = URL.createObjectURL(zipBlob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Extratos_CC_${items.length}_Meses_Conta_${activeAccountNormalized}.zip`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } finally {
      setIsExporting(false);
    }
  };

  // Download all 12 monthly Aplicação Financeira PDFs of the selected account in a .ZIP
  const handleDownloadAllAplicacoesAsZip = async () => {
    if (!activeAccountNormalized) return;
    setIsExporting(true);
    try {
      const aplDocs = sortedDocuments.filter(
        (d) => d.docCategory === 'APLICACAO'
      );
      const items = aplDocs
        .map((doc, idx) => ({
          doc,
          selectedPages: getSelectedPagesForDoc(doc),
          outputFileName: buildMonthlyOutputFilename(
            doc,
            activeAccountNormalized,
            idx
          ),
        }))
        .filter((item) => item.selectedPages.length > 0);

      if (items.length === 0) return;

      const zipBlob = await buildBatchZipForAccount(items);
      const url = URL.createObjectURL(zipBlob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Extratos_Aplicacao_${items.length}_Meses_Conta_${activeAccountNormalized}.zip`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } finally {
      setIsExporting(false);
    }
  };

  // Download Complete 4-in-1 Year Package (.ZIP with 4 organized folders)
  const handleDownloadCompleteYearPackage = async () => {
    if (!activeAccountNormalized) return;
    setIsExporting(true);
    try {
      const packagesPayload = Array.from({ length: 12 }, (_, i) => {
        const m = i + 1;
        const mPad = String(m).padStart(2, '0');
        const docForMonth = sortedDocuments.find(
          (d) =>
            (d.docCategory ?? 'EXTRATO') === 'EXTRATO' &&
            (d.sortKey.endsWith(`-${mPad}`) ||
              d.detectedMonthYear.startsWith(`${mPad}/`))
        );
        const aplDocForMonth = sortedDocuments.find(
          (d) =>
            d.docCategory === 'APLICACAO' &&
            (d.sortKey.endsWith(`-${mPad}`) ||
              d.detectedMonthYear.startsWith(`${mPad}/`))
        );
        const aux = auxiliaryDocs[mPad] || {};
        return {
          monthNum: m,
          monthPadded: mPad,
          monthLabel: `${MONTH_NAMES_FULL[i]} / ${tcmAno}`,
          extratoDoc: docForMonth,
          selectedPages: docForMonth ? getSelectedPagesForDoc(docForMonth) : [],
          aplicacaoDoc: aplDocForMonth,
          selectedAplicacaoPages: aplDocForMonth
            ? getSelectedPagesForDoc(aplDocForMonth)
            : [],
          relacaoOrcamentaria: aux.relacaoOrcamentaria,
          relacaoExtraorcamentaria: aux.relacaoExtraorcamentaria,
        };
      });

      const zipBlob = await buildCompleteYearPackageZip(
        activeAccountNormalized,
        tcmAno,
        packagesPayload,
        (msg) => setTcmStatusMessage(msg)
      );

      const url = URL.createObjectURL(zipBlob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Prestacao_Contas_${tcmAno}_Conta_${activeAccountNormalized}_Completo.zip`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      setTcmStatusMessage('✓ Pacote completo anual (4 pastas) baixado com sucesso!');
    } finally {
      setIsExporting(false);
    }
  };

  // Preview an auxiliary document
  const handleOpenAuxiliaryDoc = (docRef?: AuxiliaryDocumentRef) => {
    if (!docRef) return;
    if (docRef.url) {
      window.open(docRef.url, '_blank');
    } else if (docRef.localPath) {
      window.open(
        `/api/tcm/serve-local-pdf?filePath=${encodeURIComponent(docRef.localPath)}`,
        '_blank'
      );
    }
  };

  // Matrix of 12 months for the active exercise year
  const monthlyGridData: MonthAccountingPackage[] = useMemo(() => {
    return Array.from({ length: 12 }, (_, i) => {
      const monthNum = i + 1;
      const monthPadded = String(monthNum).padStart(2, '0');
      const docForMonth = sortedDocuments.find(
        (d) =>
          (d.docCategory ?? 'EXTRATO') === 'EXTRATO' &&
          (d.sortKey.endsWith(`-${monthPadded}`) ||
            d.detectedMonthYear.startsWith(`${monthPadded}/`))
      );
      const aplDocForMonth = sortedDocuments.find(
        (d) =>
          d.docCategory === 'APLICACAO' &&
          (d.sortKey.endsWith(`-${monthPadded}`) ||
            d.detectedMonthYear.startsWith(`${monthPadded}/`))
      );
      const aux = auxiliaryDocs[monthPadded] || {};
      const hasExtrato =
        !!docForMonth && getSelectedPagesForDoc(docForMonth).length > 0;
      const hasAplicacao =
        !!aplDocForMonth && getSelectedPagesForDoc(aplDocForMonth).length > 0;
      const hasOrc = !!aux.relacaoOrcamentaria;
      const hasExtra = !!aux.relacaoExtraorcamentaria;

      let status: 'empty' | 'partial' | 'complete' = 'empty';
      if (hasExtrato && hasOrc && hasExtra && (hasAplicacao || !aplDocForMonth)) {
        status = hasAplicacao ? 'complete' : 'partial';
        if (hasExtrato && hasOrc && hasExtra && !sortedDocuments.some((d) => d.docCategory === 'APLICACAO')) {
          status = 'complete';
        }
      } else if (hasExtrato || hasAplicacao || hasOrc || hasExtra) {
        status = 'partial';
      }

      return {
        monthNum,
        monthPadded,
        monthLabel: `${MONTH_NAMES_FULL[i]} / ${tcmAno}`,
        year: tcmAno,
        extratoDoc: docForMonth,
        aplicacaoDoc: aplDocForMonth,
        relacaoOrcamentaria: aux.relacaoOrcamentaria,
        relacaoExtraorcamentaria: aux.relacaoExtraorcamentaria,
        status,
      };
    });
  }, [sortedDocuments, auxiliaryDocs, tcmAno, activeAccountNormalized, manualOverrides, includeConciliacao, includeTrailingBlank]);

  const packageCounts = useMemo(() => {
    let extratoCount = 0;
    let aplicacaoCount = 0;
    let orcCount = 0;
    let extraCount = 0;
    for (const p of monthlyGridData) {
      if (p.extratoDoc && getSelectedPagesForDoc(p.extratoDoc).length > 0)
        extratoCount++;
      if (p.aplicacaoDoc && getSelectedPagesForDoc(p.aplicacaoDoc).length > 0)
        aplicacaoCount++;
      if (p.relacaoOrcamentaria) orcCount++;
      if (p.relacaoExtraorcamentaria) extraCount++;
    }
    return { extratoCount, aplicacaoCount, orcCount, extraCount };
  }, [monthlyGridData]);

  const activeIdx = Math.max(0, Math.min(11, activeMonthNum - 1));
  const pkg = monthlyGridData[activeIdx];
  const doc = pkg?.extratoDoc;
  const aplDoc = pkg?.aplicacaoDoc;
  const selectedPageNums = doc ? getSelectedPagesForDoc(doc) : [];
  const selectedAplPageNums = aplDoc ? getSelectedPagesForDoc(aplDoc) : [];
  const showAll = doc ? !!showAllPagesForDoc[doc.id] : false;
  const showAllApl = aplDoc ? !!showAllPagesForDoc[aplDoc.id] : false;

  const pagesToDisplay = doc
    ? showAll
      ? doc.pages
      : doc.pages.filter((p) => selectedPageNums.includes(p.pageNumber))
    : [];

  const aplPagesToDisplay = aplDoc
    ? showAllApl
      ? aplDoc.pages
      : aplDoc.pages.filter((p) => selectedAplPageNums.includes(p.pageNumber))
    : [];

  const totalDocsReady =
    packageCounts.extratoCount +
    packageCounts.aplicacaoCount +
    packageCounts.orcCount +
    packageCounts.extraCount;

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-brand">
          <span className="seal-mark" aria-hidden="true" />
          <h1 className="brand-heading">Extrator Contábil e-TCM</h1>
          <span className="brand-context mono">
            {tcmUnidade} · {activeAccountNormalized || 'Sem conta'}
          </span>
        </div>

        <div className="topbar-controls">
          <div className="ctrl-group ctrl-municipio">
            <label htmlFor="tcm-mun">Município</label>
            <select
              id="tcm-mun"
              value={tcmMunicipio}
              onChange={(e) => setTcmMunicipio(e.target.value)}
            >
              {!tcmMunicipiosList.includes(tcmMunicipio) && tcmMunicipio && (
                <option value={tcmMunicipio}>{tcmMunicipio}</option>
              )}
              {tcmMunicipiosList.map((mun) => (
                <option key={mun} value={mun}>
                  {mun}
                </option>
              ))}
            </select>
          </div>

          <div className="ctrl-group">
            <label htmlFor="tcm-uni">Unidade</label>
            <select
              id="tcm-uni"
              value={tcmUnidade}
              onChange={(e) => setTcmUnidade(e.target.value)}
            >
              <option value="FMAS">FMAS</option>
              <option value="Prefeitura">Prefeitura</option>
              <option value="FMS">FMS</option>
            </select>
          </div>

          <div className="ctrl-group">
            <label htmlFor="tcm-ano">Ano</label>
            <select
              id="tcm-ano"
              className="mono"
              value={tcmAno}
              onChange={(e) => setTcmAno(e.target.value)}
            >
              {tcmAnosList.map((ano) => (
                <option key={ano} value={ano}>
                  {ano}
                </option>
              ))}
            </select>
          </div>

          <div className="ctrl-group ctrl-account">
            <label htmlFor="tcm-conta">Conta</label>
            <input
              id="tcm-conta"
              type="text"
              value={selectedAccount}
              onChange={(e) => setSelectedAccount(e.target.value)}
              placeholder="35829-0"
            />
          </div>

          <button
            type="button"
            className="btn-primary"
            onClick={() => handleCrawlEtcm()}
            disabled={isTcmLoading || isParsing}
          >
            {isTcmLoading ? (
              <>
                <span className="spinner-ring" />
                Buscando...
              </>
            ) : (
              <>
                <Globe size={15} />
                Baixar 12 Meses
              </>
            )}
          </button>

          <button
            type="button"
            className="btn-secondary"
            onClick={handleDownloadCompleteYearPackage}
            disabled={isExporting || totalDocsReady === 0}
            title="Baixar pacote anual completo dividido em 4 pastas (.ZIP)"
          >
            <FolderArchive size={15} />
            Exportar ZIP
          </button>

          <button
            type="button"
            className="btn-secondary"
            onClick={handleSyncLocalInventory}
            disabled={isTcmLoading || isParsing}
            title="Detectar PDFs já baixados na pasta Downloads"
          >
            <RefreshCw size={14} />
            Downloads
          </button>

          <button
            type="button"
            className="btn-secondary"
            onClick={() => fileInputRef.current?.click()}
            disabled={isParsing || isTcmLoading}
          >
            <Plus size={15} />
            PDFs
          </button>

          {documents.length > 0 && (
            <button
              type="button"
              className="btn-icon-remove"
              onClick={handleClearAll}
              title="Limpar todos os documentos carregados"
            >
              <Trash2 size={15} />
            </button>
          )}

          <input
            ref={fileInputRef}
            type="file"
            accept="application/pdf,.pdf"
            multiple
            style={{ display: 'none' }}
            onChange={(e) => {
              if (e.target.files) {
                handleFilesSelected(e.target.files);
                e.target.value = '';
              }
            }}
          />
        </div>
      </header>

      {(tcmStatusMessage || isParsing) && (
        <div className="status-banner" role="status">
          {isParsing || isTcmLoading ? (
            <span className="spinner-ring" />
          ) : (
            <CheckCircle2 size={15} />
          )}
          <span>{isParsing ? parsingProgress : tcmStatusMessage}</span>
        </div>
      )}

      <div className="workbench-shell">
        <aside className="master-rail">
          <section className="rail-section">
            <h2 className="rail-heading">
              <span>Competências {tcmAno}</span>
              <span className="mono">{packageCounts.extratoCount}/12</span>
            </h2>
            <nav className="month-nav-list" aria-label="Competências mensais">
              {monthlyGridData.map((m) => {
                const ccOk =
                  !!m.extratoDoc &&
                  getSelectedPagesForDoc(m.extratoDoc).length > 0;
                const ccErr = !!m.extratoDoc && !ccOk;
                const aplOk =
                  !!m.aplicacaoDoc &&
                  getSelectedPagesForDoc(m.aplicacaoDoc).length > 0;
                const aplErr = !!m.aplicacaoDoc && !aplOk;
                const orcOk = !!m.relacaoOrcamentaria;
                const extraOk = !!m.relacaoExtraorcamentaria;
                const readyCount =
                  (ccOk ? 1 : 0) +
                  (aplOk ? 1 : 0) +
                  (orcOk ? 1 : 0) +
                  (extraOk ? 1 : 0);

                return (
                  <button
                    key={m.monthPadded}
                    type="button"
                    className={`month-nav-btn ${
                      activeMonthNum === m.monthNum ? 'active' : ''
                    }`}
                    onClick={() => setActiveMonthNum(m.monthNum)}
                  >
                    <span>
                      <span className="mono">{m.monthPadded}</span> ·{' '}
                      {MONTH_NAMES_FULL[m.monthNum - 1]}
                    </span>
                    <span className="month-nav-meta">
                      <span className="month-count-tag mono">
                        {readyCount}/4
                      </span>
                      <span className="status-dots" aria-hidden="true">
                        <i
                          className={`s-dot ${
                            ccOk ? 'ok' : ccErr ? 'err' : 'warn'
                          }`}
                          title="Extrato CC"
                        />
                        <i
                          className={`s-dot ${
                            aplOk ? 'ok' : aplErr ? 'err' : 'warn'
                          }`}
                          title="Aplicação APL"
                        />
                        <i
                          className={`s-dot ${orcOk ? 'ok' : 'warn'}`}
                          title="Relação Orçamentária"
                        />
                        <i
                          className={`s-dot ${extraOk ? 'ok' : 'warn'}`}
                          title="Relação Extraorçamentária"
                        />
                      </span>
                    </span>
                  </button>
                );
              })}
            </nav>
          </section>

          <section className="rail-section">
            <h2 className="rail-heading">
              <span>Catálogo de Contas</span>
              <span className="mono">{filteredCatalog.length}</span>
            </h2>
            <div className="search-box">
              <Search size={14} />
              <input
                type="text"
                placeholder="Filtrar conta (ex: 35829-0)..."
                value={accountSearchQuery}
                onChange={(e) => {
                  setAccountSearchQuery(e.target.value);
                  const norm = normalizeAccountNumber(e.target.value);
                  const exact = accountCatalog.find(
                    (c) => c.accountNormalized === norm
                  );
                  if (exact) {
                    setSelectedAccount(exact.accountNormalized);
                  }
                }}
              />
              {accountSearchQuery && (
                <button
                  type="button"
                  className="search-clear"
                  onClick={() => setAccountSearchQuery('')}
                  aria-label="Limpar busca"
                >
                  ×
                </button>
              )}
            </div>

            <div className="catalog-list">
              {filteredCatalog.length === 0 ? (
                <div className="catalog-desc">
                  Nenhuma conta carregada ainda.
                </div>
              ) : (
                filteredCatalog.map((item) => {
                  const isSelected =
                    item.accountNormalized === activeAccountNormalized;
                  return (
                    <button
                      key={item.accountNormalized}
                      type="button"
                      className={`catalog-item ${isSelected ? 'selected' : ''}`}
                      onClick={() => setSelectedAccount(item.accountNormalized)}
                    >
                      <span className="mono">{item.accountNormalized}</span>
                      <span className="catalog-desc">
                        {item.description || `${item.totalExtratoPages} págs`}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </section>

          <section className="rail-section">
            <h2 className="rail-heading">
              <span>Regras de Recorte</span>
            </h2>
            <div className="rules-list">
              <label className="rule-row">
                <input type="checkbox" checked readOnly />
                <span>Relatório completo (1/N até N/N)</span>
              </label>
              <label className="rule-row">
                <input
                  type="checkbox"
                  checked={includeConciliacao}
                  onChange={(e) => setIncludeConciliacao(e.target.checked)}
                />
                <span>Incluir Conciliação Bancária SIAFIC</span>
              </label>
              <label className="rule-row">
                <input
                  type="checkbox"
                  checked={includeTrailingBlank}
                  onChange={(e) => setIncludeTrailingBlank(e.target.checked)}
                />
                <span>Incluir última folha se tiver só rodapé</span>
              </label>
            </div>
          </section>

          <div
            className={`dropzone-compact ${dragActive ? 'dragging' : ''}`}
            onDragOver={(e) => {
              e.preventDefault();
              setDragActive(true);
            }}
            onDragLeave={() => setDragActive(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragActive(false);
              if (e.dataTransfer.files?.length) {
                handleFilesSelected(e.dataTransfer.files);
              }
            }}
            onClick={() => fileInputRef.current?.click()}
          >
            <Upload size={15} style={{ verticalAlign: 'middle', marginRight: 6 }} />
            Arraste PDFs mensais aqui ou clique para enviar
          </div>
        </aside>

        <main className="detail-pane">
          <div className="summary-strip">
            <div className="summary-cell">
              <span className="summary-cell-name">Extrato CC (PCMGE021)</span>
              <span className="summary-cell-val mono">
                {packageCounts.extratoCount}/12
              </span>
            </div>
            <div className="summary-cell">
              <span className="summary-cell-name">Aplicação (APL)</span>
              <span className="summary-cell-val mono">
                {packageCounts.aplicacaoCount}/12
              </span>
            </div>
            <div className="summary-cell">
              <span className="summary-cell-name">Orçamentária (PCMGE056)</span>
              <span className="summary-cell-val mono">
                {packageCounts.orcCount}/12
              </span>
            </div>
            <div className="summary-cell">
              <span className="summary-cell-name">Extraorçamentária (PCMGE055)</span>
              <span className="summary-cell-val mono">
                {packageCounts.extraCount}/12
              </span>
            </div>
          </div>

          {pkg && (
            <>
              <div className="detail-header">
                <div>
                  <h2 className="detail-title">
                    {pkg.monthLabel} — Conta{' '}
                    <span className="mono">
                      {activeAccountNormalized || 'Não definida'}
                    </span>
                  </h2>
                  <p className="detail-sub">
                    {activeAccountMeta?.description
                      ? `${activeAccountMeta.description} · `
                      : ''}
                    Município: {tcmMunicipio} · Unidade: {tcmUnidade}
                  </p>
                </div>

                <div className="detail-actions">
                  <button
                    type="button"
                    className="btn-secondary btn-sm"
                    onClick={() => handleCrawlEtcm(pkg.monthNum)}
                    disabled={isTcmLoading}
                  >
                    <RefreshCw size={13} />
                    Buscar {MONTH_NAMES_FULL[pkg.monthNum - 1]} no e-TCM
                  </button>

                  <button
                    type="button"
                    className="btn-secondary btn-sm"
                    onClick={handleDownloadAllExtratosAsZip}
                    disabled={isExporting || packageCounts.extratoCount === 0}
                  >
                    <Download size={13} />
                    Só Extratos CC ({packageCounts.extratoCount})
                  </button>

                  <button
                    type="button"
                    className="btn-secondary btn-sm"
                    onClick={handleDownloadAllAplicacoesAsZip}
                    disabled={isExporting || packageCounts.aplicacaoCount === 0}
                  >
                    <Download size={13} />
                    Só APL ({packageCounts.aplicacaoCount})
                  </button>
                </div>
              </div>

              <div className="docs-grid-2x2">
                {/* 1. Extrato Conta Corrente */}
                <article className="doc-card">
                  <div className="doc-card-head">
                    <div>
                      <h3 className="doc-card-title">
                        <FileText size={16} />
                        1. Extrato Conta Corrente (CC)
                      </h3>
                      <p className="doc-card-sub">
                        {doc ? doc.fileName : 'Classificação PCMGE021'}
                      </p>
                    </div>
                    <span
                      className={`badge-status mono ${
                        selectedPageNums.length > 0
                          ? 'badge-ok'
                          : doc
                          ? 'badge-err'
                          : 'badge-warn'
                      }`}
                    >
                      {selectedPageNums.length > 0
                        ? `${selectedPageNums.length} págs extraídas`
                        : doc
                        ? 'Sem conta alvo'
                        : 'Não localizado'}
                    </span>
                  </div>

                  {doc ? (
                    <>
                      <div className="doc-card-actions">
                        <button
                          type="button"
                          className="btn-ghost btn-sm"
                          onClick={() =>
                            setShowAllPagesForDoc((prev) => ({
                              ...prev,
                              [doc.id]: !prev[doc.id],
                            }))
                          }
                        >
                          <Eye size={14} />
                          {showAll
                            ? 'Só Conta Alvo'
                            : `Todas (${doc.totalPages})`}
                        </button>

                        {selectedPageNums.length > 0 && (
                          <>
                            <button
                              type="button"
                              className="btn-secondary btn-sm"
                              onClick={() => handlePreviewSingleMonthPdf(doc)}
                            >
                              <ExternalLink size={13} />
                              Prévia CC
                            </button>
                            <button
                              type="button"
                              className="btn-primary btn-sm"
                              onClick={() =>
                                handleDownloadSingleMonthPdf(doc, activeIdx)
                              }
                            >
                              <Download size={13} />
                              Baixar CC
                            </button>
                          </>
                        )}

                        <button
                          type="button"
                          className="btn-icon-remove"
                          onClick={() => handleRemoveDocument(doc.id)}
                          title="Remover extrato CC deste mês"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>

                      {pagesToDisplay.length > 0 ? (
                        <div className="thumbnails-grid">
                          {pagesToDisplay.map((pageInfo) => (
                            <PageThumbnailCard
                              key={pageInfo.pageNumber}
                              docId={doc.id}
                              pageInfo={pageInfo}
                              isSelected={selectedPageNums.includes(
                                pageInfo.pageNumber
                              )}
                              onToggleSelect={(pNum) =>
                                handleTogglePageSelection(doc, pNum)
                              }
                              onOpenZoom={(pInfo, imgUrl) =>
                                setZoomState({
                                  docId: doc.id,
                                  fileName: doc.fileName,
                                  pageInfo: pInfo,
                                  imageUrl: imgUrl,
                                })
                              }
                            />
                          ))}
                        </div>
                      ) : (
                        <div className="doc-empty-box">
                          <span>
                            Nenhuma página da conta{' '}
                            <strong className="mono">
                              {activeAccountNormalized}
                            </strong>{' '}
                            encontrada neste PDF. Clique em "Todas" para
                            inspecionar manualmente.
                          </span>
                        </div>
                      )}
                    </>
                  ) : (
                    <div className="doc-empty-box">
                      <span>
                        Nenhum extrato CC carregado para{' '}
                        {MONTH_NAMES_FULL[pkg.monthNum - 1]}.
                      </span>
                      <button
                        type="button"
                        className="btn-secondary btn-sm"
                        onClick={() => handleCrawlEtcm(pkg.monthNum)}
                        disabled={isTcmLoading}
                      >
                        Buscar no e-TCM
                      </button>
                    </div>
                  )}
                </article>

                {/* 2. Aplicação Financeira (APL) */}
                <article className="doc-card">
                  <div className="doc-card-head">
                    <div>
                      <h3 className="doc-card-title">
                        <Layers size={16} />
                        2. Aplicação Financeira (APL)
                      </h3>
                      <p className="doc-card-sub">
                        {aplDoc ? aplDoc.fileName : 'Extrato APL - FMAS'}
                      </p>
                    </div>
                    <span
                      className={`badge-status mono ${
                        selectedAplPageNums.length > 0
                          ? 'badge-ok'
                          : aplDoc
                          ? 'badge-err'
                          : 'badge-warn'
                      }`}
                    >
                      {selectedAplPageNums.length > 0
                        ? `${selectedAplPageNums.length} págs extraídas`
                        : aplDoc
                        ? 'Sem conta alvo'
                        : 'Não localizado'}
                    </span>
                  </div>

                  {aplDoc ? (
                    <>
                      <div className="doc-card-actions">
                        <button
                          type="button"
                          className="btn-ghost btn-sm"
                          onClick={() =>
                            setShowAllPagesForDoc((prev) => ({
                              ...prev,
                              [aplDoc.id]: !prev[aplDoc.id],
                            }))
                          }
                        >
                          <Eye size={14} />
                          {showAllApl
                            ? 'Só Conta Alvo'
                            : `Todas (${aplDoc.totalPages})`}
                        </button>

                        {selectedAplPageNums.length > 0 && (
                          <>
                            <button
                              type="button"
                              className="btn-secondary btn-sm"
                              onClick={() =>
                                handlePreviewSingleMonthPdf(aplDoc)
                              }
                            >
                              <ExternalLink size={13} />
                              Prévia APL
                            </button>
                            <button
                              type="button"
                              className="btn-primary btn-sm"
                              onClick={() =>
                                handleDownloadSingleMonthPdf(aplDoc, activeIdx)
                              }
                            >
                              <Download size={13} />
                              Baixar APL
                            </button>
                          </>
                        )}

                        <button
                          type="button"
                          className="btn-icon-remove"
                          onClick={() => handleRemoveDocument(aplDoc.id)}
                          title="Remover extrato APL deste mês"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>

                      {aplPagesToDisplay.length > 0 ? (
                        <div className="thumbnails-grid">
                          {aplPagesToDisplay.map((pageInfo) => (
                            <PageThumbnailCard
                              key={pageInfo.pageNumber}
                              docId={aplDoc.id}
                              pageInfo={pageInfo}
                              isSelected={selectedAplPageNums.includes(
                                pageInfo.pageNumber
                              )}
                              onToggleSelect={(pNum) =>
                                handleTogglePageSelection(aplDoc, pNum)
                              }
                              onOpenZoom={(pInfo, imgUrl) =>
                                setZoomState({
                                  docId: aplDoc.id,
                                  fileName: aplDoc.fileName,
                                  pageInfo: pInfo,
                                  imageUrl: imgUrl,
                                })
                              }
                            />
                          ))}
                        </div>
                      ) : (
                        <div className="doc-empty-box">
                          <span>
                            Conta{' '}
                            <strong className="mono">
                              {activeAccountNormalized}
                            </strong>{' '}
                            não localizada neste APL.
                          </span>
                        </div>
                      )}
                    </>
                  ) : (
                    <div className="doc-empty-box">
                      <span>
                        Nenhum extrato APL carregado para{' '}
                        {MONTH_NAMES_FULL[pkg.monthNum - 1]}.
                      </span>
                    </div>
                  )}
                </article>

                {/* 3. Relação Orçamentária */}
                <article className="doc-card">
                  <div className="doc-card-head">
                    <div>
                      <h3 className="doc-card-title">
                        <FileSpreadsheet size={16} />
                        3. Relação Orçamentária (PCMGE056)
                      </h3>
                      <p className="doc-card-sub">
                        {pkg.relacaoOrcamentaria
                          ? pkg.relacaoOrcamentaria.name
                          : 'Relação de Pagamentos Orçamentários - Consolidada'}
                      </p>
                    </div>
                    <span
                      className={`badge-status ${
                        pkg.relacaoOrcamentaria ? 'badge-ok' : 'badge-warn'
                      }`}
                    >
                      {pkg.relacaoOrcamentaria ? 'Consolidada' : 'Pendente'}
                    </span>
                  </div>

                  {pkg.relacaoOrcamentaria ? (
                    <div className="doc-card-actions">
                      <button
                        type="button"
                        className="btn-secondary btn-sm"
                        onClick={() =>
                          handleOpenAuxiliaryDoc(pkg.relacaoOrcamentaria)
                        }
                      >
                        <ExternalLink size={13} />
                        Abrir PDF Completo
                      </button>
                    </div>
                  ) : (
                    <div className="doc-empty-box">
                      <span>
                        Relação orçamentária ainda não localizada para este mês.
                      </span>
                    </div>
                  )}
                </article>

                {/* 4. Relação Extraorçamentária */}
                <article className="doc-card">
                  <div className="doc-card-head">
                    <div>
                      <h3 className="doc-card-title">
                        <FileSpreadsheet size={16} />
                        4. Relação Extraorçamentária (PCMGE055)
                      </h3>
                      <p className="doc-card-sub">
                        {pkg.relacaoExtraorcamentaria
                          ? pkg.relacaoExtraorcamentaria.name
                          : 'Relação de Pagamentos Extraorçamentários - Consolidada'}
                      </p>
                    </div>
                    <span
                      className={`badge-status ${
                        pkg.relacaoExtraorcamentaria ? 'badge-ok' : 'badge-warn'
                      }`}
                    >
                      {pkg.relacaoExtraorcamentaria
                        ? 'Consolidada'
                        : 'Pendente'}
                    </span>
                  </div>

                  {pkg.relacaoExtraorcamentaria ? (
                    <div className="doc-card-actions">
                      <button
                        type="button"
                        className="btn-secondary btn-sm"
                        onClick={() =>
                          handleOpenAuxiliaryDoc(pkg.relacaoExtraorcamentaria)
                        }
                      >
                        <ExternalLink size={13} />
                        Abrir PDF Completo
                      </button>
                    </div>
                  ) : (
                    <div className="doc-empty-box">
                      <span>
                        Relação extraorçamentária ainda não localizada para este
                        mês.
                      </span>
                    </div>
                  )}
                </article>
              </div>
            </>
          )}
        </main>
      </div>

      {zoomState && (
        <PageZoomModal
          docId={zoomState.docId}
          fileName={zoomState.fileName}
          pageInfo={zoomState.pageInfo}
          initialImageUrl={zoomState.imageUrl}
          onClose={() => setZoomState(null)}
        />
      )}
    </div>
  );
}

export default App;
