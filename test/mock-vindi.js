// Vindi simulada para testes: dados fictícios, em memória.
import { createServer } from "node:http";

export const CHAVE_TESTE = "chave-ficticia-teste";

export function iniciarMock() {
  const db = {
    customers: [
      { id: 1, name: "Empresa Exemplo Ltda", email: "financeiro@exemplo.test", registry_code: "11222333000181", code: "CLI-1", status: "active" },
      { id: 2, name: "Loja Fictícia ME", email: "contato@ficticia.test", registry_code: "44555666000199", code: "CLI-2", status: "active" },
    ],
    bills: [{ id: 10, customer: { id: 1 }, amount: "199.90", status: "pending", charges: [{ id: 100 }] }],
    charges: [{ id: 100, bill: { id: 10 }, amount: "199.90", status: "paid" }],
    plans: Array.from({ length: 60 }, (_, i) => ({ id: i + 1, name: `Plano ${i + 1}`, status: "active" })),
  };
  const chamadas = [];
  let plans429 = 1; // primeira chamada a /plans responde 429

  const server = createServer(async (req, res) => {
    let corpo = "";
    for await (const c of req) corpo += c;
    const url = new URL(req.url, "http://x");
    chamadas.push({ metodo: req.method, caminho: url.pathname, query: Object.fromEntries(url.searchParams), corpo: corpo ? JSON.parse(corpo) : undefined });

    const enviar = (status, obj, headers = {}) => {
      res.writeHead(status, { "Content-Type": "application/json", ...headers });
      res.end(obj === undefined ? "" : JSON.stringify(obj));
    };

    const esperado = "Basic " + Buffer.from(`${CHAVE_TESTE}:`).toString("base64");
    if (req.headers.authorization !== esperado) return enviar(401, { errors: [{ id: "unauthorized", message: "Chave inválida" }] });

    const p = url.pathname.replace(/^\/api\/v1/, "").split("/").filter(Boolean);
    const [recurso, idStr, acao] = p;
    const lista = db[recurso];
    if (!lista) return enviar(404, { errors: [{ id: "not_found", message: "Recurso não encontrado" }] });

    if (recurso === "plans" && plans429-- > 0) return enviar(429, { errors: [{ id: "rate_limit" }] }, { "Retry-After": "1" });

    if (req.method === "GET" && !idStr) {
      let itens = lista;
      const q = url.searchParams.get("query");
      if (q) {
        for (const parte of q.split(" AND ")) {
          const m = parte.match(/^(\w+)=(.+)$/);
          if (m) itens = itens.filter((x) => String(x[m[1]] ?? x[m[1].replace("_id", "")]?.id) === m[2].replace(/"/g, ""));
        }
      }
      const per = Math.min(Number(url.searchParams.get("per_page") || 25), 50);
      const page = Number(url.searchParams.get("page") || 1);
      return enviar(200, { [recurso]: itens.slice((page - 1) * per, page * per) }, { Total: String(itens.length), "Per-Page": String(per) });
    }

    const item = lista.find((x) => x.id === Number(idStr));
    if (idStr && !item) return enviar(404, { errors: [{ id: "not_found", parameter: "id", message: "não encontrado" }] });

    if (req.method === "GET") return enviar(200, { [recurso.slice(0, -1)]: item });
    if (req.method === "POST" && !idStr) {
      const novo = { id: lista.length + 1000, ...JSON.parse(corpo || "{}") };
      if (recurso === "customers" && !novo.name) return enviar(422, { errors: [{ id: "invalid_parameter", parameter: "name", message: "não pode ficar em branco" }] });
      lista.push(novo);
      return enviar(201, { [recurso.slice(0, -1)]: novo });
    }
    if (req.method === "PUT") {
      Object.assign(item, JSON.parse(corpo || "{}"));
      return enviar(200, { [recurso.slice(0, -1)]: item });
    }
    if (req.method === "DELETE") {
      item.status = recurso === "customers" ? "archived" : "canceled";
      return enviar(200, { [recurso.slice(0, -1)]: item });
    }
    if (req.method === "POST" && acao === "refund") {
      item.status = "refunded";
      return enviar(200, { charge: item });
    }
    return enviar(200, { [recurso.slice(0, -1)]: item });
  });

  return new Promise((ok) =>
    server.listen(0, "127.0.0.1", () => ok({ url: `http://127.0.0.1:${server.address().port}/api/v1`, db, chamadas, fechar: () => server.close() }))
  );
}
