# Contratos MCP

`createMcpServer(source, createContext?, resolveConditions?)` aceita uma lista ou
função que retorna ferramentas. Retorna `protocol`, `version`, `listTools(context?,
includeIdentity?)` e `callTool(name, args, context?, authorize?)`. A autorização é
chamada mesmo para ferramenta ausente, antes do erro de ferramenta não encontrada.

`createMcpHttpServer(options)` retorna `{app, server, mcp}`. `bootstrap` é obrigatório;
`createContext` e `resolveConditions` são fornecidos pelo host. `auth` oferece
`authenticate(token)`, `authorize(identity, tool)` e `audit(record)` opcional.
A identidade requer `credentialId`, `principal.subject`, `expiresAt` e `scopes`.

## Transporte proprietário (preservado)

| Rota | Contrato |
| --- | --- |
| GET /mcp | Protocolo e versão, exige `mcp:connect` |
| POST /mcp/session | Cria sessão vinculada à identidade autenticada |
| GET /mcp/tools | Lista autorizada, exige também `mcp:tools:read` |
| POST /mcp/call | `{name,args,decisionId?}`, exige header `mcp-session-id` |

## Transporte Streamable HTTP (Spec MCP Oficial, 2025-06-18 e 2025-03-26)

`POST /mcp` é o endpoint JSON-RPC 2.0 Streamable HTTP. `GET /mcp` continua a
ser o endpoint proprietário acima — não é o stream SSE da spec.
Respostas sempre `application/json`; SSE não é implementado.

Handshake:

1. `initialize` sem header `Mcp-Session-Id` cria a sessão e devolve o header
   `Mcp-Session-Id` na resposta, com `protocolVersion` negociada (a pedida,
   se for `2025-06-18` ou `2025-03-26`; senão `2025-06-18`),
   `capabilities: {tools: {}}` e
   `serverInfo: {name: '@thinkiac/module-mcp', version: '0.1.0'}`.
2. `notifications/initialized` (notificação, sem resposta) marca a sessão
   como inicializada. Não é obrigatório antes de `tools/list`/`tools/call`.
3. Chamadas seguintes exigem o header `Mcp-Session-Id` da sessão criada.
   Sem header: HTTP 400 `MISSING_SESSION`. Sessão desconhecida, expirada
   ou com binding diferente da identidade Bearer: HTTP 401 `INVALID_SESSION`
   (a spec sugere 404; aqui usa-se 401 por coerência com o transporte
   proprietário).
4. `DELETE /mcp` com o header da sessão encerra-a (204). Sem header: 400.
   Sessão inválida: 401.

Métodos:

| Método | Contrato |
| --- | --- |
| `initialize` | `params.protocolVersion` obrigatório; negoceia a versão |
| `notifications/initialized` | Notificação; resposta HTTP 202 sem corpo |
| `ping` | Devolve `{}` |
| `tools/list` | Devolve `{tools: [{name, description, inputSchema}]}`, filtradas por `authorize`; exige scope `mcp:tools:read` (senão HTTP 403 `SCOPE_DENIED`); sem paginação por cursor |
| `tools/call` | `params: {name, arguments?}`; devolve `{content: [{type: 'text', text: <JSON do resultado>}], isError: false}`; erro da tool devolve `isError: true` com `{error: <mensagem>}` em texto; tool desconhecida devolve erro JSON-RPC `-32602` |

Erros JSON-RPC: `-32700` Parse error (HTTP 400, `id: null`), `-32600`
Invalid Request, `-32601` Method not found, `-32602` Invalid params
(inclui tool desconhecida e `initialize` sem `protocolVersion`),
`-32603` Internal error (inclui negação de autorização/governança).
Batches JSON-RPC (arrays) não são suportados e devolvem `-32600`.

As sessões são partilhadas entre os dois transportes: o mesmo
`Mcp-Session-Id` e o mesmo binding (credentialId + principal + tenant)
valem em `POST /mcp` e em `POST /mcp/call`.

Exemplo:

