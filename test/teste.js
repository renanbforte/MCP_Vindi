// Teste ponta a ponta: sobe a Vindi simulada, inicia o MCP via stdio e chama as ferramentas.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { spawn, spawnSync } from "node:child_process";
import { readFileSync, rmSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import assert from "node:assert/strict";
import { iniciarMock, CHAVE_TESTE } from "./mock-vindi.js";

const raiz = join(dirname(fileURLToPath(import.meta.url)), "..");
const logAuditoria = join(raiz, "test", "tmp-auditoria.jsonl");
if (existsSync(logAuditoria)) rmSync(logAuditoria);

const mock = await iniciarMock();
let falhas = 0;
const resultados = [];

async function conectar(extraEnv = {}) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [join(raiz, "src", "index.js")],
    env: {
      ...process.env,
      VINDI_API_KEY: CHAVE_TESTE,
      VINDI_BASE_URL: mock.url,
      VINDI_PERMITIR_ESCRITA: "true",
      VINDI_LOG_AUDITORIA: logAuditoria,
      VINDI_ENV_ARQUIVO: "nenhum",
      ...extraEnv,
    },
    stderr: "pipe",
  });
  const client = new Client({ name: "teste", version: "1.0.0" });
  await client.connect(transport);
  return client;
}

const json = (r) => JSON.parse(r.content[0].text);
async function caso(nome, fn) {
  try {
    await fn();
    resultados.push(`  OK   ${nome}`);
  } catch (e) {
    falhas++;
    resultados.push(`  FALHA ${nome}\n        ${e.message}`);
  }
}

const c = await conectar();

await caso("lista as ferramentas (leitura e escrita, com anotações)", async () => {
  const { tools } = await c.listTools();
  const nomes = tools.map((t) => t.name);
  for (const n of ["list_customers", "get_customer", "update_customer", "cancel_subscription", "refund_charge", "vindi_get"]) assert.ok(nomes.includes(n), n);
  assert.ok(!nomes.includes("create_payment_profile"), "não expõe cadastro de cartão");
  assert.equal(tools.find((t) => t.name === "get_bill").annotations.readOnlyHint, true);
  assert.equal(tools.find((t) => t.name === "cancel_bill").annotations.destructiveHint, true);
  assert.ok(tools.find((t) => t.name === "update_customer").inputSchema.properties.confirm);
});
const totalFerramentas = (await c.listTools()).tools.length;

await caso("list_customers filtra por code e devolve total", async () => {
  const r = json(await c.callTool({ name: "list_customers", arguments: { code: "CLI-2" } }));
  assert.equal(r.total, 1);
  assert.equal(r.itens[0].name, "Loja Fictícia ME");
  assert.equal(mock.chamadas.at(-1).query.query, "code=CLI-2");
});

await caso("list_plans repete após 429 e busca todas as páginas", async () => {
  const r = json(await c.callTool({ name: "list_plans", arguments: { all_pages: true } }));
  assert.equal(r.itens_retornados, 60);
  assert.equal(r.truncado, false);
});

await caso("get_customer de ID inexistente devolve erro legível", async () => {
  const r = await c.callTool({ name: "get_customer", arguments: { id: 999 } });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /404.*id.*não encontrado/);
});

await caso("update_customer sem confirm só mostra prévia e não altera", async () => {
  const antes = mock.chamadas.length;
  const r = json(await c.callTool({ name: "update_customer", arguments: { id: 1, email: "novo@exemplo.test" } }));
  assert.equal(r.previa, true);
  assert.equal(r.estado_atual.customer.email, "financeiro@exemplo.test");
  assert.deepEqual(r.corpo, { email: "novo@exemplo.test" });
  assert.ok(mock.chamadas.slice(antes).every((x) => x.metodo === "GET"), "prévia só faz GET");
  assert.equal(mock.db.customers[0].email, "financeiro@exemplo.test");
});

