#!/usr/bin/env node
// MCP da Vindi (Qive): leitura e edição da plataforma de recorrência da Vindi.
// Baseado no @codespar/mcp-vindi (MIT, Copyright (c) 2026 CodeSpar). Veja LICENSE-TERCEIROS.md.
//
// Dois modos:
//   - stdio (padrão): para Claude Code, Claude Desktop, Cursor, rodando na mesma máquina.
//   - http (--http ou MCP_TRANSPORTE=http): endereço /mcp com token, para o n8n e outros clientes remotos.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createServer } from "node:http";
import { timingSafeEqual, createHash } from "node:crypto";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { carregarConfig, VindiClient } from "./vindi.js";
import { Guarda } from "./guarda.js";
import { registrarFerramentas } from "./ferramentas.js";

const VERSAO = "1.1.0";

// Lê o .env da pasta do projeto (ou VINDI_ENV_ARQUIVO), sem sobrescrever variáveis já definidas.
// Assim a chave não precisa ir para a configuração do agente. VINDI_ENV_ARQUIVO=nenhum desliga.
const arquivoEnv = process.env.VINDI_ENV_ARQUIVO || join(dirname(fileURLToPath(import.meta.url)), "..", ".env");
if (arquivoEnv !== "nenhum" && existsSync(arquivoEnv)) {
  for (const linha of readFileSync(arquivoEnv, "utf8").replace(/^﻿/, "").split(/\r?\n/)) {
    const m = linha.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}

let cfg;
try {
  cfg = carregarConfig();
} catch (e) {
  console.error(`[mcp-vindi] ${e.message}`);
  process.exit(1);
}

// Cliente e guarda são únicos no processo: o bloqueio de repetição vale entre chamadas HTTP.
const vindi = new VindiClient(cfg);
const guarda = new Guarda(cfg);

function criarServidor() {
  const server = new McpServer(
    { name: "mcp-vindi-qive", version: VERSAO },
    {
      instructions:
        `Acesso à Vindi (ambiente: ${cfg.ambiente}; escrita ${cfg.permitirEscrita ? "habilitada" : "desabilitada"}). ` +
        "Ferramentas list_*/get_* e vindi_get só leem. As demais alteram dados: chame sem confirm para obter a prévia, " +
        "mostre ao usuário e só execute com confirm: true depois do ok dele. Valores monetários vêm como texto. " +
        "Em faturas, cobranças e períodos, filtre por data ou cliente: são milhões de registros.",
    }
  );
  registrarFerramentas(server, vindi, guarda, cfg);
  return server;
}

const modoHttp = process.argv.includes("--http") || (process.env.MCP_TRANSPORTE || "").toLowerCase() === "http";

if (!modoHttp) {
  await criarServidor().connect(new StdioServerTransport());
  console.error(`[mcp-vindi] pronto (stdio) — ambiente ${cfg.ambiente}, escrita ${cfg.permitirEscrita ? "ON" : "OFF"}, base ${cfg.baseUrl}`);
} else {
  iniciarHttp();
}

function iniciarHttp() {
  const token = process.env.MCP_TOKEN || "";
  if (token.length < 32) {
    console.error("[mcp-vindi] Modo HTTP exige MCP_TOKEN com pelo menos 32 caracteres (gere com: node -e \"console.log(require('crypto').randomBytes(32).toString('hex'))\").");
    process.exit(1);
  }
  const porta = Number(process.env.MCP_PORTA || process.env.PORT || 3000);
  const host = process.env.MCP_HOST || "127.0.0.1";
  const limiteCorpo = 1024 * 1024;
  const hashToken = createHash("sha256").update(token).digest();

  const autorizado = (req) => {
    const m = String(req.headers.authorization || "").match(/^Bearer\s+(.+)$/i);
    if (!m) return false;
    // Compara hashes de tamanho fixo em tempo constante.
    return timingSafeEqual(createHash("sha256").update(m[1].trim()).digest(), hashToken);
  };

  const json = (res, status, obj, headers = {}) => {
    res.writeHead(status, { "Content-Type": "application/json", ...headers });
    res.end(JSON.stringify(obj));
  };
  const erroRpc = (res, status, msg) => json(res, status, { jsonrpc: "2.0", error: { code: -32000, message: msg }, id: null });

  const http = createServer(async (req, res) => {
    const caminho = new URL(req.url, "http://localhost").pathname;

    if (caminho === "/health" && req.method === "GET") {
      return json(res, 200, { status: "ok", versao: VERSAO });
    }
    if (caminho !== "/mcp") return json(res, 404, { erro: "Use /mcp" });
    if (!autorizado(req)) {
      console.error(`[mcp-vindi] acesso recusado (token ausente ou inválido) de ${req.socket.remoteAddress}`);
      return erroRpc(res, 401, "Não autorizado: envie Authorization: Bearer <MCP_TOKEN>.");
    }
    // Modo sem sessão: cada POST é independente. GET (fluxo SSE) e DELETE não se aplicam.
    if (req.method !== "POST") return erroRpc(res, 405, "Método não permitido: use POST.");

    let tamanho = 0;
    const partes = [];
    try {
      for await (const parte of req) {
        tamanho += parte.length;
        if (tamanho > limiteCorpo) return erroRpc(res, 413, "Requisição grande demais.");
        partes.push(parte);
      }
    } catch {
      return erroRpc(res, 400, "Falha ao ler a requisição.");
    }
    let corpo;
    try {
      corpo = JSON.parse(Buffer.concat(partes).toString("utf8"));
    } catch {
      return erroRpc(res, 400, "JSON inválido.");
    }

    const server = criarServidor();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => {
      transport.close();
      server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, corpo);
    } catch (e) {
      console.error(`[mcp-vindi] erro ao atender: ${e.message}`);
      if (!res.headersSent) erroRpc(res, 500, "Erro interno.");
    }
  });

  http.listen(porta, host, () => {
    console.error(
      `[mcp-vindi] pronto (http) em http://${host}:${porta}/mcp — ambiente ${cfg.ambiente}, escrita ${cfg.permitirEscrita ? "ON" : "OFF"}`
    );
  });
  const encerrar = () => http.close(() => process.exit(0));
  process.on("SIGTERM", encerrar);
  process.on("SIGINT", encerrar);
}
