import * as cheerio from 'cheerio';
import fs from 'fs';
import path from 'path';
import { randomUUID } from 'node:crypto';

export const SEARCH_URL = 'https://e.tcm.ba.gov.br/epp/ConsultaPublica/listView.seam';
export const DOWNLOAD_URL = 'https://e.tcm.ba.gov.br/epp/PdfReadOnly/downloadDocumento.seam';

export function hasCompletePdfBytes(bytes: Buffer): boolean {
  const header = bytes.subarray(0, 1024).toString('latin1');
  const trailer = bytes.subarray(-1024).toString('latin1');
  return /%PDF-\d\.\d/.test(header) && /%%EOF[\x00\t\n\f\r ]*$/.test(trailer);
}

export interface TcmDocItem {
  first: number;
  formId: string;
  category: string;
  name: string;
  insertedBy: string;
  insertedDate: string;
  tipo: 'EXTRATO' | 'APLICACAO' | 'RELACAO_ORCAMENTARIA' | 'RELACAO_EXTRAORCAMENTARIA' | 'OUTRO';
}

export interface MonthSearchResult {
  municipio: string;
  ano: string;
  mes: string;
  extrato?: TcmDocItem;
  extratoParts?: TcmDocItem[];
  aplicacao?: TcmDocItem;
  aplicacaoParts?: TcmDocItem[];
  relacaoOrcamentaria?: TcmDocItem;
  relacaoExtraorcamentaria?: TcmDocItem;
  allDocs: TcmDocItem[];
  error?: string;
}

const MONTH_NAMES_PT = [
  'janeiro', 'fevereiro', 'marco', 'abril', 'maio', 'junho',
  'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'
];

function normalizeStr(val: string): string {
  return String(val || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase();
}

function decodePartial(markup: string): string {
  return String(markup || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

function listSelectOptions(markup: string, idFragment: string): Array<{ value: string; label: string }> {
  const $ = cheerio.load(decodePartial(markup));
  const options: Array<{ value: string; label: string }> = [];
  $(`select[id*="${idFragment}"] option`).each((_, opt) => {
    const val = $(opt).attr('value');
    if (val != null && val !== '') {
      options.push({ value: val, label: $(opt).text().trim() });
    }
  });
  return options;
}

function selectOptionValue(
  markup: string,
  idFragment: string,
  acceptedLabels: string[],
  fieldName: string
): string {
  const accepted = acceptedLabels.map(normalizeStr);
  const options = listSelectOptions(markup, idFragment);
  const match = options.find((opt) => {
    const label = normalizeStr(opt.label);
    return accepted.includes(label) || accepted.some((c) => c.length >= 4 && label.includes(c));
  });
  if (!match) {
    const available = options.map((o) => o.label).filter(Boolean).join(', ') || 'nenhuma opção';
    throw new Error(`${fieldName} não localizado no e-TCM (${available}).`);
  }
  return match.value;
}

function selectJurisdictionValue(markup: string, municipality: string, unit = 'FMAS'): string {
  if (String(unit).toUpperCase() === 'FMAS') {
    try {
      return selectOptionValue(
        markup,
        'unidadeJurisdicionada_input',
        [
          `Fundo Municipal de Assistência Social de ${municipality}`,
          'Fundo Municipal de Assistência Social',
          'FMAS',
          `Fundo de Assistencia Social de ${municipality}`
        ],
        `Unidade FMAS de ${municipality}`
      );
    } catch {
      // Alguns municípios agrupam na Prefeitura Municipal
    }
  }
  return selectOptionValue(
    markup,
    'unidadeJurisdicionada_input',
    [
      `Prefeitura Municipal de ${municipality}`,
      'Prefeitura Municipal',
      `Prefeitura de ${municipality}`
    ],
    `Unidade Prefeitura Municipal de ${municipality}`
  );
}

function monthLabels(month: string | number, year?: string | number): string[] {
  const num = Number(month);
  if (!Number.isInteger(num) || num < 1 || num > 12) {
    throw new Error('Mês inválido para consulta ao e-TCM.');
  }
  const padded = String(num).padStart(2, '0');
  return [String(num), padded, MONTH_NAMES_PT[num - 1], ...(year ? [`${padded}/${year}`] : [])];
}

export function classifyDocumentType(
  cat: string,
  name: string
): 'EXTRATO' | 'APLICACAO' | 'RELACAO_ORCAMENTARIA' | 'RELACAO_EXTRAORCAMENTARIA' | 'OUTRO' {
  const normCat = normalizeStr(cat);
  const normName = normalizeStr(name);
  const combined = `${normCat} ${normName}`;

  // Ignorar contratos, processos de pagamento individuais e relações cadastrais (PCMGE009, 035..038, 052, 053)
  if (
    /pcmge0(?:09|35|36|37|38|52|53)/.test(normCat) ||
    /\bproc\.?\s*pag\b/.test(normName) ||
    normName.startsWith('relacao das contas')
  ) {
    return 'OUTRO';
  }

  // Ignorar relações parciais / específicas (RPNP, RPP, CIDE, Royalties) em Documentos Adicionais
  const isPartialRelacao =
    /\b(rpnp|rpp|cide|royalties|retencao|retencoes)\b/.test(normName) &&
    !normName.includes('consolidada');

  // 1. Relação Extraorçamentária: Código oficial PCMGE055 ou Consolidada
  if (
    !isPartialRelacao &&
    (normCat.includes('pcmge055') ||
      combined.includes('pcmge055') ||
      ((combined.includes('extraorcamentari') ||
        combined.includes('extra-orcamentari') ||
        combined.includes('despesas extraorcamentarias')) &&
        (normName.includes('consolidada') ||
          normCat.includes('pcmge055') ||
          (!normCat.includes('documentos adicionais') && normName.includes('relacao')))))
  ) {
    return 'RELACAO_EXTRAORCAMENTARIA';
  }

  // 2. Relação Orçamentária: Código oficial PCMGE056 (sem 'extra') ou Consolidada
  if (
    !isPartialRelacao &&
    (normCat.includes('pcmge056') ||
      combined.includes('pcmge056') ||
      (combined.includes('orcamentari') &&
        !combined.includes('extra') &&
        (normName.includes('consolidada') ||
          normCat.includes('pcmge056') ||
          (!normCat.includes('documentos adicionais') && normName.includes('relacao')))))
  ) {
    return 'RELACAO_ORCAMENTARIA';
  }

  // Ignorar demonstrativos contábeis gerais da prefeitura (não são extratos bancários de aplicação)
  if (
    normName.includes('demonstrativo') ||
    normName.includes('sistema contabil')
  ) {
    return 'OUTRO';
  }

  // 3. Extrato de Aplicação Financeira (ex: "APL - FMAS.pdf", "APLICAÇÃO - FMAS.pdf", "INVESTIMENTOS - FMAS.pdf")
  if (
    /\bapl\b/.test(normName) ||
    normName.includes('aplicacao') ||
    normName.includes('aplicacoes') ||
    normName.includes('aplicac') ||
    normName.includes('investimento') ||
    normName.includes('rendimento')
  ) {
    return 'APLICACAO';
  }

  // 4. Extratos Bancários (Conta Corrente): Código oficial PCMGE021 ou variações "EXTRATOS - FMAS", "CORRENTE - FMAS", "EXTRATO CC FMAS"
  if (
    normName.includes('extratos - fmas') ||
    normName.includes('extrato cc fmas') ||
    normName.includes('extratos fmas') ||
    normName.includes('extrato cc') ||
    normName.includes('extrato - fmas') ||
    normName.includes('corrente - fmas') ||
    normName.includes('extrato') ||
    normCat.includes('pcmge021') ||
    combined.includes('extratos bancarios') ||
    combined.includes('extrato de conta corrente') ||
    (normName.includes('corrente') && (normName.includes('fmas') || normName.includes('correntes')))
  ) {
    return 'EXTRATO';
  }

  return 'OUTRO';
}

function extratoPart(name: string) {
  const match = name.match(/^(.*?)[\s._-]+part(?:e)?[\s._-]*(\d+)\.pdf$/i);
  return match && { base: normalizeStr(match[1]), number: Number(match[2]) };
}

function isWrongUnitForTarget(normName: string, normUnidade: string): boolean {
  if (normUnidade === 'fmas') {
    const hasFmas = normName.includes('fmas') || normName.includes('assistencia');
    const hasOtherUnit =
      /\b(pms|pmms|fme|fundeb|fms|saude|camara)\b/.test(normName) ||
      /_pms\b|- pms\b|_pmms\b|- pmms\b/.test(normName);
    return hasOtherUnit && !hasFmas;
  }
  if (normUnidade === 'fms') {
    const hasFms = normName.includes('fms') || normName.includes('saude');
    const hasOtherUnit = /\b(pms|pmms|fme|fundeb|fmas|assistencia|camara)\b/.test(normName);
    return hasOtherUnit && !hasFms;
  }
  if (normUnidade === 'prefeitura') {
    return /\b(fmas|fms|fme|camara)\b/.test(normName);
  }
  return false;
}

function extratoScore(item: TcmDocItem, unidade: string): number {
  const normName = normalizeStr(item.name);
  const normCat = normalizeStr(item.category);
  const normUnidade = normalizeStr(unidade);

  if (isWrongUnitForTarget(normName, normUnidade)) {
    return -1;
  }

  let score = 10;
  if (normName.includes('extrato') || normName.includes('extratos') || normName.includes('corrente')) score += 50;
  if (normName.includes(normUnidade) || (normUnidade === 'fmas' && normName.includes('fmas'))) score += 80;
  if (normName.includes('cc') || normName.includes('corrente')) score += 20;
  if (normCat.includes('pcmge021')) score += 30;
  return score;
}

function aplicacaoScore(item: TcmDocItem, unidade: string): number {
  const normName = normalizeStr(item.name);
  const normCat = normalizeStr(item.category);
  const normUnidade = normalizeStr(unidade);

  if (isWrongUnitForTarget(normName, normUnidade)) {
    return -1;
  }

  let score = 10;
  if (/\bapl\b/.test(normName) || normName.includes('aplicac') || normName.includes('investimento')) score += 60;
  if (normName.includes(normUnidade) || (normUnidade === 'fmas' && normName.includes('fmas'))) score += 80;
  if (normCat.includes('pcmge021')) score += 30;
  return score;
}

function relacaoScore(item: TcmDocItem): number {
  const normName = normalizeStr(item.name);
  const normCat = normalizeStr(item.category);
  let score = 10;
  if (normName.includes('consolidada') || normName.includes('consolidado')) score += 100;
  if (normCat.includes('pcmge055') || normCat.includes('pcmge056')) score += 80;
  if (normCat.includes('processos de pagamento')) score += 40;
  return score;
}

export class EtcmClient {
  private cookieMap: Record<string, string> = {};
  private viewState: string | null = null;
  private sessionKey: string | null = null;
  private cachedFormOptions: { municipios: string[]; anos: string[] } | null = null;

  async fetchFormOptions(): Promise<{ municipios: string[]; anos: string[] }> {
    if (this.cachedFormOptions) {
      return this.cachedFormOptions;
    }

    const getRes = await fetch(SEARCH_URL, { headers: this.headers });
    const html = await getRes.text();

    const municipios = listSelectOptions(html, 'municipio_input')
      .map((o) => o.label)
      .filter((label) => label && !label.toLowerCase().includes('selecione'))
      .sort((a, b) => a.localeCompare(b, 'pt-BR'));

    let anos = listSelectOptions(html, 'competenciaPCAno_input')
      .map((o) => o.label.trim())
      .filter((label) => /^\d{4}$/.test(label))
      .sort((a, b) => Number(b) - Number(a));

    if (anos.length === 0) {
      const currentYear = new Date().getFullYear();
      anos = Array.from({ length: currentYear - 2012 + 1 }, (_, i) =>
        String(currentYear - i)
      );
    }

    this.cachedFormOptions = { municipios, anos };
    return this.cachedFormOptions;
  }

  private headers: Record<string, string> = {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  };

  private getCookieHeader(): string {
    return Object.entries(this.cookieMap)
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
  }

  private updateCookies(res: Response): void {
    const rawList: string[] =
      typeof (res.headers as any).getSetCookie === 'function'
        ? (res.headers as any).getSetCookie()
        : (res.headers.get('set-cookie') || '').split(/,(?=[^;]+=[^;]+)/);
    for (const c of rawList) {
      const part = c.split(';')[0]?.trim();
      if (!part) continue;
      const [k, ...v] = part.split('=');
      if (k && v.length) {
        this.cookieMap[k.trim()] = v.join('=').trim();
      }
    }
  }

  async ensureSession(municipio: string, mes: string, ano: string, unidade = 'FMAS'): Promise<void> {
    const key = `${municipio}_${mes}_${ano}_${unidade}`;
    if (this.sessionKey === key && this.viewState) {
      return;
    }

    console.log(`[e-TCM] Abrindo sessão para ${municipio} - ${mes}/${ano} (${unidade})...`);
    this.cookieMap = {};
    this.viewState = null;

    // 1. GET inicial
    const getRes = await fetch(SEARCH_URL, { headers: this.headers });
    this.updateCookies(getRes);
    const html = await getRes.text();
    const $ = cheerio.load(html);
    this.viewState = $('input[name="javax.faces.ViewState"]').val() as string;

    const formId = 'consultaPublicaTabPanel:consultaPublicaPCSearchForm';

    // 2. Selecionar município
    const muniId = selectOptionValue(html, 'municipio_input', [municipio], `Município ${municipio}`);

    const pMuni = new URLSearchParams();
    pMuni.append('javax.faces.partial.ajax', 'true');
    pMuni.append('javax.faces.source', `${formId}:municipio`);
    pMuni.append('javax.faces.partial.execute', `${formId}:municipio`);
    pMuni.append('javax.faces.partial.render', `${formId}:unidadeJurisdicionada`);
    pMuni.append('javax.faces.behavior.event', 'itemSelect');
    pMuni.append('javax.faces.partial.event', 'itemSelect');
    pMuni.append(formId, formId);
    pMuni.append(`${formId}:municipio_input`, muniId);
    pMuni.append('javax.faces.ViewState', this.viewState);

    let res = await fetch(SEARCH_URL, {
      method: 'POST',
      headers: {
        ...this.headers,
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'Faces-Request': 'partial/ajax',
        'X-Requested-With': 'XMLHttpRequest',
        Cookie: this.getCookieHeader(),
        Referer: SEARCH_URL,
      },
      body: pMuni.toString(),
    });
    this.updateCookies(res);
    let xml = await res.text();
    let vs = xml.match(/<update id="javax\.faces\.ViewState"><!\[CDATA\[(.*?)\]\]><\/update>/);
    if (vs) this.viewState = vs[1];

    const unidadeId = selectJurisdictionValue(xml, municipio, unidade);

    // 3. Periodicidade Mensal (2)
    const pPer = new URLSearchParams();
    pPer.append('javax.faces.partial.ajax', 'true');
    pPer.append('javax.faces.source', `${formId}:PeriodicidadePC`);
    pPer.append('javax.faces.partial.execute', `${formId}:PeriodicidadePC`);
    pPer.append('javax.faces.partial.render', formId);
    pPer.append('javax.faces.behavior.event', 'change');
    pPer.append('javax.faces.partial.event', 'change');
    pPer.append(formId, formId);
    pPer.append(`${formId}:PeriodicidadePC_input`, '2');
    pPer.append(`${formId}:municipio_input`, muniId);
    pPer.append(`${formId}:unidadeJurisdicionada_input`, unidadeId);
    pPer.append('javax.faces.ViewState', this.viewState);

    res = await fetch(SEARCH_URL, {
      method: 'POST',
      headers: {
        ...this.headers,
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'Faces-Request': 'partial/ajax',
        'X-Requested-With': 'XMLHttpRequest',
        Cookie: this.getCookieHeader(),
        Referer: SEARCH_URL,
      },
      body: pPer.toString(),
    });
    this.updateCookies(res);
    xml = await res.text();
    vs = xml.match(/<update id="javax\.faces\.ViewState"><!\[CDATA\[(.*?)\]\]><\/update>/);
    if (vs) this.viewState = vs[1];

    // 4. Selecionar Ano
    const anoVal = selectOptionValue(xml, 'competenciaPCAno_input', [ano], `Ano ${ano}`);
    const pAno = new URLSearchParams();
    pAno.append('javax.faces.partial.ajax', 'true');
    pAno.append('javax.faces.source', `${formId}:competenciaPCAno`);
    pAno.append('javax.faces.partial.execute', `${formId}:competenciaPCAno`);
    pAno.append('javax.faces.partial.render', formId);
    pAno.append('javax.faces.behavior.event', 'change');
    pAno.append('javax.faces.partial.event', 'change');
    pAno.append(formId, formId);
    pAno.append(`${formId}:PeriodicidadePC_input`, '2');
    pAno.append(`${formId}:competenciaPCAno_input`, anoVal);
    pAno.append(`${formId}:municipio_input`, muniId);
    pAno.append(`${formId}:unidadeJurisdicionada_input`, unidadeId);
    pAno.append('javax.faces.ViewState', this.viewState);

    res = await fetch(SEARCH_URL, {
      method: 'POST',
      headers: {
        ...this.headers,
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'Faces-Request': 'partial/ajax',
        'X-Requested-With': 'XMLHttpRequest',
        Cookie: this.getCookieHeader(),
        Referer: SEARCH_URL,
      },
      body: pAno.toString(),
    });
    this.updateCookies(res);
    xml = await res.text();
    vs = xml.match(/<update id="javax\.faces\.ViewState"><!\[CDATA\[(.*?)\]\]><\/update>/);
    if (vs) this.viewState = vs[1];

    // 5. Pesquisar Mês
    const mesVal = selectOptionValue(xml, 'competenciaPCMes_input', monthLabels(mes, ano), `Mês ${mes}/${ano}`);
    const pSearch = new URLSearchParams();
    pSearch.append(formId, formId);
    pSearch.append(`${formId}:j_idt40-value`, 'true');
    pSearch.append(`${formId}:PeriodicidadePC_input`, '2');
    pSearch.append(`${formId}:competenciaPCAno_input`, anoVal);
    pSearch.append(`${formId}:competenciaPCMes_input`, mesVal);
    pSearch.append(`${formId}:municipio_input`, muniId);
    pSearch.append(`${formId}:unidadeJurisdicionada_input`, unidadeId);
    pSearch.append(`${formId}:tipoPC_input`, 'Clique para selecionar');
    pSearch.append(`${formId}:status_input`, 'Clique para selecionar');
    pSearch.append('javax.faces.partial.ajax', 'true');
    pSearch.append('javax.faces.source', `${formId}:searchButton`);
    pSearch.append('javax.faces.partial.event', 'click');
    pSearch.append('javax.faces.partial.execute', `${formId}:searchButton @component`);
    pSearch.append('javax.faces.partial.render', '@component');
    pSearch.append('org.richfaces.ajax.component', `${formId}:searchButton`);
    pSearch.append(`${formId}:searchButton`, `${formId}:searchButton`);
    pSearch.append('rfExt', 'null');
    pSearch.append('AJAX:EVENTS_COUNT', '1');
    pSearch.append('javax.faces.ViewState', this.viewState);

    res = await fetch(SEARCH_URL, {
      method: 'POST',
      headers: {
        ...this.headers,
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'Faces-Request': 'partial/ajax',
        'X-Requested-With': 'XMLHttpRequest',
        Cookie: this.getCookieHeader(),
        Referer: SEARCH_URL,
      },
      body: pSearch.toString(),
    });
    this.updateCookies(res);
    xml = await res.text();
    vs = xml.match(/<update id="javax\.faces\.ViewState"><!\[CDATA\[(.*?)\]\]><\/update>/);
    if (vs) this.viewState = vs[1];

    // 6. Selecionar Prestação de Contas (Abrir Tabela de Documentos)
    const decodedSearch = decodePartial(xml);
    const dynSubMatch = decodedSearch.match(
      /(consultaPublicaTabPanel:consultaPublicaDataTable:0:j_idt\d+):selecionarPrestacao/
    );
    const subFormId =
      dynSubMatch?.[1] ||
      'consultaPublicaTabPanel:consultaPublicaDataTable:0:j_idt92';
    const pSelect = new URLSearchParams();
    pSelect.append(subFormId, subFormId);
    pSelect.append('javax.faces.ViewState', this.viewState);
    pSelect.append('javax.faces.source', `${subFormId}:selecionarPrestacao`);
    pSelect.append('javax.faces.partial.event', 'click');
    pSelect.append('javax.faces.partial.execute', `${subFormId}:selecionarPrestacao @component`);
    pSelect.append('javax.faces.partial.render', '@component');
    pSelect.append('org.richfaces.ajax.component', `${subFormId}:selecionarPrestacao`);
    pSelect.append(`${subFormId}:selecionarPrestacao`, `${subFormId}:selecionarPrestacao`);
    pSelect.append('rfExt', 'null');
    pSelect.append('AJAX:EVENTS_COUNT', '1');
    pSelect.append('javax.faces.partial.ajax', 'true');

    res = await fetch(SEARCH_URL, {
      method: 'POST',
      headers: {
        ...this.headers,
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'Faces-Request': 'partial/ajax',
        'X-Requested-With': 'XMLHttpRequest',
        Cookie: this.getCookieHeader(),
        Referer: SEARCH_URL,
      },
      body: pSelect.toString(),
    });
    this.updateCookies(res);
    xml = await res.text();
    vs = xml.match(/<update id="javax\.faces\.ViewState"><!\[CDATA\[(.*?)\]\]><\/update>/);
    if (vs) this.viewState = vs[1];

    this.sessionKey = key;
    console.log(`[e-TCM] Sessão pronta para ${municipio} ${mes}/${ano}!`);
  }

  async paginateToOffset(first: number): Promise<cheerio.CheerioAPI> {
    const pPage = new URLSearchParams();
    pPage.append('javax.faces.partial.ajax', 'true');
    pPage.append('javax.faces.source', 'consultaPublicaTabPanel:tabelaDocumentos');
    pPage.append('javax.faces.partial.execute', 'consultaPublicaTabPanel:tabelaDocumentos');
    pPage.append('javax.faces.partial.render', 'consultaPublicaTabPanel:tabelaDocumentos');
    pPage.append('consultaPublicaTabPanel:tabelaDocumentos', 'consultaPublicaTabPanel:tabelaDocumentos');
    pPage.append('consultaPublicaTabPanel:tabelaDocumentos_pagination', 'true');
    pPage.append('consultaPublicaTabPanel:tabelaDocumentos_first', String(first));
    pPage.append('consultaPublicaTabPanel:tabelaDocumentos_rows', '10');
    pPage.append('consultaPublicaTabPanel:tabelaDocumentos_encodeFeature', 'true');
    pPage.append('javax.faces.ViewState', this.viewState!);

    const resPage = await fetch(SEARCH_URL, {
      method: 'POST',
      headers: {
        ...this.headers,
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'Faces-Request': 'partial/ajax',
        'X-Requested-With': 'XMLHttpRequest',
        Cookie: this.getCookieHeader(),
        Referer: SEARCH_URL,
      },
      body: pPage.toString(),
    });
    this.updateCookies(resPage);
    const xmlPage = await resPage.text();
    const vsP = xmlPage.match(/<update id="javax\.faces\.ViewState"><!\[CDATA\[(.*?)\]\]><\/update>/);
    if (vsP) this.viewState = vsP[1];

    const clean = xmlPage.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    return cheerio.load('<table><tbody>' + clean + '</tbody></table>');
  }

  async downloadByFormId(formId: string, targetPath: string, first?: number): Promise<Buffer> {
    if (first !== undefined && first >= 0) {
      console.log(`[e-TCM] Paginando para offset ${first} antes do download...`);
      await this.paginateToOffset(first);
    }

    const pDoc = new URLSearchParams();
    pDoc.append(formId, formId);
    pDoc.append('javax.faces.ViewState', this.viewState!);
    pDoc.append('javax.faces.source', `${formId}:downloadDocBinario`);
    pDoc.append('javax.faces.partial.event', 'click');
    pDoc.append('javax.faces.partial.execute', `${formId}:downloadDocBinario @component`);
    pDoc.append('javax.faces.partial.render', '@component');
    pDoc.append('org.richfaces.ajax.component', `${formId}:downloadDocBinario`);
    pDoc.append(`${formId}:downloadDocBinario`, `${formId}:downloadDocBinario`);
    pDoc.append('rfExt', 'null');
    pDoc.append('AJAX:EVENTS_COUNT', '1');
    pDoc.append('javax.faces.partial.ajax', 'true');

    const resDoc = await fetch(SEARCH_URL, {
      method: 'POST',
      headers: {
        ...this.headers,
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'Faces-Request': 'partial/ajax',
        'X-Requested-With': 'XMLHttpRequest',
        Cookie: this.getCookieHeader(),
        Referer: SEARCH_URL,
      },
      body: pDoc.toString(),
    });
    this.updateCookies(resDoc);
    const xmlDoc = await resDoc.text();
    const vsD = xmlDoc.match(/<update id="javax\.faces\.ViewState"><!\[CDATA\[(.*?)\]\]><\/update>/);
    if (vsD) this.viewState = vsD[1];

    const resBin = await fetch(DOWNLOAD_URL, {
      method: 'GET',
      headers: { ...this.headers, Cookie: this.getCookieHeader(), Referer: SEARCH_URL },
    });

    if (!resBin.ok) {
      await resBin.body?.cancel();
      throw new Error('O tribunal recusou o download (HTTP ' + resBin.status + ').');
    }

    const buf = Buffer.from(await resBin.arrayBuffer());
    if (!hasCompletePdfBytes(buf)) {
      throw new Error('O tribunal retornou um PDF inválido ou incompleto.');
    }

    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    const temporaryPath = targetPath + '.' + randomUUID() + '.tmp';
    try {
      fs.writeFileSync(temporaryPath, buf, { flag: 'wx' });
      fs.renameSync(temporaryPath, targetPath);
    } finally {
      fs.rmSync(temporaryPath, { force: true });
    }
    console.log('[e-TCM] PDF salvo: ' + targetPath + ' (' + buf.length + ' bytes)');
    return buf;
  }

  /**
   * Scans document pages to locate the 3 required documents for a month:
   * 1. Extratos bancários
   * 2. Relação de processos de pagamento das despesas orçamentárias
   * 3. Relação de processos de pagamento das despesas extraorçamentárias
   */
  async findMonthlyDocuments(
    municipio: string,
    mes: string,
    ano: string,
    unidade = 'FMAS'
  ): Promise<MonthSearchResult> {
    await this.ensureSession(municipio, mes, ano, unidade);

    const allDocs: TcmDocItem[] = [];
    const visitedOffsets = new Set<number>();
    let extrato: TcmDocItem | undefined;
    let bestExtratoScore = 0;
    let aplicacao: TcmDocItem | undefined;
    let bestAplicacaoScore = 0;
    let relOrc: TcmDocItem | undefined;
    let bestRelOrcScore = 0;
    let relExtra: TcmDocItem | undefined;
    let bestRelExtraScore = 0;
    let sawPcmge021 = false;
    let passedPcmge021 = false;

    const parsePage = ($page: cheerio.CheerioAPI, offset: number, rankDocuments = true): number => {
      visitedOffsets.add(offset);
      let countOnPage = 0;
      $page('tr').each((_, tr) => {
        const tds = $page(tr).find('td');
        if (tds.length < 3) return;
        countOnPage++;

        const colTexts = tds.map((_, el) => $page(el).text().trim()).get();
        const cat = colTexts[1] || colTexts[0] || '';
        const nome = colTexts[2] || colTexts[1] || '';
        const user = colTexts[3] || '';
        const date = colTexts[4] || '';
        const formId = $page(tr).find('form').attr('id') || '';

        if (!formId || !nome) return;

        if (/pcmge021/i.test(cat)) {
          sawPcmge021 = true;
        } else if (/pcmge0(?:2[2-9]|[3-9]\d)/i.test(cat)) {
          passedPcmge021 = true;
        }

        const tipo = classifyDocumentType(cat, nome);
        const item: TcmDocItem = {
          first: offset,
          formId,
          category: cat,
          name: nome,
          insertedBy: user,
          insertedDate: date,
          tipo,
        };

        allDocs.push(item);
        if (!rankDocuments) return;

        if (tipo === 'EXTRATO') {
          const score = extratoScore(item, unidade);
          if (score > bestExtratoScore) {
            extrato = item;
            bestExtratoScore = score;
          }
        } else if (tipo === 'APLICACAO') {
          const score = aplicacaoScore(item, unidade);
          if (score > bestAplicacaoScore) {
            aplicacao = item;
            bestAplicacaoScore = score;
          }
        } else if (tipo === 'RELACAO_ORCAMENTARIA') {
          const score = relacaoScore(item);
          if (score > bestRelOrcScore) {
            relOrc = item;
            bestRelOrcScore = score;
          }
        } else if (tipo === 'RELACAO_EXTRAORCAMENTARIA') {
          const score = relacaoScore(item);
          if (score > bestRelExtraScore) {
            relExtra = item;
            bestRelExtraScore = score;
          }
        }
      });
      return countOnPage;
    };

    // FASE 1: Varredura inicial progressiva (offsets 0 até 350)
    // Onde se encontram os extratos bancários e de aplicação financeira (PCMGE021).
    let reachedEndInPhase1 = false;
    for (let offset = 0; offset <= 350; offset += 10) {
      let $page = await this.paginateToOffset(offset);
      let count = parsePage($page, offset);
      if (count === 0 && offset === 0) {
        console.log(`[e-TCM] Tabela vazia no offset 0, reconectando sessão (${municipio} ${mes}/${ano})...`);
        this.sessionKey = null;
        await this.ensureSession(municipio, mes, ano, unidade);
        $page = await this.paginateToOffset(0);
        count = parsePage($page, 0);
      }
      if (count === 0 && offset > 0) {
        reachedEndInPhase1 = true;
        break;
      }
      if (
        bestExtratoScore >= 130 &&
        bestAplicacaoScore >= 130 &&
        bestRelOrcScore >= 90 &&
        bestRelExtraScore >= 90
      ) {
        break;
      }
      // Se já achamos AMBOS (Extrato CC e Aplicação Financeira) da unidade alvo:
      if (offset >= 40 && bestExtratoScore >= 130 && bestAplicacaoScore >= 130) {
        break;
      }
      // Se já passamos de todo o bloco PCMGE021 (chegando em PCMGE022..PCMGE035+),
      // não há mais extratos nem aplicações adiante; saltamos direto para a Fase 2.
      if (sawPcmge021 && passedPcmge021 && (bestExtratoScore > 0 || bestAplicacaoScore > 0)) {
        break;
      }
    }

    // FASE 2: Se relacaoOrcamentaria ou relacaoExtraorcamentaria consolidadas (PCMGE055 e PCMGE056)
    // não estiverem no início, localizamos o final da tabela onde ficam as relações consolidadas.
    if (!reachedEndInPhase1 && (!relOrc || !relExtra || bestRelOrcScore < 90 || bestRelExtraScore < 90)) {
      console.log(`[e-TCM] Localizando relações consolidadas (PCMGE055/056) no final da tabela (${municipio} ${mes}/${ano})...`);

      // 1. Salto exponencial para achar o teto de páginas
      let low = 100;
      let high = 200;
      while (true) {
        const $page = await this.paginateToOffset(high);
        let count = 0;
        $page('tr').each((_, tr) => {
          if ($page(tr).find('td').length >= 3) count++;
        });
        if (count === 0) break;
        low = high;
        high *= 2;
        if (high > 4000) break; // Trava de segurança
      }

      // 2. Busca binária pelo último offset com dados
      let lastValidOffset = low;
      while (low <= high) {
        const mid = Math.floor((low + high) / 20) * 10;
        if (mid === low) {
          lastValidOffset = low;
          break;
        }
        const $page = await this.paginateToOffset(mid);
        let count = 0;
        $page('tr').each((_, tr) => {
          if ($page(tr).find('td').length >= 3) count++;
        });
        if (count > 0) {
          lastValidOffset = mid;
          low = mid + 10;
        } else {
          high = mid - 10;
        }
      }

      // 3. Varredura regressiva a partir do final
      console.log(`[e-TCM] Último offset detectado: ${lastValidOffset}. Escaneando regressivamente...`);
      for (let offset = lastValidOffset; offset >= Math.max(0, lastValidOffset - 350); offset -= 10) {
        const $page = await this.paginateToOffset(offset);
        parsePage($page, offset);
        if (relOrc && relExtra && bestRelOrcScore >= 90 && bestRelExtraScore >= 90) {
          console.log(`[e-TCM] PCMGE055 e PCMGE056 Consolidados encontrados no offset ${offset}!`);
          break;
        }
      }
    }

    const collectMultiParts = async (
      selectedDoc: TcmDocItem | undefined,
      docTipo: 'EXTRATO' | 'APLICACAO'
    ): Promise<TcmDocItem[] | undefined> => {
      const selectedPart = selectedDoc && extratoPart(selectedDoc.name);
      if (!selectedDoc || !selectedPart) return undefined;

      const category = selectedDoc.category;
      const parts = new Map<number, TcmDocItem>();
      const collectParts = (offset: number) => {
        let found = false;
        for (const doc of allDocs) {
          if (doc.first !== offset || doc.tipo !== docTipo || doc.category !== category) continue;
          const part = extratoPart(doc.name);
          if (!part || part.base !== selectedPart.base || parts.has(part.number)) continue;
          parts.set(part.number, doc);
          found = true;
        }
        return found;
      };

      collectParts(selectedDoc.first);
      for (const direction of [-10, 10]) {
        for (let offset = selectedDoc.first + direction; offset >= 0; offset += direction) {
          if (!visitedOffsets.has(offset)) parsePage(await this.paginateToOffset(offset), offset, false);
          if (!collectParts(offset)) break;
        }
      }
      return [...parts.entries()].sort(([left], [right]) => left - right).map(([, doc]) => doc);
    };

    const extratoParts = await collectMultiParts(extrato, 'EXTRATO');
    const aplicacaoParts = await collectMultiParts(aplicacao, 'APLICACAO');

    return {
      municipio,
      ano,
      mes,
      extrato,
      extratoParts,
      aplicacao,
      aplicacaoParts,
      relacaoOrcamentaria: relOrc,
      relacaoExtraorcamentaria: relExtra,
      allDocs,
    };
  }
}

export const etcmClient = new EtcmClient();
