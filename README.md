# Extrator Contábil e-TCM

Aplicação web local-first para coleta mensal automatizada no portal **e-TCM Bahia (SIGA)** e recorte inteligente de extratos bancários multipágina por conta alvo, voltada a rotinas de prestação de contas municipal (FMAS, FMS, FME e Prefeituras).

## Visão Geral

Nos relatórios consolidados publicados no e-TCM, um único arquivo PDF mensal costuma reunir extratos de dezenas de contas bancárias em sequência. Esta ferramenta resolve duas etapas críticas da conferência contábil:

1. **Coleta automatizada no e-TCM**: consulta os 12 meses de um exercício financeiro diretamente no portal público do TCM-BA, identificando e baixando os quatro tipos documentais obrigatórios:
   - **Extrato Conta Corrente (`PCMGE021`)**: `EXTRATOS - FMAS` / `EXTRATO CC`
   - **Extrato de Aplicação Financeira (`APL`)**: `APL - FMAS`
   - **Relação de Pagamentos Orçamentários (`PCMGE056`)**: consolidada
   - **Relação de Pagamentos Extraorçamentários (`PCMGE055`)**: consolidada
2. **Recorte multipágina por conta bancária**: lê o texto de todas as páginas via `pdfjs-dist`, detecta a conta alvo normalizada (ex.: `14373-1`, `35829-0`), acompanha a paginação interna do relatório (`1/N` até `N/N`) e anexa opcionalmente a folha de **Conciliação Bancária SIAFIC** e páginas finais contendo apenas rodapé.

---

## Capturas de Tela

### Bancada Mestre-Detalhe e Seleção de Parâmetros

Na barra superior o usuário seleciona **Município** e **Ano** (carregados dinamicamente do e-TCM), **Unidade Gestora** e **Conta Alvo**. A coluna esquerda exibe o andamento das 12 competências por meio de indicadores de 4 pontos (um por tipo documental).

![Bancada principal do Extrator Contábil e-TCM](docs/screenshots/01-bancada-principal.png)

### Conferência de Páginas Extraídas e Catálogo de Contas

Após a coleta ou envio manual de PDFs, o sistema popula o **Catálogo de Contas** automaticamente e exibe, no painel direito, as miniaturas das páginas recortadas com marcação de `Início (1/N)`, `Continuação (k/N)` e `Conciliação`, além de modal de zoom em alta resolução e exportação individual ou em pacote `.ZIP`.

![Conferência de páginas extraídas e catálogo de contas](docs/screenshots/02-conferencia-paginas.png)

### Relações de Pagamento Consolidadas (`PCMGE056` e `PCMGE055`)

Na parte inferior da grade do mês, os cartões de **Relação Orçamentária (`PCMGE056`)** e **Relação Extraorçamentária (`PCMGE055`)** ficam disponíveis com abertura direta do PDF consolidado e inclusão automática nos pacotes `.ZIP`.

![Cartões das relações de pagamento orçamentária e extraorçamentária](docs/screenshots/03-relacoes-pagamento.png)

### Inspeção em Alta Resolução e Texto Extraído

Ao clicar em qualquer miniatura de página, o modal de zoom exibe a página renderizada em alta definição junto aos metadados (banco, agência, paginação do relatório e competência), além de permitir alternar para a visualização do texto bruto extraído pelo `pdfjs-dist`.

![Modal de zoom em alta resolução da página extraída](docs/screenshots/04-modal-zoom.png)

---

## Referência do Scraper (Base e-TCM)

O cliente de integração com o portal do Tribunal de Contas dos Municípios do Estado da Bahia (`src/server/etcmClient.ts`) foi construído tomando como referência arquitetural o projeto de código aberto:

- **Dados Abertos de Feira — `tcm-ba`**: https://github.com/DadosAbertosDeFeira/tcm-ba

A partir da análise do fluxo JSF/Seam documentado naquele repositório, a aplicação reproduz a navegação de sessão em `https://e.tcm.ba.gov.br/epp/ConsultaPublica/listView.seam` com controle de cookies, extração e atualização contínua de `javax.faces.ViewState`, requisições `partial/ajax` para seleção encadeada de município, unidade jurisdicionada, periodicidade mensal (`2`), ano, mês e paginação da tabela de documentos, além do download direto via `https://e.tcm.ba.gov.br/epp/PdfReadOnly/downloadDocumento.seam` com validação de integridade (`%PDF-` e `%%EOF`).

---

## Tecnologias Utilizadas

