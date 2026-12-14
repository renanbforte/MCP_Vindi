# MCP da Vindi (Qive)

Permite que um agente de IA (Claude Code, Claude Desktop, Cursor e outros) **consulte e edite dados da Vindi**, a plataforma de cobrança recorrente da Qive. O agente pode, por exemplo, achar um cliente, ver as faturas em aberto, reemitir um boleto ou cancelar uma assinatura, sempre com a sua aprovação antes de mudar qualquer coisa.

> **Situação em 14/12/2026:** a leitura foi validada na conta de **produção**, e a edição na conta de **sandbox** (teste). Veja [Validação](#9-validação-feita-em-14122026).

---

## Sumário

1. [O que é um MCP, em poucas palavras](#1-o-que-é-um-mcp-em-poucas-palavras)
2. [O que dá para pedir ao agente](#2-o-que-dá-para-pedir-ao-agente)
3. [Como funciona](#3-como-funciona)
4. [Segurança](#4-segurança)
5. [Instalação passo a passo](#5-instalação-passo-a-passo)
   - [5A. Usar no n8n (modo HTTP)](#5a-usar-no-n8n-modo-http)
6. [Configuração](#6-configuração)
7. [Ferramentas disponíveis](#7-ferramentas-disponíveis)
8. [Dicas de uso](#8-dicas-de-uso)
9. [Validação feita em 14/12/2026](#9-validação-feita-em-14122026)
10. [Testes](#10-testes)
11. [Problemas comuns](#11-problemas-comuns)
12. [Estrutura do projeto](#12-estrutura-do-projeto)
13. [Origem e licença](#13-origem-e-licença)

---

## 1. O que é um MCP, em poucas palavras

**MCP** (Model Context Protocol) é um padrão aberto para ligar agentes de IA a sistemas externos. Funciona como uma tomada: este projeto é a tomada da Vindi. Depois de instalado, o agente passa a ter ferramentas como `list_bills` ou `cancel_subscription` e decide quando usá-las a partir do que você pede em linguagem natural.

O MCP tem dois modos:

| Modo | Para quem | Onde roda |
|---|---|---|
| **stdio** (padrão) | Claude Code, Claude Desktop, Cursor | No seu computador, iniciado pelo próprio agente |
| **HTTP** | n8n e outros clientes remotos | Num servidor ligado o tempo todo, com endereço `/mcp` protegido por token |

Nos dois casos, ele recebe o pedido do agente, chama a API oficial da Vindi com a chave da empresa e devolve a resposta.

## 2. O que dá para pedir ao agente

Exemplos de pedidos, em português mesmo:

- "Quais faturas do cliente de CNPJ 11.222.333/0001-81 estão pendentes?"
- "Quantas assinaturas ativas temos hoje?"
- "Mostre as cobranças pagas desde 01/12."
- "Atualize o e-mail de cobrança do cliente 123 para financeiro@empresa.com."
- "Reemita o boleto da cobrança 456 como boleto online."
- "Cancele a assinatura 789 e as faturas pendentes dela."

Nos pedidos que alteram dados, o agente mostra antes o que vai mudar e só executa depois do seu "pode fazer".

## 3. Como funciona

```mermaid
flowchart LR
    U[Você] -->|pede em português| A[Agente de IA]
    A -->|chama uma ferramenta| M[MCP da Vindi<br/>no seu computador]
    M -->|API oficial, chave da empresa| V[(Vindi)]
    M -.->|registra cada alteração| L[logs/auditoria-vindi.jsonl]
```

### Consultas

As ferramentas `list_*`, `get_*` e `vindi_get` só leem. O agente pode chamá-las à vontade.

### Alterações: prévia antes, confirmação depois

```mermaid
sequenceDiagram
    participant U as Você
    participant A as Agente
    participant M as MCP
    participant V as Vindi
    U->>A: "Mude o e-mail do cliente 123"
    A->>M: update_customer (sem confirm)
    M->>V: lê o cliente 123 (só leitura)
    M-->>A: PRÉVIA: o que vai mudar + como está hoje
    A-->>U: mostra a prévia e pergunta
    U->>A: "Pode fazer"
    A->>M: update_customer (confirm: true)
    M->>V: altera
    M-->>A: resultado (e grava na auditoria)
```

Nada é alterado sem `confirm: true`. A instrução para mostrar a prévia vai junto com cada ferramenta, então o agente sabe que precisa pedir sua aprovação.

## 4. Segurança

| Proteção | Como funciona |
|---|---|
| Escrita desligada por padrão | As ferramentas de alteração só funcionam com `VINDI_PERMITIR_ESCRITA=true`. Sem isso, o MCP só consulta. |
| Sandbox por padrão | Se `VINDI_AMBIENTE` não for informado, ele usa o sandbox (conta de teste). Produção precisa ser escolhida de propósito. |
| Prévia e confirmação | Toda alteração mostra antes o que vai mudar e o estado atual do registro. |
| Auditoria | Cada alteração vira uma linha em `logs/auditoria-vindi.jsonl`: data, ferramenta, o que foi enviado e o resultado. CPF/CNPJ e telefone ficam mascarados. |
| Bloqueio de repetição | A mesma operação repetida em menos de 2 minutos é barrada (ex.: estornar duas vezes sem querer). Para repetir de propósito, o agente envia `repeat: true`. |
| Sem dados de cartão | Não existe ferramenta para cadastrar cartão. Número e CVV de cartão não devem passar por um agente de IA. |
| Chave fora do código | A chave fica num arquivo `.env` só na sua máquina. Esse arquivo está no `.gitignore` e **nunca vai para o GitHub**. |

Regras internas aplicáveis: Norma de Envio de API Keys a Clientes, Norma de Gestão de Identidade e Controle de Acesso e Norma de Tratamento dos Dados Pessoais.

## 5. Instalação passo a passo

### 5.1. Pré-requisitos

- **Node.js 20 ou mais novo.** Para conferir, rode `node --version`.
- **Git.**
- **Uma chave de API da Vindi:** no painel da Vindi, *Configurações › Dados da empresa › Chaves de acesso*. Use a **chave privada**; a pública só serve para cadastrar cartão e é recusada no resto da API. A conta de produção fica em `app.vindi.com.br` e a de teste em `sandbox-app.vindi.com.br`, cada uma com sua chave.

### 5.2. Baixar o projeto e instalar as dependências

```powershell
git clone <endereço-deste-repositório>
```

```powershell
cd mcp-vindi
```

```powershell
npm install
```

### 5.3. Conferir que está tudo certo

```powershell
npm test
```

Esse teste usa uma Vindi simulada, com dados fictícios. Não precisa de chave e não chama a Vindi real. O esperado no final é `Todos os testes passaram.`

### 5.4. Gravar a chave sem ela aparecer na tela

Rode **dentro da pasta `mcp-vindi`**. O PowerShell pede a chave com a digitação oculta e grava o arquivo `.env`:

```powershell
$s = Read-Host "Chave de API da Vindi" -AsSecureString; $k = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)); Set-Content -Path ".\.env" -Encoding ascii -Value @("VINDI_API_KEY=$k", "VINDI_AMBIENTE=producao", "VINDI_PERMITIR_ESCRITA=false"); Remove-Variable s, k
```

Para começar, a sugestão é deixar `VINDI_PERMITIR_ESCRITA=false` (só leitura). Para liberar alterações, edite o `.env` e troque para `true`.

Nunca cole a chave em chat, e-mail, Slack ou no código.

### 5.5. Ligar o MCP ao agente

O MCP lê a chave do `.env` sozinho, então o registro **não leva a chave**.

**Claude Code:**

```powershell
claude mcp add vindi --scope user -- node "C:\caminho\para\mcp-vindi\src\index.js"
```

Troque `C:\caminho\para` pelo local onde você clonou o projeto. Depois, abra uma conversa nova e peça, por exemplo: "Quantos clientes ativos temos na Vindi?"

**Claude Desktop, Cursor e outros** (arquivo de configuração MCP do aplicativo):

```json
{
  "mcpServers": {
    "vindi": {
      "command": "node",
      "args": ["C:\\caminho\\para\\mcp-vindi\\src\\index.js"]
    }
  }
}
```

## 5A. Usar no n8n (modo HTTP)

O n8n roda num servidor e não alcança um programa no seu computador. Por isso, para um **AI Agent** do n8n usar a Vindi, o MCP precisa rodar no **modo HTTP**, num servidor ligado o tempo todo. O n8n se conecta a ele pelo nó **MCP Client Tool**.

```mermaid
flowchart LR
    N[n8n<br/>AI Agent + MCP Client Tool] -->|HTTPS + token| M[MCP da Vindi<br/>modo HTTP, num servidor]
    M -->|API oficial| V[(Vindi)]
```

### Passo 1: gerar o token de acesso

O token é a senha que o n8n usa para chamar o MCP. Gere um aleatório:

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Guarde-o no cofre de segredos do time. Ele vai em dois lugares: no servidor do MCP (`MCP_TOKEN`) e numa credencial do n8n.

### Passo 2: hospedar o MCP

O repositório tem um `Dockerfile` pronto. Na plataforma escolhida (servidor da empresa, o mesmo ambiente do n8n ou um serviço de containers), rode a imagem com estas variáveis, de preferência cadastradas como **segredos da plataforma**:

| Variável | Valor |
|---|---|
| `VINDI_API_KEY` | chave privada da Vindi |
| `VINDI_AMBIENTE` | `producao` (ou `sandbox` para testar) |
| `VINDI_PERMITIR_ESCRITA` | `false` para começar (só leitura) |
| `MCP_TOKEN` | o token do passo 1 (mínimo 32 caracteres) |

```powershell
docker build -t mcp-vindi .
```

```powershell
docker run -d --name mcp-vindi -p 3000:3000 -e VINDI_API_KEY -e VINDI_AMBIENTE=producao -e VINDI_PERMITIR_ESCRITA=false -e MCP_TOKEN -v mcp-vindi-logs:/app/logs mcp-vindi
```

O `-v mcp-vindi-logs:/app/logs` preserva a auditoria quando o container é recriado.

Sem Docker, o modo HTTP também sobe com Node: `npm run start:http`, com as mesmas variáveis. Nesse caso, defina `MCP_HOST=0.0.0.0` para aceitar conexões de fora da máquina.

**Requisitos do servidor:**

- **HTTPS obrigatório.** O token não pode trafegar sem criptografia. Coloque o MCP atrás do HTTPS da plataforma ou de um proxy (nginx, Caddy, load balancer).
- **Acessível pelo n8n.** Se possível, libere só os IPs do n8n.
- **Teste de vida:** `GET /health` responde `{"status":"ok"}` sem token, para o monitoramento da plataforma.

### Passo 3: configurar o agente no n8n

1. Num workflow, adicione um **AI Agent** (com o modelo de IA que o time usa).
2. Em **Tools** do agente, adicione **MCP Client Tool**.
3. Preencha:
   - **Endpoint:** `https://<endereço-do-servidor>/mcp`
   - **Server Transport:** `HTTP Streamable`
   - **Authentication:** `Bearer Auth`, com uma credencial nova contendo o token do passo 1
   - **Tools to Include:** `Selected`, marcando só as ferramentas que esse agente precisa. Para um agente de consulta, marque só as `list_*`, `get_*` e `vindi_get`.
4. Teste no chat do workflow: "Quantas assinaturas ativas temos?"

### Alterações pelo n8n

No Claude Code, você vê a prévia e aprova cada mudança. Num agente do n8n, principalmente nos automáticos, pode não haver ninguém para aprovar. Recomendações:

- Mantenha `VINDI_PERMITIR_ESCRITA=false` no servidor usado pelo n8n até haver um fluxo com aprovação humana.
- Se precisar de alterações, use um segundo servidor, com outro token, só para os workflows que têm uma etapa de aprovação (ex.: o agente gera a prévia, um humano aprova no Slack e só então o workflow chama com `confirm: true`).
- Em **Tools to Include**, nunca marque ferramentas de alteração num agente que conversa com pessoas de fora do time financeiro.

### Como o modo HTTP se protege

| Proteção | Detalhe |
|---|---|
| Token obrigatório | Sem `MCP_TOKEN` (mínimo 32 caracteres), o servidor não sobe. Pedido sem o token certo recebe 401 e fica registrado no log. |
| Comparação segura | O token é comparado em tempo constante, o que impede descobrir o token medindo o tempo de resposta. |
| Sem sessão | Cada chamada é independente: nada fica aberto entre pedidos. |
| Limite de tamanho | Pedidos acima de 1 MB são recusados. |
| Mesmas travas do stdio | Escrita desligada por padrão, prévia, auditoria e bloqueio de repetição valem igual, inclusive entre chamadas diferentes. |

**Validado em 14/12/2026:** o modo HTTP foi testado localmente contra a Vindi real (consulta de assinaturas ativas, com a escrita recusada) e com o cliente MCP oficial, que é o mesmo protocolo do n8n. A imagem Docker ainda não foi montada e o nó do n8n ainda não foi ligado a um servidor publicado.

## 6. Configuração

Todas as opções podem ficar no `.env` ou ser passadas como variáveis de ambiente. Uma variável de ambiente já definida tem prioridade sobre o `.env`.

| Variável | Obrigatória | Padrão | Para quê |
|---|---|---|---|
| `VINDI_API_KEY` | sim | — | Chave privada de API da Vindi |
| `VINDI_AMBIENTE` | não | `sandbox` | `sandbox` ou `producao` |
| `VINDI_PERMITIR_ESCRITA` | não | `false` | `true` libera as ferramentas que alteram dados |
| `VINDI_LOG_AUDITORIA` | não | `logs/auditoria-vindi.jsonl` | Onde gravar a auditoria das alterações |
| `VINDI_JANELA_DUPLICIDADE_SEG` | não | `120` | Janela do bloqueio de repetição, em segundos |
| `VINDI_TIMEOUT_MS` | não | `45000` | Tempo máximo de espera por chamada |
| `VINDI_ENV_ARQUIVO` | não | `.env` da pasta do projeto | Outro arquivo de configuração; `nenhum` desliga a leitura |
| `VINDI_BASE_URL` | não | — | Troca o endereço da API (só para testes) |
| `MCP_TRANSPORTE` | não | `stdio` | `http` liga o modo HTTP (o mesmo que `--http`) |
| `MCP_TOKEN` | no modo HTTP | — | Token que os clientes enviam em `Authorization: Bearer` (mínimo 32 caracteres) |
| `MCP_PORTA` | não | `3000` (ou `PORT`) | Porta do modo HTTP |
| `MCP_HOST` | não | `127.0.0.1` | Interface do modo HTTP; use `0.0.0.0` para aceitar conexões de fora da máquina |

Endereços usados: produção `https://app.vindi.com.br/api/v1` e sandbox `https://sandbox-app.vindi.com.br/api/v1`.

## 7. Ferramentas disponíveis

São 37 ferramentas. Os nomes seguem o pacote original da comunidade (veja [Origem](#13-origem-e-licença)).

| Recurso | Consulta | Alteração |
|---|---|---|
| Clientes | `list_customers`, `get_customer` | `create_customer`, `update_customer`, `archive_customer`, `unarchive_customer` |
| Assinaturas | `list_subscriptions`, `get_subscription` | `create_subscription`, `update_subscription`, `cancel_subscription`, `reactivate_subscription`, `renew_subscription` |
| Faturas | `list_bills`, `get_bill` | `create_bill`, `update_bill`, `cancel_bill`, `approve_bill`, `charge_bill` |
| Cobranças | `list_charges`, `get_charge` | `reissue_charge`, `refund_charge` |
| Planos | `list_plans`, `get_plan` | `create_plan`, `update_plan` |
| Produtos | `list_products`, `get_product` | `create_product`, `update_product` |
| Pagamento | `list_payment_profiles`, `list_payment_methods` | — |
| Notas fiscais | `list_invoices`, `get_invoice` | — |
| Qualquer outro endpoint | `vindi_get` (ex.: `/periods`, `/issues`, `/discounts/123`) | — |

Parâmetros comuns:

- **Listagens:** `page`, `per_page` (até 50), `query` (filtro livre na sintaxe da Vindi), `sort_by`, `sort_order` (`asc`/`desc`) e `all_pages` (junta as páginas, até 500 itens). Também há filtros diretos por campo, como `status`, `customer_id` e `code`.
- **Alterações:** `confirm` (`true` executa; sem ele, só prévia) e `repeat` (libera uma repetição proposital). Os campos `extra` e `metadata` aceitam qualquer outro campo da API da Vindi.

## 8. Dicas de uso

### Consultas grandes: filtre por data

Faturas, cobranças e períodos passam de **1 milhão de registros** cada. Um filtro só por status (ex.: "cobranças pagas") pode levar mais de 2 minutos na Vindi. O MCP desiste em 45 segundos e pede para o agente restringir a busca. Com data, a mesma consulta volta em menos de 1 segundo.

| Em vez de | Use |
|---|---|
| cobranças com `status: paid` | `status: paid` + `query: paid_at>=2026-12-01` |
| todas as faturas pendentes | `status: pending` + `customer_id: 123` |

### Sintaxe do filtro livre (`query`)

| Exemplo | Significado |
|---|---|
| `name:paulo` | nome **contém** "paulo" (ignora maiúsculas e acentos) |
| `code=CLI-42` | código **igual** a CLI-42 |
| `created_at>=2026-01-01` | criado a partir de 01/01/2026 |
| `status:active AND email:empresa.com` | as duas condições |
| `-status:canceled` | **não** cancelado |

Em `code`, `registry_code` e `email`, use `=` (a Vindi não aceita "contém" nesses campos).

### Status aceitos em cada filtro

| Recurso | Status |
|---|---|
| Clientes | `active`, `inactive`, `archived` |
| Assinaturas | `active`, `canceled`, `expired`, `future` |
| Faturas | `pending`, `paid`, `canceled`, `review`, `scheduled` |
| Cobranças | `pending`, `paid`, `canceled`, `processing`, `fraud_review` |
| Notas fiscais | `success` (emitida), `processing`, `scheduled`, `canceled` |

### Regras da Vindi que valem saber

- **Criar plano:** a Vindi exige `billing_trigger_day`. O MCP envia 0 (no próprio dia) se ele não for informado.
- **Reemitir cobrança:** exige `payment_method_code`. A Vindi recusou reemitir com a mesma forma da cobrança (boleto → boleto) e aceitou trocar (`bank_slip` → `online_bank_slip_brasil`).
- **Limite de chamadas:** a Vindi aceita 240 chamadas por janela. Quando o limite estoura, o MCP espera o horário de liberação informado pela Vindi e tenta de novo.
- **Valores em dinheiro** chegam como texto (ex.: `"199.90"`).

## 9. Validação feita em 14/12/2026

### Leitura: conta de produção (sem alterar nada)

Todas as ferramentas de consulta responderam: 9 listagens, 7 consultas por ID e `vindi_get`. Também foram testados os filtros de status, a busca livre com ordenação e a busca em todas as páginas. A saída do teste mostra só totais e nomes de campos, sem nenhum dado de cliente.

### Alteração: conta de sandbox (com dados fictícios)

O teste criou registros marcados "MCP Teste <data>" e só mexeu neles.

| Resultado | Ferramentas |
|---|---|
| ✅ Executou | `create_product`, `update_product`, `create_plan`, `update_plan`, `create_customer`, `update_customer`, `archive_customer`, `unarchive_customer`, `create_subscription`, `update_subscription`, `renew_subscription`, `cancel_subscription`, `reactivate_subscription`, `create_bill`, `update_bill`, `cancel_bill`, `reissue_charge` |
| ☑️ A Vindi reconheceu a ação e recusou pela situação do registro, como esperado | `charge_bill` (boleto não tem valor a cobrar na hora), `approve_bill` (fatura não estava em revisão), `refund_charge` (cobrança não estava paga) |
| ✅ Proteções | a prévia mostrou o estado atual sem alterar; a repetição foi barrada |

### Ainda falta testar

- `refund_charge` e `approve_bill` com uma cobrança **paga** e uma fatura **em revisão**. Para isso, é preciso pagar uma cobrança no sandbox (ex.: com um cartão de teste do gateway).
- Alterações em produção. A recomendação é usar só leitura em produção no começo e ligar a escrita depois de acompanhar alguns usos.

## 10. Testes

| Comando | O que faz | Precisa de chave? |
|---|---|---|
| `npm test` | 17 testes contra uma Vindi simulada (dados fictícios), incluindo o modo HTTP | não |
| `npm run validar` | Chama todas as consultas na Vindi real com a escrita **forçada a desligar**. Mostra só totais e nomes de campos. | sim, no `.env` |
| `npm run validar:escrita` | Testa as alterações **só no sandbox**: cria registros "MCP Teste", altera e limpa no fim | sim, no `.env.sandbox` |

Para o teste de alteração, grave a chave do sandbox num arquivo separado, dentro da pasta `mcp-vindi`:

```powershell
$s = Read-Host "Chave PRIVADA do sandbox" -AsSecureString; $k = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)); Set-Content -Path ".\.env.sandbox" -Encoding ascii -Value @("VINDI_API_KEY=$k", "VINDI_AMBIENTE=sandbox"); Remove-Variable s, k
```

O `validar:escrita` sempre usa o endereço do sandbox. Uma chave de produção é recusada lá, então esse teste não tem como alterar produção.

## 11. Problemas comuns

| Mensagem | Causa provável | O que fazer |
|---|---|---|
| `VINDI_API_KEY não definida` | O `.env` não existe ou está em outra pasta | Rode o comando do passo 5.4 **dentro** da pasta `mcp-vindi` |
| `Vindi respondeu 401: Chave da API inválida` | Chave pública em vez de privada, chave revogada, ou chave de produção usada no sandbox (e vice-versa) | Gere uma chave privada nova no painel certo e confira `VINDI_AMBIENTE` |
| `Escrita desativada neste servidor` | `VINDI_PERMITIR_ESCRITA` não é `true` | É o comportamento esperado para só leitura. Para liberar, troque para `true` no `.env` |
| `Tempo esgotado (45 s)` | Filtro que casa com milhões de registros | Acrescente data na `query` ou filtre por cliente (veja a seção 8) |
| `Bloqueado: a mesma operação ... foi executada há Xs` | Repetição idêntica em menos de 2 minutos | Se for proposital, o agente repete com `repeat: true` |
| `Vindi respondeu 422: ...` | A Vindi recusou pela regra de negócio (ex.: estornar cobrança não paga) | Leia o campo e a mensagem; em geral, é a situação do registro |
| O agente não mostra as ferramentas da Vindi | MCP não registrado ou Node fora do PATH | Refaça o passo 5.5 e abra uma conversa nova |
| n8n: `401 Não autorizado` | Token errado ou credencial do tipo errado no MCP Client Tool | Confira se a credencial é `Bearer Auth` e se o token é igual ao `MCP_TOKEN` do servidor |
| n8n: não conecta / tempo esgotado | Servidor fora do ar, endereço sem `/mcp`, ou firewall | Abra `https://<servidor>/health` no navegador; confira o endereço e a liberação de rede |
| `Modo HTTP exige MCP_TOKEN` | Faltou o token ou ele tem menos de 32 caracteres | Gere um com o comando do passo 1 da seção 5A |

## 12. Estrutura do projeto

```
mcp-vindi/
├── Dockerfile                # Imagem para hospedar no modo HTTP (n8n)
├── .dockerignore             # Mantém chaves, logs e testes fora da imagem
├── src/
│   ├── index.js              # Ponto de entrada: lê o .env, sobe o MCP em stdio ou HTTP (com token)
│   ├── vindi.js              # Cliente da API: autenticação, tempo limite, limite de chamadas, erros
│   ├── ferramentas.js        # As 37 ferramentas: parâmetros, prévia e confirmação
│   └── guarda.js             # Auditoria, mascaramento de dados e bloqueio de repetição
├── test/
│   ├── teste.js              # npm test (Vindi simulada)
│   ├── mock-vindi.js         # A Vindi simulada, com dados fictícios
│   ├── validar-real.js       # npm run validar (Vindi real, só leitura)
│   └── validar-escrita-sandbox.js  # npm run validar:escrita (sandbox)
├── .env.example              # Modelo do .env (sem chave real)
├── .gitignore                # Mantém .env, .env.sandbox, logs e node_modules fora do Git
├── LICENSE-TERCEIROS.md      # Licença MIT do código de origem
└── package.json
```

Ficam **fora do repositório**, de propósito: `.env`, `.env.sandbox` (chaves), `logs/` (auditoria) e `node_modules/` (recriado pelo `npm install`).

## 13. Origem e licença

Este projeto partiu do pacote da comunidade [`@codespar/mcp-vindi`](https://github.com/codespar/mcp-dev-latam/tree/main/packages/payments/vindi), versão 0.2.2, licença MIT. Os nomes das ferramentas e dos parâmetros foram mantidos, para quem já conhece o original usar do mesmo jeito.

| | `@codespar/mcp-vindi` 0.2.2 | Este MCP |
|---|---|---|
| Ferramentas | 20 | 37 |
| Sandbox | só pela chave | `VINDI_AMBIENTE` (sandbox por padrão) |
| Alterações | sempre ligadas, executam direto | desligadas por padrão; prévia + `confirm: true` |
| Auditoria | não tem | arquivo com cada alteração, dados pessoais mascarados |
| Repetição acidental | não trata | bloqueada por 2 minutos |
| Limite de chamadas | dá erro | espera e tenta de novo |
| Consultas pesadas | ficam esperando | desistem em 45 s e orientam o filtro |
| Filtros | só `status` | filtros por campo, `query` livre, ordenação, todas as páginas |
| Cadastro de cartão | recebe número e CVV | removido |
| Chave | na configuração do agente | no `.env` local, fora da configuração |

Uso interno da Qive. O aviso de licença do código de origem está em [LICENSE-TERCEIROS.md](LICENSE-TERCEIROS.md).
