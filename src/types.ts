export type PageType =
  | 'EXTRATO_INICIO'
  | 'EXTRATO_CONTINUACAO'
  | 'CONCILIACAO'
  | 'DESCONHECIDO';

export interface ParsedPageInfo {
  pageNumber: number; // 1-indexed in PDF
  accountNormalized: string; // e.g., "14373-1", "56-4"
  accountRaw: string; // e.g., "14373-1", "00000056-4"
  accountDescription: string; // e.g., "FUNDO M A S - F.M.A.S."
  bankName: string; // e.g., "Banco do Brasil", "Caixa Econômica"
  agency: string; // e.g., "4498-9"
  period: string; // e.g., "11/2024"
  pageType: PageType;
  reportPageCurrent: number; // e.g., 1 in "1/7"
  reportPageTotal: number; // e.g., 7 in "1/7"
  reportPaginationLabel: string; // e.g., "1/7", "2/7", "Conciliação"
  isTrailingEmptyContinuation: boolean;
  hasTransactions: boolean;
  rawText: string;
}

export interface AccountGroupSummary {
  accountNormalized: string;
  accountRaw: string;
  description: string;
  bankName: string;
  agency: string;
  extratoPages: number[]; // 1-indexed page numbers
  conciliacaoPages: number[]; // 1-indexed page numbers
  allPages: number[];
  declaredReportTotal: number; // e.g. 4 from 1/4, or 7 from 1/7
}

export interface MonthlyPdfDocument {
  id: string;
  fileName: string;
  fileSize: number;
  docCategory?: 'EXTRATO' | 'APLICACAO';
  detectedMonthYear: string; // "11/2024"
  detectedMonthLabel: string; // "Novembro / 2024"
  sortKey: string; // "2024-11"
  totalPages: number;
  pages: ParsedPageInfo[];
  accountsMap: Record<string, AccountGroupSummary>;
  status: 'parsing' | 'ready' | 'error';
  errorMessage?: string;
  sourceUrl?: string;
}

export interface GlobalAccountCatalogItem {
  accountNormalized: string;
  aliases: string[];
  description: string;
  bankName: string;
  agency: string;
  monthsPresent: number;
  totalExtratoPages: number;
  totalAplicacaoPages: number;
  totalConciliacaoPages: number;
}

export interface AuxiliaryDocumentRef {
  name: string;
  url?: string;
  localPath?: string;
  size: number;
  category?: string;
}

export interface MonthAccountingPackage {
  monthNum: number; // 1 to 12
  monthPadded: string; // "01" to "12"
  monthLabel: string; // "Janeiro / 2024"
  year: string; // "2024"
  extratoDoc?: MonthlyPdfDocument;
  aplicacaoDoc?: MonthlyPdfDocument;
  relacaoOrcamentaria?: AuxiliaryDocumentRef;
  relacaoExtraorcamentaria?: AuxiliaryDocumentRef;
  status: 'empty' | 'partial' | 'complete';
}
