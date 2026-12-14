// Validação das ferramentas de ESCRITA, só no SANDBOX da Vindi.
// - Lê a chave de .env.sandbox e nunca a imprime.
// - Força o endereço do sandbox: uma chave de produção é recusada lá, então não há como alterar produção.
// - Cria registros novos marcados "MCP Teste <data>" e só altera esses registros.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const raiz = join(dirname(fileURLToPath(import.meta.url)), "..");
const arq = join(raiz, ".env.sandbox");
if (!existsSync(arq)) {
  console.error("Arquivo .env.sandbox não encontrado (veja o README).");
  process.exit(1);
}
const env = Object.fromEntries(
  readFileSync(arq, "utf8")
    .replace(/^﻿/, "")
    .split(/\r?\n/)
    .map((l) => l.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/))
    .filter(Boolean)
    .map((m) => [m[1], m[2]])
);

const { VINDI_BASE_URL, ...semBase } = process.env;
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [join(raiz, "src", "index.js")],
  env: {
    ...semBase,
    VINDI_API_KEY: env.VINDI_API_KEY,
    VINDI_AMBIENTE: "sandbox",
    VINDI_PERMITIR_ESCRITA: "true",
    VINDI_LOG_AUDITORIA: join(raiz, "logs", "auditoria-sandbox.jsonl"),
    VINDI_ENV_ARQUIVO: "nenhum",
  },
  stderr: "pipe",
});
const c = new Client({ name: "validacao-escrita", version: "1.0.0" });
await c.connect(transport);

const marca = `MCP Teste ${new Date().toISOString().slice(0, 16).replace("T", " ")}`;
const sufixo = Date.now().toString(36);
const linhas = [];
let falhas = 0;

// OK = executou; REGRA = a Vindi conhece a rota mas recusou por regra de negócio (422); FALHA = resto.
async function exec(nome, args, { esperaRegra = false } = {}) {
  const r = await c.callTool({ name: nome, arguments: { ...args, confirm: true } }, undefined, { timeout: 120000 });
  const txt = r.content[0].text;
  if (!r.isError) {
    const d = JSON.parse(txt);
    linhas.push(`OK     ${nome.padEnd(24)} ${d.status}`);
    return d.resposta;
  }
  const status = Number((txt.match(/respondeu (\d{3})/) || [])[1]);
  const regra = status === 422;
  if (!(regra && esperaRegra)) falhas++;
  linhas.push(`${regra ? "REGRA " : "FALHA "} ${nome.padEnd(24)} ${txt.replace(/^Erro: /, "").slice(0, 170)}`);
  return null;
}

const hoje = new Date();
const daqui = (dias) => new Date(hoje.getTime() + dias * 864e5).toISOString().slice(0, 10);

// Produto e plano
const prod = await exec("create_product", { name: `${marca} produto`, code: `mcp-prod-${sufixo}`, pricing_schema: { price: 10, schema_type: "flat" }, status: "active" });
const pid = prod?.product?.id;
if (pid) await exec("update_product", { id: pid, description: "Atualizado pelo teste do MCP" });

const plano = pid
  ? await exec("create_plan", {
      name: `${marca} plano`,
      code: `mcp-plano-${sufixo}`,
      interval: "months",
      interval_count: 1,
      billing_trigger_type: "beginning_of_period",
      plan_items: [{ product_id: pid }],
      status: "active",
    })
  : null;
const planId = plano?.plan?.id;
if (planId) await exec("update_plan", { id: planId, description: "Atualizado pelo teste do MCP" });

