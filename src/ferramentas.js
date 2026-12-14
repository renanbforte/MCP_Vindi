// Definição das ferramentas MCP.
// Nomes e parâmetros seguem o @codespar/mcp-vindi (MIT) para manter compatibilidade;
// leitura é direta, escrita passa por prévia + confirmação + auditoria.
import * as z from "zod";

const MAX_ITENS_TODAS_PAGINAS = 500;

// ---------- utilitários ----------

const texto = (obj) => ({ content: [{ type: "text", text: typeof obj === "string" ? obj : JSON.stringify(obj, null, 2) }] });
const erro = (msg) => ({ content: [{ type: "text", text: msg }], isError: true });

function limpar(obj) {
  if (Array.isArray(obj)) return obj.map(limpar);
  if (obj && typeof obj === "object") {
    return Object.fromEntries(
      Object.entries(obj)
        .filter(([, v]) => v !== undefined)
        .map(([k, v]) => [k, limpar(v)])
    );
  }
  return obj;
}

// Monta o corpo a partir dos campos tipados + "extra" (campos livres da API), sem os de controle.
function corpoDe(args, ...omitir) {
  const { extra, confirm, repeat, ...resto } = args;
  for (const k of omitir) delete resto[k];
  return limpar({ ...resto, ...(extra || {}) });
}

