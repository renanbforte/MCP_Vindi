#!/usr/bin/env node
// MCP da Vindi (Qive): leitura e edição da plataforma de recorrência da Vindi.
// Baseado no @codespar/mcp-vindi (MIT, Copyright (c) 2026 CodeSpar). Veja LICENSE-TERCEIROS.md.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { carregarConfig, VindiClient } from "./vindi.js";
import { Guarda } from "./guarda.js";
import { registrarFerramentas } from "./ferramentas.js";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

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

const server = new McpServer(
  { name: "mcp-vindi-qive", version: "1.0.0" },
  {
    instructions:
      `Acesso à Vindi (ambiente: ${cfg.ambiente}; escrita ${cfg.permitirEscrita ? "habilitada" : "desabilitada"}). ` +
      "Ferramentas list_*/get_* e vindi_get só leem. As demais alteram dados: chame sem confirm para obter a prévia, " +
      "mostre ao usuário e só execute com confirm: true depois do ok dele. Valores monetários vêm como texto.",
  }
);

registrarFerramentas(server, new VindiClient(cfg), new Guarda(cfg), cfg);

await server.connect(new StdioServerTransport());
console.error(`[mcp-vindi] pronto — ambiente ${cfg.ambiente}, escrita ${cfg.permitirEscrita ? "ON" : "OFF"}, base ${cfg.baseUrl}`);