### Frontend
- **React** `18.3.1` + **React DOM** `18.3.1`
- **TypeScript** `~5.6.2`
- **Vite** `^6.0.1` (`@vitejs/plugin-react` `^4.3.4`)
- **pdfjs-dist** `^4.8.69`: extração de texto por página e renderização de miniaturas e visualizações em alta resolução no navegador.
- **pdf-lib** `^1.17.1`: recorte, composição e mesclagem de páginas PDF em memória sem perda vetorial.
- **JSZip** `^3.10.1`: geração de pacotes `.ZIP` mensais e anuais divididos em pastas por tipo documental.
- **Lucide React** `^0.468.0`: ícones de interface.

### Backend Local (Middleware Vite / Node.js)
- **Node.js** (`http`, `fs`, `path`, `fetch` nativo) acoplado ao servidor de desenvolvimento do Vite via plugin (`vite.config.ts`).
- **Cheerio** `^1.2.0`: parsing de HTML e respostas XML `partial/ajax` do portal JSF/Seam do e-TCM.

---

## Estrutura do Projeto

```text
extrator-contas-pdf/
├── index.html                        # Entrada HTML e fontes (Inter e JetBrains Mono)
├── package.json                      # Dependências e scripts de build/dev
├── vite.config.ts                    # Configuração Vite e registro do middleware /api/tcm
├── docs/
│   └── screenshots/                  # Capturas de tela utilizadas na documentação
└── src/
    ├── main.tsx                      # Bootstrap da aplicação React
    ├── App.tsx                       # Interface Mestre-Detalhe, estado e fluxos de exportação
    ├── styles.css                    # Folha de estilos da bancada diurna
    ├── types.ts                      # Interfaces TypeScript (páginas, documentos, pacotes)
    ├── components/
    │   ├── PageThumbnailCard.tsx     # Cartão de miniatura com renderização lazy e seleção manual
    │   └── PageZoomModal.tsx         # Modal de inspeção em alta resolução e texto bruto extraído
    ├── utils/
    │   └── pdfEngine.ts              # Motor de parsing, detecção de contas, recorte e ZIP
    └── server/
        ├── etcmClient.ts             # Cliente HTTP/JSF do e-TCM Bahia e classificador documental
        └── tcmApi.ts                 # Rotas REST locais (/api/tcm/*) e cache em disco
```

---

## Requisitos e Execução Local

### Pré-requisitos
- **Node.js** `18.x` ou superior (com `fetch` nativo habilitado)
- **npm** `9.x` ou superior

### Instalação e Inicialização

```bash
git clone <url-do-repositorio>
cd extrator-contas-pdf
npm install
npm run dev
```

Por padrão (`package.json`), o servidor sobe em `http://localhost:5173`. Para definir outra porta:

```bash
npx vite --port 5175 --host
```

### Build de Produção

```bash
npm run build
```

Os arquivos estáticos são gerados em `dist/`. Como a coleta do e-TCM depende do middleware Node em `src/server/tcmApi.ts` para contornar restrições de CORS e gerenciar sessão/cookies do portal JSF, em ambiente de produção recomenda-se expor `handleTcmApi` em um servidor Node/Express ou manter o servidor Vite/Node ativo junto aos estáticos.

---

## Referência da API Local (`/api/tcm/*`)

Desenvolvedores que desejem reaproveitar apenas o módulo de coleta do e-TCM em outros projetos podem importar `handleTcmApi` (`src/server/tcmApi.ts`) ou diretamente a instância `etcmClient` (`src/server/etcmClient.ts`).

### 1. `GET /api/tcm/status`
Verifica se o middleware do e-TCM está ativo e informa o diretório de cache em uso.

**Resposta (`200 OK`):**
```json
{
  "status": "online",
  "cacheDir": ".../public/tcm-cache",
  "time": "2026-12-17T13:00:00.000Z"
}
```

### 2. `GET /api/tcm/options`
Consulta o portal `listView.seam` do e-TCM e retorna a lista atualizada de todos os municípios disponíveis e os anos de prestação de contas (com cache em memória no processo).

**Resposta (`200 OK`):**
```json
{
  "municipios": ["ABAIRA", "ABARE", "ACAJUTIBA", "..."],
  "anos": ["2026", "2025", "2024", "2023", "..."]
}
```

### 3. `POST /api/tcm/search-month`
Abre sessão no e-TCM para o município, unidade gestora, ano e mês informados, varre todas as páginas da tabela de resultados e classifica os documentos encontrados.

**Corpo da requisição (`application/json`):**

| Parâmetro   | Tipo     | Obrigatório | Padrão | Descrição |
|-------------|----------|-------------|--------|-----------|
| `municipio` | `string` | Sim         | —      | Nome do município conforme lista do e-TCM (ex.: `"MONTE SANTO"`). |
| `mes`       | `string` | Sim         | —      | Mês da competência (`"1"` a `"12"` ou `"01"` a `"12"`). |
| `ano`       | `string` | Sim         | —      | Exercício financeiro (ex.: `"2024"`). |
| `unidade`   | `string` | Não         | `"FMAS"` | Unidade gestora: `"FMAS"`, `"FMS"` ou `"Prefeitura"`. |