await caso("update_customer com confirm altera e grava auditoria", async () => {
  const r = json(await c.callTool({ name: "update_customer", arguments: { id: 1, email: "novo@exemplo.test", confirm: true } }));
  assert.equal(r.executado, true);
  assert.equal(mock.db.customers[0].email, "novo@exemplo.test");
  const linhas = readFileSync(logAuditoria, "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(linhas.at(-1).ferramenta, "update_customer");
  assert.equal(linhas.at(-1).ok, true);
});

await caso("repetição idêntica é bloqueada; repeat: true libera", async () => {
  const bloqueado = await c.callTool({ name: "update_customer", arguments: { id: 1, email: "novo@exemplo.test", confirm: true } });
  assert.equal(bloqueado.isError, true);
  assert.match(bloqueado.content[0].text, /Bloqueado/);
  const liberado = json(await c.callTool({ name: "update_customer", arguments: { id: 1, email: "novo@exemplo.test", confirm: true, repeat: true } }));
  assert.equal(liberado.executado, true);
});

await caso("create_customer com campo extra e erro 422 da Vindi", async () => {
  const ok = json(await c.callTool({ name: "create_customer", arguments: { name: "Cliente Novo Teste", registry_code: "12345678000100", extra: { notes: "via MCP" }, confirm: true } }));
  assert.equal(ok.resposta.customer.notes, "via MCP");
  const linha = readFileSync(logAuditoria, "utf8").trim().split("\n").map(JSON.parse).at(-1);
  assert.equal(linha.corpo.registry_code, "**********0100", "CPF/CNPJ mascarado na auditoria");
  const r422 = await c.callTool({ name: "create_customer", arguments: { name: "", confirm: true } });
  assert.equal(r422.isError, true);
  assert.match(r422.content[0].text, /422.*campo "name".*em branco/);
});

await caso("cancel_subscription envia cancel_bills na URL", async () => {
  mock.db.subscriptions = [{ id: 5, status: "active" }];
  json(await c.callTool({ name: "cancel_subscription", arguments: { id: 5, cancel_bills: true, confirm: true } }));
  const ch = mock.chamadas.at(-1);
  assert.equal(ch.metodo, "DELETE");
  assert.equal(ch.caminho, "/api/v1/subscriptions/5");
  assert.equal(ch.query.cancel_bills, "true");
});

await caso("refund_charge parcial envia amount no corpo", async () => {
  json(await c.callTool({ name: "refund_charge", arguments: { id: 100, amount: 50, confirm: true } }));
  const ch = mock.chamadas.at(-1);
  assert.equal(ch.caminho, "/api/v1/charges/100/refund");
  assert.deepEqual(ch.corpo, { amount: 50 });
});

await caso("vindi_get recusa caminho com ..", async () => {
  const r = await c.callTool({ name: "vindi_get", arguments: { path: "/../admin" } });
  assert.equal(r.isError, true);
});

await c.close();

await caso("com VINDI_PERMITIR_ESCRITA=false, escrita é recusada e leitura funciona", async () => {
  const ro = await conectar({ VINDI_PERMITIR_ESCRITA: "false" });
  const w = await ro.callTool({ name: "cancel_bill", arguments: { id: 10, confirm: true } });
  assert.equal(w.isError, true);
  assert.match(w.content[0].text, /Escrita desativada/);
  assert.equal(mock.db.bills[0].status, "pending");
  const r = json(await ro.callTool({ name: "get_bill", arguments: { id: 10 } }));
  assert.equal(r.bill.id, 10);
  await ro.close();
});

// ---------- Modo HTTP (como o n8n se conecta) ----------
const TOKEN = "t".repeat(16) + "0123456789abcdef0123456789abcdef";
const PORTA = 38000 + Math.floor(Math.random() * 1000);
const envHttp = {
  ...process.env,
  VINDI_API_KEY: CHAVE_TESTE,
  VINDI_BASE_URL: mock.url,
  VINDI_PERMITIR_ESCRITA: "true",
  VINDI_LOG_AUDITORIA: logAuditoria,
  VINDI_ENV_ARQUIVO: "nenhum",
  MCP_PORTA: String(PORTA),
};

await caso("modo HTTP não sobe sem MCP_TOKEN forte", async () => {
  const r = spawnSync(process.execPath, [join(raiz, "src", "index.js"), "--http"], { env: { ...envHttp, MCP_TOKEN: "curto" }, encoding: "utf8", timeout: 10000 });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /MCP_TOKEN/);
});

const proc = spawn(process.execPath, [join(raiz, "src", "index.js"), "--http"], { env: { ...envHttp, MCP_TOKEN: TOKEN } });
await new Promise((ok, falha) => {
  const t = setTimeout(() => falha(new Error("servidor HTTP não subiu")), 10000);
  proc.stderr.on("data", (d) => String(d).includes("pronto (http)") && (clearTimeout(t), ok()));
});
const base = `http://127.0.0.1:${PORTA}`;

await caso("HTTP: /health responde sem token", async () => {
  const r = await fetch(`${base}/health`);
  assert.equal(r.status, 200);
});

await caso("HTTP: /mcp recusa sem token e com token errado", async () => {
  const corpo = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
  const h = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
  assert.equal((await fetch(`${base}/mcp`, { method: "POST", headers: h, body: corpo })).status, 401);
  assert.equal((await fetch(`${base}/mcp`, { method: "POST", headers: { ...h, Authorization: "Bearer errado" }, body: corpo })).status, 401);
});

const clienteHttp = async () => {
  const cli = new Client({ name: "n8n-simulado", version: "1.0.0" });
  await cli.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${TOKEN}` } } }));
  return cli;
};

await caso("HTTP: lista as ferramentas e consulta com token", async () => {
  const h = await clienteHttp();
  const { tools } = await h.listTools();
  assert.equal(tools.length, totalFerramentas);
  const r = json(await h.callTool({ name: "list_customers", arguments: { code: "CLI-2" } }));
  assert.equal(r.itens[0].code, "CLI-2");
  await h.close();
});

await caso("HTTP: prévia, execução e bloqueio de repetição entre conexões diferentes", async () => {
  const h1 = await clienteHttp();
  const p = json(await h1.callTool({ name: "update_customer", arguments: { id: 2, notes: "via n8n" } }));
  assert.equal(p.previa, true);
  const e = json(await h1.callTool({ name: "update_customer", arguments: { id: 2, notes: "via n8n", confirm: true } }));
  assert.equal(e.executado, true);
  await h1.close();
  const h2 = await clienteHttp();
  const b = await h2.callTool({ name: "update_customer", arguments: { id: 2, notes: "via n8n", confirm: true } });
  assert.equal(b.isError, true);
  assert.match(b.content[0].text, /Bloqueado/);
  await h2.close();
});

proc.kill();
mock.fechar();
rmSync(logAuditoria, { force: true });
console.log(`${totalFerramentas} ferramentas expostas\n` + resultados.join("\n"));
console.log(falhas ? `\n${falhas} falha(s)` : "\nTodos os testes passaram.");
process.exit(falhas ? 1 : 0);
