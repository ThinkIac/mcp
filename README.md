# @thinkiac/module-mcp

Servidor de ferramentas e transporte HTTP autenticado para Lógos, com implementação
em LógosType `.type`. Repositório: [ThinkIac/mcp](https://github.com/ThinkIac/mcp).

```sh
npm install ThinkIac/mcp#main
```

Para distribuição reproduzível, substitua `main` pelo commit aprovado.

```js
const { createMcpServer } = require('@thinkiac/module-mcp');
const mcp = createMcpServer([
  { name: 'echo', inputSchema: { type: 'object' }, handler: args => args },
]);
console.log(await mcp.listTools());
console.log(await mcp.callTool('echo', { message: 'Olá' }));
```

## Composição

O provedor `mcp` roda em `wire`, requer `tools` e publica a API no host. O bootstrap
carrega ferramentas do workspace e do kernel. Eventos de reload, rollback, adição e
remoção invalidam seu cache. `mcp.http` habilita transporte na configuração do host;
o encerramento fecha todos os transportes abertos pelo provedor.

## Recursos preservados

- Fonte de ferramentas estática ou dinâmica e condições de visibilidade.
- Chamada com contexto e autorização antes da execução.
- Bearer, escopos, sessões vinculadas a credencial/principal/tenant e expiração.
- Limites por IP/credencial, limite de sessões e payload de até 1 MB.
- Auditoria com correlação e erros de governança mapeados para HTTP.
- Bind local por padrão; bind remoto exige `allowRemote: true`.

## Transporte Streamable HTTP (Spec MCP Oficial)

Além do transporte HTTP proprietário, `POST /mcp` implementa o transporte
Streamable HTTP da Spec MCP Oficial (`2025-06-18` e `2025-03-26`):
`initialize`, `ping`, `tools/list` e `tools/call` em JSON-RPC 2.0, com
sessões via header `Mcp-Session-Id` e a mesma autenticação Bearer e
autorização do transporte proprietário. Respostas sempre em JSON — SSE,
paginação por cursor e batches JSON-RPC não estão implementados.
[Contratos](docs/contracts.md) tem o handshake, os erros e exemplos curl.

[Contratos e configuração](docs/contracts.md) · [Migração e testes](docs/migration.md)