**Resposta (`200 OK`):** retorna `extrato`, `extratoParts`, `aplicacao`, `aplicacaoParts`, `relacaoOrcamentaria`, `relacaoExtraorcamentaria` e `allDocs` contendo `formId`, `first` (offset de paginação na tabela), `category`, `name`, `insertedBy`, `insertedDate` e `tipo`.

### 4. `POST /api/tcm/download-doc`
Baixa o PDF correspondente ao `formId` (respeitando o offset `first` quando o documento está em páginas subsequentes da tabela do e-TCM), valida a assinatura `%PDF-` / `%%EOF` e salva em `public/tcm-cache/<municipio>/<ano>/<mes>/<fileName>`.

**Corpo da requisição (`application/json`):**

| Parâmetro   | Tipo     | Obrigatório | Padrão   | Descrição |
|-------------|----------|-------------|----------|-----------|
| `formId`    | `string` | Sim         | —        | Identificador do botão/formulário JSF retornado por `search-month`. |
| `fileName`  | `string` | Sim         | —        | Nome do arquivo para gravação no cache local. |
| `municipio` | `string` | Sim         | —        | Nome do município. |
| `ano`       | `string` | Sim         | —        | Ano do exercício. |
| `mes`       | `string` | Sim         | —        | Mês da competência (`"01"` a `"12"`). |
| `tipo`      | `string` | Sim         | —        | Categoria (`EXTRATO`, `APLICACAO`, `RELACAO_ORCAMENTARIA`, `RELACAO_EXTRAORCAMENTARIA`). |
| `unidade`   | `string` | Não         | `"FMAS"` | Unidade gestora da sessão. |
| `first`     | `number` | Não         | `0`      | Offset da página da tabela no e-TCM onde o item foi localizado. |

**Resposta (`200 OK`):**
```json
{
  "success": true,
  "cached": false,
  "size": 1048576,
  "relativePath": "/api/tcm/cached-pdf?municipio=MONTE%20SANTO&ano=2024&mes=01&fileName=...",
  "fileName": "[01-2024][EXT] EXTRATO - FMAS.pdf",
  "tipo": "EXTRATO"
}
```

### 5. `GET /api/tcm/cached-pdf`
Serve um PDF armazenado em `public/tcm-cache` com validação de integridade (`hasCompletePdfBytes`) e `Cache-Control: no-store`.

**Query params:** `municipio`, `ano`, `mes`, `fileName`.

### 6. `GET /api/tcm/local-inventory` e `GET /api/tcm/serve-local-pdf`
- `GET /api/tcm/local-inventory`: varre a pasta `Downloads` do usuário (`USERPROFILE/Downloads`) em busca de arquivos `.pdf` compatíveis com os classificadores do e-TCM. *(Observação de compatibilidade: no estado atual, `src/server/tcmApi.ts` utiliza `process.env.USERPROFILE` — padrão Windows; em ambientes Linux ou macOS, ajuste para `process.env.HOME` ou `os.homedir()`).*
- `GET /api/tcm/serve-local-pdf?filePath=<caminho>`: transmite o arquivo local para o navegador.

---

## Parâmetros e Regras do Motor de Recorte (`src/utils/pdfEngine.ts`)

O motor de análise de PDFs opera inteiramente no navegador e utiliza os seguintes parâmetros configuráveis na interface:

- **Normalização de conta (`normalizeAccountNumber`)**: remove zeros à esquerda e padroniza separadores para comparar contas em formatos distintos (ex.: `000035829-0` e `35829-0`).
- **Rastreamento de relatório (`1/N` até `N/N`)**: obrigatório. Quando a página inicial de uma conta é localizada, as páginas seguintes são incluídas até o fechamento do contador de páginas do relatório ou troca de conta.
- **`includeConciliacao` (padrão: `true`)**: inclui a folha de Conciliação Bancária SIAFIC associada à conta logo após o encerramento do extrato.
- **`includeTrailingBlank` (padrão: `true`)**: mantém a última folha do bloco quando ela contém apenas rodapé/totais, preservando a integridade numérica do documento (`N/N`).

---

## Cache Local e Publicação no GitHub

Os PDFs baixados durante o uso são armazenados em `public/tcm-cache/`. Antes de publicar o repositório no GitHub, certifique-se de que `public/tcm-cache/` e `dist/` estejam listados no `.gitignore` para não versionar documentos contábeis locais ou arquivos de build.

## Licença

Este projeto está licenciado sob a licença MIT — consulte o arquivo [LICENSE](LICENSE) para mais detalhes.