function valorQuery(v) {
  const s = String(v);
  return /[\s"()]/.test(s) ? `"${s.replace(/"/g, '\\"')}"` : s;
}

// Junta filtros simples (igualdade) com a query livre da Vindi.
function montarQuery(filtros, queryLivre) {
  const partes = Object.entries(filtros)
    .filter(([, v]) => v !== undefined && v !== null && v !== "")
    .map(([k, v]) => `${k}=${valorQuery(v)}`);
  if (queryLivre) partes.push(`(${queryLivre})`);
  return partes.length ? partes.join(" AND ") : undefined;
}

const id = z.number().int().positive();
const paginacao = {
  page: z.number().int().positive().optional().describe("Página (começa em 1)."),
  per_page: z.number().int().min(1).max(50).optional().describe("Itens por página (máx. 50, padrão 25)."),
  query: z
    .string()
    .optional()
    .describe(
      'Filtro livre na sintaxe da Vindi. Ex.: status:active AND name:paulo; created_at>=2026-01-01; -status:canceled. ":" = contém, "=" = exato.'
    ),
  sort_by: z.string().optional().describe("Campo de ordenação (padrão id)."),
  sort_order: z.enum(["asc", "desc"]).optional(),
  all_pages: z.boolean().optional().describe(`Busca todas as páginas (até ${MAX_ITENS_TODAS_PAGINAS} itens).`),
};
const extra = z
  .record(z.string(), z.any())
  .optional()
  .describe("Outros campos aceitos pela API da Vindi, enviados como estão.");
const metadata = z.record(z.string(), z.any()).optional().describe("Metadados livres (chave/valor).");
const phones = z
  .array(z.object({ phone_type: z.enum(["mobile", "landline"]), number: z.string(), extension: z.string().optional() }))
  .optional();
const address = z
  .object({
    street: z.string().optional(),
    number: z.string().optional(),
    additional_details: z.string().optional(),
    zipcode: z.string().optional(),
    neighborhood: z.string().optional(),
    city: z.string().optional(),
    state: z.string().optional().describe("UF, ex.: SP"),
    country: z.string().optional().describe("Código do país, ex.: BR"),
  })
  .optional();

// ---------- registro ----------

export function registrarFerramentas(server, vindi, guarda, cfg) {
  function leitura(nome, titulo, descricao, inputSchema, executar) {
    server.registerTool(
      nome,
      {
        title: titulo,
        description: descricao,
        inputSchema,
        annotations: { readOnlyHint: true, openWorldHint: true },
      },
      async (args) => {
        try {
          return texto(await executar(args ?? {}));
        } catch (e) {
          return erro(`Erro: ${e.message}`);
        }
      }
    );
  }

  function listagem(nome, titulo, recurso, chaveLista, filtros = {}, dica = "") {
    const descricao = `Lista ${titulo.toLowerCase()} na Vindi, com filtros e paginação.${dica ? " " + dica : ""}`;
    leitura(nome, titulo, descricao, { ...filtros, ...paginacao }, async (args) => {
      const { page, per_page, query, sort_by, sort_order, all_pages, ...f } = args;
      const q = { query: montarQuery(f, query), per_page: per_page ?? (all_pages ? 50 : undefined), sort_by, sort_order };
      if (!all_pages) {
        const r = await vindi.request("GET", `/${recurso}`, { query: { ...q, page } });
        return { total: r.total, pagina: page ?? 1, por_pagina: r.porPagina, itens: r.dados?.[chaveLista] ?? r.dados };
      }
      const itens = [];
      let total;
      for (let p = page ?? 1; itens.length < MAX_ITENS_TODAS_PAGINAS; p++) {
        const r = await vindi.request("GET", `/${recurso}`, { query: { ...q, page: p } });
        total = r.total;
        const lote = r.dados?.[chaveLista] ?? [];
        itens.push(...lote);
        if (lote.length === 0 || (total !== undefined && itens.length >= total)) break;
      }
      const truncado = total !== undefined && total > itens.length;
      return { total, itens_retornados: itens.length, truncado, itens: itens.slice(0, MAX_ITENS_TODAS_PAGINAS) };
    });
  }

  function consulta(nome, titulo, recurso) {
    leitura(nome, titulo, `Busca ${titulo.toLowerCase()} pelo ID.`, { id }, async ({ id: i }) => (await vindi.request("GET", `/${recurso}/${i}`)).dados);
  }

  // Escrita: sem confirm=true só devolve a prévia (com o estado atual do registro, quando houver).
  function escrita(nome, titulo, descricao, inputSchema, planejar, { destrutiva = false, idempotente = false } = {}) {
    server.registerTool(
      nome,
      {
        title: titulo,
        description:
          `${descricao}\n\nALTERA DADOS NA VINDI (${cfg.ambiente.toUpperCase()}). Chame primeiro sem "confirm" para ver a prévia, ` +
          `mostre-a ao usuário e só então chame de novo com confirm: true.`,
        inputSchema: {
          ...inputSchema,
          confirm: z.boolean().optional().describe("true executa de verdade. Sem ele, só mostra a prévia."),
          repeat: z.boolean().optional().describe("true permite repetir uma operação idêntica feita há pouco."),
        },
        annotations: { readOnlyHint: false, destructiveHint: destrutiva, idempotentHint: idempotente, openWorldHint: true },
      },
      async (args = {}) => {
        if (!cfg.permitirEscrita) {
          return erro(
            "Escrita desativada neste servidor (VINDI_PERMITIR_ESCRITA não é true). Nada foi alterado. Peça ao responsável para habilitar."
          );
        }
        let op;
        try {
          op = { ferramenta: nome, ...planejar(args) };
        } catch (e) {
          return erro(`Erro: ${e.message}`);
        }

        if (args.confirm !== true) {
          let estadoAtual;
          if (op.antes) {
            try {
              estadoAtual = (await vindi.request("GET", op.antes)).dados;
            } catch (e) {
              estadoAtual = `Não foi possível ler o estado atual: ${e.message}`;
            }
          }
          return texto({
            previa: true,
            aviso: "PRÉVIA: nada foi alterado. Mostre ao usuário e, se ele aprovar, repita a chamada com confirm: true.",
            ambiente: cfg.ambiente,
            operacao: titulo,
            metodo: op.metodo,
            caminho: op.caminho,
            parametros: op.query,
            corpo: op.corpo,
            estado_atual: estadoAtual,
          });
        }

        const ha = guarda.repetidaHa(op);
        if (ha !== null && args.repeat !== true) {
          return erro(
            `Bloqueado: a mesma operação (${titulo}) foi executada há ${ha}s. Se for intencional, repita com repeat: true. Nada foi alterado.`
          );
        }

        try {
          const r = await vindi.request(op.metodo, op.caminho, { query: op.query, corpo: op.corpo });
          guarda.marcar(op);
          guarda.auditar({ ferramenta: nome, metodo: op.metodo, caminho: op.caminho, query: op.query, corpo: op.corpo, status: r.status, ok: true });
          return texto({ executado: true, ambiente: cfg.ambiente, operacao: titulo, status: r.status, resposta: r.dados });
        } catch (e) {
          guarda.auditar({ ferramenta: nome, metodo: op.metodo, caminho: op.caminho, query: op.query, corpo: op.corpo, status: e.status, ok: false, erro: e.message });
          return erro(`Erro: ${e.message}`);
        }
      }
    );
  }

  // ===== Clientes =====
  listagem("list_customers", "Clientes", "customers", "customers", {
    name: z.string().optional().describe("Nome exato. Para 'contém', use query: name:texto"),
    email: z.string().optional(),
    registry_code: z.string().optional().describe("CPF/CNPJ (só números)"),
    code: z.string().optional().describe("Código externo do cliente"),
    status: z.enum(["active", "inactive", "archived"]).optional(),
  });
  consulta("get_customer", "Cliente", "customers");
  const camposCliente = {
    email: z.string().optional(),
    registry_code: z.string().optional().describe("CPF ou CNPJ"),
    code: z.string().optional().describe("Código externo (ex.: ID no nosso sistema)"),
    notes: z.string().optional(),
    phones,
    address,
    metadata,
    extra,
  };
  escrita("create_customer", "Criar cliente", "Cria um cliente na Vindi.", { name: z.string(), ...camposCliente }, (a) => ({
    metodo: "POST",
    caminho: "/customers",
    corpo: corpoDe(a),
  }));
  escrita(
    "update_customer",
    "Atualizar cliente",
    "Atualiza dados de um cliente. Envie só os campos que mudam.",
    { id, name: z.string().optional(), ...camposCliente },
    (a) => ({ metodo: "PUT", caminho: `/customers/${a.id}`, corpo: corpoDe(a, "id"), antes: `/customers/${a.id}` }),
    { idempotente: true }
  );
  escrita(
    "archive_customer",
    "Arquivar cliente",
    "Arquiva um cliente (DELETE /customers/{id}). Pode ser desfeito com unarchive_customer.",
    { id },
    (a) => ({ metodo: "DELETE", caminho: `/customers/${a.id}`, antes: `/customers/${a.id}` }),
    { destrutiva: true }
  );
  escrita("unarchive_customer", "Desarquivar cliente", "Reativa um cliente arquivado.", { id }, (a) => ({
    metodo: "POST",
    caminho: `/customers/${a.id}/unarchive`,
    antes: `/customers/${a.id}`,
  }));

  // ===== Assinaturas =====
  listagem("list_subscriptions", "Assinaturas", "subscriptions", "subscriptions", {
    status: z.enum(["active", "canceled", "expired", "future"]).optional(),
    customer_id: id.optional(),
    plan_id: id.optional(),
    code: z.string().optional(),
  });
  consulta("get_subscription", "Assinatura", "subscriptions");
  const productItems = z
    .array(
      z.object({
        product_id: id,
        cycles: z.number().int().optional().describe("Ciclos de cobrança; omita para indeterminado"),
        quantity: z.number().optional(),
        pricing_schema: z.object({ price: z.number(), schema_type: z.string().optional() }).optional().describe("Preço próprio deste item"),
        discounts: z.array(z.record(z.string(), z.any())).optional(),
      })
    )
    .optional();
  escrita(
    "create_subscription",
    "Criar assinatura",
    "Cria uma assinatura recorrente.",
    {
      plan_id: id,
      customer_id: id,
      payment_method_code: z.string().describe("credit_card, bank_slip, pix etc. (veja list_payment_methods)"),
      start_at: z.string().optional().describe("Início (AAAA-MM-DD)"),
      code: z.string().optional(),
      product_items: productItems,
      payment_profile: z.object({ id }).optional().describe("Perfil de pagamento já cadastrado"),
      metadata,
      extra,
    },
    (a) => ({ metodo: "POST", caminho: "/subscriptions", corpo: corpoDe(a) })
  );
  escrita(
    "update_subscription",
    "Atualizar assinatura",
    "Atualiza uma assinatura (ex.: forma de pagamento, código, metadados). Envie só o que muda.",
    {
      id,
      payment_method_code: z.string().optional(),
      code: z.string().optional(),
      payment_profile: z.object({ id }).optional(),
      metadata,
      extra,
    },
    (a) => ({ metodo: "PUT", caminho: `/subscriptions/${a.id}`, corpo: corpoDe(a, "id"), antes: `/subscriptions/${a.id}` }),
    { idempotente: true }
  );
  escrita(
    "cancel_subscription",
    "Cancelar assinatura",
    "Cancela uma assinatura imediatamente.",
    { id, cancel_bills: z.boolean().optional().describe("true também cancela as faturas pendentes") },
    (a) => ({
      metodo: "DELETE",
      caminho: `/subscriptions/${a.id}`,
      query: a.cancel_bills === undefined ? undefined : { cancel_bills: a.cancel_bills },
      antes: `/subscriptions/${a.id}`,
    }),
    { destrutiva: true }
  );
  escrita("reactivate_subscription", "Reativar assinatura", "Reativa uma assinatura cancelada.", { id }, (a) => ({
    metodo: "POST",
    caminho: `/subscriptions/${a.id}/reactivate`,
    antes: `/subscriptions/${a.id}`,
  }));
  escrita("renew_subscription", "Renovar assinatura", "Antecipa a renovação (gera o próximo período/fatura).", { id }, (a) => ({
    metodo: "POST",
    caminho: `/subscriptions/${a.id}/renew`,
    antes: `/subscriptions/${a.id}`,
  }));

  // ===== Faturas =====
  listagem("list_bills", "Faturas", "bills", "bills", {
    status: z.enum(["pending", "paid", "canceled", "review", "scheduled"]).optional(),
    customer_id: id.optional(),
    subscription_id: id.optional(),
    code: z.string().optional(),
  }, "São mais de 1 milhão de faturas: combine com data na query (ex.: created_at>=2026-12-01) ou com customer_id/subscription_id.");
  consulta("get_bill", "Fatura", "bills");
  escrita(
    "create_bill",
    "Criar fatura avulsa",
    "Cria uma fatura avulsa (fora de assinatura).",
    {
      customer_id: id,
      payment_method_code: z.string(),
      bill_items: z
        .array(
          z.object({
            product_id: id,
            amount: z.number().optional().describe("Valor unitário; omita para usar o preço do produto"),
            quantity: z.number().optional(),
            description: z.string().optional(),
          })
        )
        .min(1),
      due_at: z.string().optional().describe("Vencimento (AAAA-MM-DD)"),
      code: z.string().optional(),
      installments: z.number().int().optional(),
      metadata,
      extra,
    },
    (a) => ({ metodo: "POST", caminho: "/bills", corpo: corpoDe(a) })
  );
  escrita(
    "update_bill",
    "Atualizar fatura",
    "Atualiza uma fatura (ex.: código, metadados). Envie só o que muda.",
    { id, code: z.string().optional(), metadata, extra },
    (a) => ({ metodo: "PUT", caminho: `/bills/${a.id}`, corpo: corpoDe(a, "id"), antes: `/bills/${a.id}` }),
    { idempotente: true }
  );
  escrita("cancel_bill", "Cancelar fatura", "Cancela uma fatura pendente.", { id }, (a) => ({
    metodo: "DELETE",
    caminho: `/bills/${a.id}`,
    antes: `/bills/${a.id}`,
  }), { destrutiva: true });
  escrita("approve_bill", "Aprovar fatura", "Aprova uma fatura em revisão (status review).", { id }, (a) => ({
    metodo: "POST",
    caminho: `/bills/${a.id}/approve`,
    antes: `/bills/${a.id}`,
  }));
  escrita("charge_bill", "Cobrar fatura", "Dispara a cobrança de uma fatura pendente.", { id }, (a) => ({
    metodo: "POST",
    caminho: `/bills/${a.id}/charge`,
    antes: `/bills/${a.id}`,
  }));

  // ===== Cobranças =====
  listagem("list_charges", "Cobranças", "charges", "charges", {
    status: z.enum(["pending", "paid", "canceled", "processing", "fraud_review"]).optional(),
    bill_id: id.optional(),
    customer_id: id.optional(),
  }, "São mais de 1 milhão de cobranças: combine com data na query (ex.: paid_at>=2026-12-01) ou com bill_id/customer_id.");
  consulta("get_charge", "Cobrança", "charges");
  escrita(
    "reissue_charge",
    "Reemitir cobrança",
    "Reemite uma cobrança (ex.: novo boleto com outro vencimento ou outra forma de pagamento).",
    {
      id,
      payment_method_code: z
        .string()
        .describe(
          "Obrigatório. Testado no sandbox: a Vindi recusou a mesma forma da cobrança (bank_slip → bank_slip) e aceitou a troca (bank_slip → online_bank_slip_brasil). Veja as formas ativas em list_payment_methods."
        ),
      payment_profile: z.object({ id }).optional(),
      due_at: z.string().optional().describe("Novo vencimento (AAAA-MM-DD)"),
      extra,
    },
    (a) => ({ metodo: "POST", caminho: `/charges/${a.id}/reissue`, corpo: corpoDe(a, "id"), antes: `/charges/${a.id}` })
  );
  escrita(
    "refund_charge",
    "Estornar cobrança",
    "Estorna uma cobrança paga, total ou parcial. Depende de o gateway aceitar estorno.",
    {
      id,
      amount: z.number().positive().optional().describe("Valor a estornar; omita para estorno total"),
      cancel_bill: z.boolean().optional().describe("true também cancela a fatura"),
    },
    (a) => ({ metodo: "POST", caminho: `/charges/${a.id}/refund`, corpo: corpoDe(a, "id"), antes: `/charges/${a.id}` }),
    { destrutiva: true }
  );

  // ===== Planos =====
  listagem("list_plans", "Planos", "plans", "plans", {
    status: z.enum(["active", "inactive"]).optional(),
    code: z.string().optional(),
  });
  consulta("get_plan", "Plano", "plans");
  const camposPlano = {
    code: z.string().optional(),
    description: z.string().optional(),
    status: z.enum(["active", "inactive"]).optional(),
    billing_trigger_type: z.enum(["beginning_of_period", "end_of_period", "day_of_month"]).optional(),
    billing_trigger_day: z
      .number()
      .int()
      .optional()
      .describe("Dias em relação ao gatilho (0 = no próprio dia). A Vindi exige; ao criar, o padrão é 0."),
    billing_cycles: z.number().int().optional().describe("Omita para indeterminado"),
    plan_items: z.array(z.object({ product_id: id, cycles: z.number().int().optional() })).optional(),
    metadata,
    extra,
  };
  escrita(
    "create_plan",
    "Criar plano",
    "Cria um plano de cobrança.",
    {
      name: z.string(),
      interval: z.enum(["days", "months"]),
      interval_count: z.number().int().positive(),
      ...camposPlano,
    },
    (a) => ({ metodo: "POST", caminho: "/plans", corpo: { billing_trigger_day: 0, ...corpoDe(a) } })
  );
  escrita(
    "update_plan",
    "Atualizar plano",
    "Atualiza um plano. Envie só o que muda.",
    { id, name: z.string().optional(), ...camposPlano },
    (a) => ({ metodo: "PUT", caminho: `/plans/${a.id}`, corpo: corpoDe(a, "id"), antes: `/plans/${a.id}` }),
    { idempotente: true }
  );

  // ===== Produtos =====
  listagem("list_products", "Produtos", "products", "products", {
    status: z.enum(["active", "inactive"]).optional(),
    code: z.string().optional(),
  });
  consulta("get_product", "Produto", "products");
  const pricing = z
    .object({ price: z.number(), schema_type: z.enum(["flat", "per_unit", "step_usage", "volume_usage", "tier_usage"]).optional() })
    .describe("Ex.: { price: 99.90, schema_type: 'flat' }");
  const camposProduto = {
    code: z.string().optional(),
    unit: z.string().optional(),
    description: z.string().optional(),
    status: z.enum(["active", "inactive"]).optional(),
    invoice: z.enum(["always", "never"]).optional().describe("Emite nota fiscal para este produto?"),
    metadata,
    extra,
  };
  escrita("create_product", "Criar produto", "Cria um produto no catálogo.", { name: z.string(), pricing_schema: pricing, ...camposProduto }, (a) => ({
    metodo: "POST",
    caminho: "/products",
    corpo: corpoDe(a),
  }));
  escrita(
    "update_product",
    "Atualizar produto",
    "Atualiza um produto. Envie só o que muda.",
    { id, name: z.string().optional(), pricing_schema: pricing.optional(), ...camposProduto },
    (a) => ({ metodo: "PUT", caminho: `/products/${a.id}`, corpo: corpoDe(a, "id"), antes: `/products/${a.id}` }),
    { idempotente: true }
  );

  // ===== Perfis e formas de pagamento =====
  // Não há ferramenta para cadastrar cartão: número de cartão não deve passar pelo agente (PCI).
  listagem("list_payment_profiles", "Perfis de pagamento", "payment_profiles", "payment_profiles", {
    customer_id: id.optional(),
    status: z.enum(["active", "inactive"]).optional(),
  });
  listagem("list_payment_methods", "Formas de pagamento", "payment_methods", "payment_methods", {
    status: z.enum(["active", "inactive"]).optional(),
  });

  // ===== Notas fiscais =====
  listagem("list_invoices", "Notas fiscais", "invoices", "invoices", {
    status: z.enum(["success", "processing", "scheduled", "canceled"]).optional().describe("success = emitida"),
    bill_id: id.optional(),
    customer_id: id.optional(),
  });
  consulta("get_invoice", "Nota fiscal", "invoices");

  // ===== Leitura genérica =====
  leitura(
    "vindi_get",
    "Consulta livre (GET)",
    "Faz um GET em qualquer endpoint da API v1 da Vindi não coberto pelas outras ferramentas (ex.: /periods, /issues, /merchant_users, /discounts/123, /movements/123). /discounts e /movements só aceitam consulta por ID. Somente leitura.",
    {
      path: z.string().describe("Caminho começando com /, ex.: /periods ou /bills/123/charges"),
      params: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional().describe("Parâmetros de URL"),
    },
    async ({ path, params }) => {
      const r = await vindi.request("GET", path, { query: params });
      return { total: r.total, por_pagina: r.porPagina, dados: r.dados };
    }
  );
}
