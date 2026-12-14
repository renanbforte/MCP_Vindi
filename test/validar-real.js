// Validação contra a Vindi REAL, só leitura.
// - Lê a chave do arquivo .env (ou de VINDI_API_KEY) e nunca a imprime.
// - Força VINDI_PERMITIR_ESCRITA=false: nenhuma alteração é possível.
// - Imprime só status, totais e NOMES de campos — nenhum valor (nome, e-mail, CPF/CNPJ etc.).
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const raiz = join(dirname(fileURLToPath(import.meta.url)), "..");
const envArq = join(raiz, ".env");
const env = {};
if (existsSync(envArq)) {
  for (const linha of readFileSync(envArq, "utf8").replace(/^﻿/, "").split(/\r?\n/)) {
    const m = linha.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
    if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}
const chave = process.env.VINDI_API_KEY || env.VINDI_API_KEY;
if (!chave || chave.startsWith("coloque-aqui")) {
  console.error("Chave não encontrada. Crie o arquivo .env com VINDI_API_KEY (veja o README).");
  process.exit(1);
}
const ambiente = process.env.VINDI_AMBIENTE || env.VINDI_AMBIENTE || "sandbox";

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [join(raiz, "src", "index.js")],
  env: {
    ...process.env,
    VINDI_API_KEY: chave,
    VINDI_AMBIENTE: ambiente,
    VINDI_PERMITIR_ESCRITA: "false",
    VINDI_ENV_ARQUIVO: "nenhum",
    ...(process.env.VINDI_BASE_URL ? { VINDI_BASE_URL: process.env.VINDI_BASE_URL } : {}),
  },
  stderr: "pipe",
});
const c = new Client({ name: "validacao", version: "1.0.0" });
await c.connect(transport);

// Remove qualquer valor de uma mensagem de erro, mantendo status e nomes de campo.
const errCurto = (t) => t.replace(/: \{.*$/s, "").slice(0, 160);
const linhas = [];
let falhas = 0;
const registrar = (ok, nome, detalhe) => {
  if (!ok) falhas++;
  linhas.push(`${ok ? "OK   " : "FALHA"} ${nome.padEnd(48)} ${detalhe}`);
};

async function chamar(nome, args = {}) {
  const t = Date.now();
  process.stderr.write(`… ${nome} ${args.status ?? args.path ?? ""}`);
  let r;
  try {
    r = await c.callTool({ name: nome, arguments: args }, undefined, { timeout: 180000 });
  } catch (e) {
    process.stderr.write(` ERRO ${e.message}\n`);
    return { erro: `sem resposta: ${e.message}` };
  }
  process.stderr.write(` ${Date.now() - t}ms\n`);
  if (r.isError) return { erro: errCurto(r.content[0].text) };
  return { dados: JSON.parse(r.content[0].text) };
}

const primeiroId = {};
const listas = {
  list_customers: "get_customer",
  list_subscriptions: "get_subscription",
  list_bills: "get_bill",
  list_charges: "get_charge",
  list_plans: "get_plan",
  list_products: "get_product",
  list_invoices: "get_invoice",
  list_payment_profiles: null,
  list_payment_methods: null,
};

for (const [lista, get] of Object.entries(listas)) {
  const { dados, erro } = await chamar(lista, { per_page: 1 });
  if (erro) {
    registrar(false, lista, erro);
    continue;
  }
  const item = Array.isArray(dados.itens) ? dados.itens[0] : undefined;
  registrar(true, lista, `total=${dados.total ?? "?"} campos=[${item ? Object.keys(item).slice(0, 8).join(",") : "sem itens"}]`);
  if (get && item?.id) primeiroId[get] = item.id;
}

for (const [get, idv] of Object.entries(primeiroId)) {
  const { dados, erro } = await chamar(get, { id: idv });
  registrar(!erro, get, erro ?? `chave=${Object.keys(dados)[0]}`);
}

// Valores de status aceitos nos filtros.
const filtros = {
  list_customers: ["active", "inactive", "archived"],
  list_subscriptions: ["active", "canceled", "expired", "future"],
  list_bills: ["pending", "paid", "canceled", "review", "scheduled"],
  list_charges: ["pending", "paid", "canceled", "processing", "fraud_review"],
  list_invoices: ["success", "processing", "scheduled", "canceled"],
};
const comData = { list_charges: "created_at>=2026-11-01", list_bills: "created_at>=2026-11-01" };
for (const [lista, valores] of Object.entries(filtros)) {
  for (const status of valores) {
    const { dados, erro } = await chamar(lista, { status, per_page: 1, query: comData[lista] });
    registrar(!erro, `${lista} status=${status}`, erro ?? `total=${dados.total ?? "?"}`);
  }
}

// Busca livre, ordenação, várias páginas e consulta genérica.
{
  const { dados, erro } = await chamar("list_customers", { query: "created_at>=2020-01-01", sort_by: "id", sort_order: "desc", per_page: 1 });
  registrar(!erro, "list_customers query+ordenação", erro ?? `total=${dados.total}`);
}
{
  const { dados, erro } = await chamar("list_plans", { all_pages: true });
  registrar(!erro, "list_plans all_pages", erro ?? `itens=${dados.itens_retornados} total=${dados.total} truncado=${dados.truncado}`);
}
for (const caminho of ["/issues", "/merchant_users"]) {
  const { dados, erro } = await chamar("vindi_get", { path: caminho, params: { per_page: 1 } });
  registrar(!erro, `vindi_get ${caminho}`, erro ?? `total=${dados.total ?? "?"}`);
}

// Escrita tem de estar bloqueada.
{
  const r = await c.callTool({ name: "cancel_bill", arguments: { id: 1, confirm: true } });
  registrar(r.isError && /Escrita desativada/.test(r.content[0].text), "escrita bloqueada (cancel_bill)", r.isError ? "recusada, nada alterado" : "ATENÇÃO: não foi recusada");
}

await c.close();
console.log(`Ambiente: ${ambiente} | escrita: desligada\n`);
console.log(linhas.join("\n"));
console.log(falhas ? `\n${falhas} item(ns) com falha` : "\nTudo certo.");
process.exit(0);
