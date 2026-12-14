// Cliente HTTP da API de Recorrência da Vindi (v1).
// Autenticação: Basic, com a chave de API como usuário e senha vazia.

export const BASES = {
  sandbox: "https://sandbox-app.vindi.com.br/api/v1",
  producao: "https://app.vindi.com.br/api/v1",
};

export function carregarConfig(env = process.env) {
  const ambiente = (env.VINDI_AMBIENTE || "sandbox").toLowerCase();
  if (!BASES[ambiente]) {
    throw new Error(`VINDI_AMBIENTE inválido: "${ambiente}". Use "sandbox" ou "producao".`);
  }
  const apiKey = env.VINDI_API_KEY || "";
  if (!apiKey) {
    throw new Error("VINDI_API_KEY não definida. Gere a chave em Configurações > Dados da empresa > Chaves de acesso.");
  }
  return {
    ambiente,
    apiKey,
    baseUrl: (env.VINDI_BASE_URL || BASES[ambiente]).replace(/\/+$/, ""),
    permitirEscrita: String(env.VINDI_PERMITIR_ESCRITA || "false").toLowerCase() === "true",
    arquivoAuditoria: env.VINDI_LOG_AUDITORIA || "logs/auditoria-vindi.jsonl",
    janelaDuplicidadeSeg: Number(env.VINDI_JANELA_DUPLICIDADE_SEG || 120),
    // Abaixo dos 60 s que muitos clientes MCP esperam por ferramenta.
    timeoutMs: Number(env.VINDI_TIMEOUT_MS || 45000),
  };
}

export class VindiError extends Error {
  constructor(status, corpo) {
    super(formatarErro(status, corpo));
    this.status = status;
    this.corpo = corpo;
  }
}

function formatarErro(status, corpo) {
  // Formato usual da Vindi: { errors: [{ id, parameter, message }] }
  if (corpo && Array.isArray(corpo.errors) && corpo.errors.length) {
    const itens = corpo.errors.map((e) =>
      [e.parameter && `campo "${e.parameter}"`, e.message || e.id].filter(Boolean).join(": ")
    );
    return `Vindi respondeu ${status}: ${itens.join("; ")}`;
  }
  const texto = typeof corpo === "string" ? corpo : JSON.stringify(corpo);
  return `Vindi respondeu ${status}${texto ? `: ${texto.slice(0, 1000)}` : ""}`;
}

const espera = (ms) => new Promise((r) => setTimeout(r, ms));

export class VindiClient {
  constructor(cfg, fetchImpl = globalThis.fetch) {
    this.cfg = cfg;
    this.fetch = fetchImpl;
    this.auth = "Basic " + Buffer.from(`${cfg.apiKey}:`).toString("base64");
  }

  url(caminho, query) {
    if (!caminho.startsWith("/") || caminho.includes("..")) {
      throw new Error(`Caminho inválido: ${caminho}`);
    }
    const u = new URL(this.cfg.baseUrl + caminho);
    for (const [k, v] of Object.entries(query || {})) {
      if (v !== undefined && v !== null && v !== "") u.searchParams.set(k, String(v));
    }
    return u;
  }

  // Retorna { status, dados, total, porPagina }.
  // GET é repetido em 429/5xx; escrita só é repetida em 429 (a Vindi recusou, nada foi feito).
  async request(metodo, caminho, { query, corpo } = {}) {
    const url = this.url(caminho, query);
    const maxTentativas = 4;
    for (let tentativa = 1; ; tentativa++) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), this.cfg.timeoutMs);
      let res;
      try {
        res = await this.fetch(url, {
          method: metodo,
          headers: {
            Authorization: this.auth,
            "Content-Type": "application/json",
            Accept: "application/json",
            "User-Agent": "mcp-vindi-qive/1.0",
          },
          body: corpo === undefined ? undefined : JSON.stringify(corpo),
          signal: ctrl.signal,
        });
      } catch (e) {
        clearTimeout(timer);
        // Tempo esgotado não é repetido: a consulta é pesada e repetir só multiplica a espera.
        if (e.name === "AbortError") {
          throw new Error(
            `Tempo esgotado (${Math.round(this.cfg.timeoutMs / 1000)} s): a Vindi demorou demais, em geral por um filtro que casa com milhões de registros. ` +
              "Restrinja a busca, por exemplo com data na query (paid_at>=2026-12-01) ou por customer_id."
          );
        }
        if (metodo === "GET" && tentativa < maxTentativas) {
          await espera(500 * 2 ** tentativa);
          continue;
        }
        throw new Error(`Falha de rede: ${e.message}`);
      }
      clearTimeout(timer);

      const podeRepetir =
        tentativa < maxTentativas && (res.status === 429 || (metodo === "GET" && res.status >= 500));
      if (podeRepetir) {
        // A Vindi informa Rate-Limit-Limit / Rate-Limit-Remaining / Rate-Limit-Reset (epoch em segundos).
        const retryAfter = Number(res.headers.get("retry-after"));
        const reset = Number(res.headers.get("rate-limit-reset"));
        const ateReset = reset > 0 ? reset * 1000 - Date.now() + 500 : 0;
        const ms = retryAfter > 0 ? retryAfter * 1000 : ateReset > 0 ? ateReset : 1000 * 2 ** tentativa;
        await espera(Math.min(30000, ms));
        continue;
      }

      const texto = await res.text();
      let dados = null;
      if (texto) {
        try {
          dados = JSON.parse(texto);
        } catch {
          dados = texto;
        }
      }
      if (!res.ok) throw new VindiError(res.status, dados);
      const total = res.headers.get("total");
      const porPagina = res.headers.get("per-page");
      return {
        status: res.status,
        dados,
        total: total === null ? undefined : Number(total),
        porPagina: porPagina === null ? undefined : Number(porPagina),
      };
    }
  }
}
