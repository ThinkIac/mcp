# Contratos MCP

`createMcpServer(source, createContext?, resolveConditions?)` aceita uma lista ou
função que retorna ferramentas. Retorna `protocol`, `version`, `listTools(context?,
includeIdentity?)` e `callTool(name, args, context?, authorize?)`. A autorização é
chamada mesmo para ferramenta ausente, antes do erro de ferramenta não encontrada.

`createMcpHttpServer(options)` retorna `{app, server, mcp}`. `bootstrap` é obrigatório;
`createContext` e `resolveConditions` são fornecidos pelo host. `auth` oferece
`authenticate(token)`, `authorize(identity, tool)` e `audit(record)` opcional.
A identidade requer `credentialId`, `principal.subject`, `expiresAt` e `scopes`.

| Rota | Contrato |
| --- | --- |
| GET /mcp | Protocolo e versão, exige `mcp:connect` |
| POST /mcp/session | Cria sessão vinculada à identidade autenticada |
| GET /mcp/tools | Lista autorizada, exige também `mcp:tools:read` |
| POST /mcp/call | `{name,args,decisionId?}`, exige header `mcp-session-id` |

Defaults: host `127.0.0.1`, porta `3333` (aceita `0`), TTL de sessão de uma hora,
600 requests/min/IP e 120/min/credencial. A sessão expira no menor prazo entre TTL
e validade da credencial. Os mapas são esvaziados ao fechar o servidor.

`provideMcp(host)` é a declaração do provedor; `createRuntimeModule` continua como
alias de biblioteca. `createHost` delega ao runtime-compat. O host é responsável
por autoridade e configuração. Não há credenciais embutidas neste pacote.