// Cliente: prévia, alteração, arquivar e desarquivar
const cli = await exec("create_customer", { name: `${marca} cliente`, email: `mcp.teste.${sufixo}@example.com`, code: `mcp-cli-${sufixo}` });
const cid = cli?.customer?.id;
if (cid) {
  const previa = await c.callTool({ name: "update_customer", arguments: { id: cid, notes: "nota do teste" } });
  const p = JSON.parse(previa.content[0].text);
  const okPrevia = p.previa === true && p.estado_atual?.customer?.id === cid;
  if (!okPrevia) falhas++;
  linhas.push(`${okPrevia ? "OK    " : "FALHA "} ${"prévia update_customer".padEnd(24)} ${okPrevia ? "mostrou o estado atual e não alterou" : previa.content[0].text.slice(0, 150)}`);
  await exec("update_customer", { id: cid, notes: "nota do teste" });
  await exec("archive_customer", { id: cid });
  await exec("unarchive_customer", { id: cid });
}

// Assinatura
let sid;
if (cid && planId) {
  const ass = await exec("create_subscription", { plan_id: planId, customer_id: cid, payment_method_code: "bank_slip", code: `mcp-ass-${sufixo}` });
  sid = ass?.subscription?.id;
}
if (sid) {
  await exec("update_subscription", { id: sid, code: `mcp-ass-${sufixo}-b` });
  await exec("renew_subscription", { id: sid }, { esperaRegra: true });
  await exec("cancel_subscription", { id: sid, cancel_bills: true });
  await exec("reactivate_subscription", { id: sid }, { esperaRegra: true });
  // Mesma operação de antes: precisa ser bloqueada sem repeat e liberada com repeat.
  const bloq = await c.callTool({ name: "cancel_subscription", arguments: { id: sid, cancel_bills: true, confirm: true } });
  const okBloq = bloq.isError && /Bloqueado/.test(bloq.content[0].text);
  if (!okBloq) falhas++;
  linhas.push(`${okBloq ? "OK    " : "FALHA "} ${"bloqueio de repetição".padEnd(24)} ${okBloq ? "repetição barrada sem repeat" : bloq.content[0].text.slice(0, 150)}`);
  await exec("cancel_subscription", { id: sid, cancel_bills: true, repeat: true }, { esperaRegra: true });
}

// Fatura avulsa e cobrança
let bid, chid;
if (cid && pid) {
  const fat = await exec("create_bill", {
    customer_id: cid,
    payment_method_code: "bank_slip",
    bill_items: [{ product_id: pid, amount: 15, description: "Item de teste do MCP" }],
    code: `mcp-fat-${sufixo}`,
    due_at: daqui(5),
  });
  bid = fat?.bill?.id;
  chid = fat?.bill?.charges?.[0]?.id;
}
if (bid) {
  await exec("update_bill", { id: bid, code: `mcp-fat-${sufixo}-b` });
  if (chid) await exec("reissue_charge", { id: chid, payment_method_code: "bank_slip", due_at: daqui(10) }, { esperaRegra: true });
  await exec("charge_bill", { id: bid }, { esperaRegra: true });
  await exec("approve_bill", { id: bid }, { esperaRegra: true });
  if (chid) await exec("refund_charge", { id: chid, amount: 1 }, { esperaRegra: true });
  await exec("cancel_bill", { id: bid });
}

// Limpeza: desativa produto e plano de teste e arquiva o cliente.
if (planId) await exec("update_plan", { id: planId, status: "inactive" });
if (pid) await exec("update_product", { id: pid, status: "inactive" });
if (cid) await exec("archive_customer", { id: cid, repeat: true });

await c.close();
console.log(`Sandbox | registros: "${marca}" | cliente ${cid ?? "-"} | produto ${pid ?? "-"} | plano ${planId ?? "-"} | assinatura ${sid ?? "-"} | fatura ${bid ?? "-"} | cobrança ${chid ?? "-"}\n`);
console.log(linhas.join("\n"));
console.log("\nREGRA = a Vindi reconheceu a operação, mas recusou pela situação do registro (ex.: estornar cobrança não paga).");
console.log(falhas ? `${falhas} falha(s)` : "Nenhuma falha.");
process.exit(0);
