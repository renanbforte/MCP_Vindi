// Travas de segurança para escrita: auditoria em arquivo e bloqueio de repetição acidental.
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { createHash } from "node:crypto";

const SENSIVEIS = /card_number|card_cvv|cvv|password|senha|token|api_key|secret/i;
const PESSOAIS = /registry_code|cpf|cnpj|^number$|phone/i;

export function mascarar(valor, chave = "") {
  if (Array.isArray(valor)) return valor.map((v) => mascarar(v, chave));
  if (valor && typeof valor === "object") {
    return Object.fromEntries(Object.entries(valor).map(([k, v]) => [k, mascarar(v, k)]));
  }
  if (valor === null || valor === undefined) return valor;
  if (SENSIVEIS.test(chave)) return "***";
  if (PESSOAIS.test(chave)) {
    const s = String(valor);
    return s.length > 4 ? "*".repeat(s.length - 4) + s.slice(-4) : "***";
  }
  return valor;
}

export class Guarda {
  constructor(cfg) {
    this.cfg = cfg;
    this.arquivo = resolve(cfg.arquivoAuditoria);
    this.recentes = new Map(); // assinatura -> timestamp ms
  }

  assinatura(op) {
    return createHash("sha256")
      .update(JSON.stringify([op.ferramenta, op.metodo, op.caminho, op.query ?? null, op.corpo ?? null]))
      .digest("hex");
  }

  // Retorna os segundos desde a última execução idêntica, ou null.
  repetidaHa(op) {
    const ts = this.recentes.get(this.assinatura(op));
    if (!ts) return null;
    const seg = (Date.now() - ts) / 1000;
    return seg <= this.cfg.janelaDuplicidadeSeg ? Math.round(seg) : null;
  }

  marcar(op) {
    this.recentes.set(this.assinatura(op), Date.now());
  }

  auditar(registro) {
    const linha = JSON.stringify({
      quando: new Date().toISOString(),
      ambiente: this.cfg.ambiente,
      ...registro,
      corpo: mascarar(registro.corpo),
    });
    try {
      mkdirSync(dirname(this.arquivo), { recursive: true });
      appendFileSync(this.arquivo, linha + "\n", "utf8");
    } catch (e) {
      // Não derruba a operação, mas avisa no stderr (o stdout é do protocolo MCP).
      console.error(`[mcp-vindi] Falha ao gravar auditoria em ${this.arquivo}: ${e.message}`);
    }
  }
}
