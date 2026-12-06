var BLOCK_STATUS, createMcpHttpServer, createMcpServer, express, provideMcp, randomBytes, randomUUID,
  indexOf = [].indexOf;

express = require('express');

({randomBytes, randomUUID} = require('node:crypto'));

BLOCK_STATUS = {
  MISSING_SESSION: 401,
  GOVERNANCE_BLOCKED: 403,
  CONFIRMATION_REQUIRED: 409,
  CONFIRMATION_DENIED: 403,
  GOVERNANCE_ERROR: 503,
  TOOL_DENIED: 403,
  POLICY_UNAVAILABLE: 503,
  TOOL_BLOCKED: 403
};

createMcpServer = function(source, createContext = (function() {
    return {};
  }), resolveConditions = (function() {
    return Promise.resolve(true);
  })) {
  var resolveTools;
  resolveTools = typeof source === 'function' ? source : function() {
    return Promise.resolve(source);
  };
  return {
    protocol: 'mcp',
    version: '2.0.0',
    listTools: async function(context = createContext(), includeIdentity = false) {
      var i, item, len, ref, tool, visible;
      visible = [];
      ref = (await resolveTools());
      for (i = 0, len = ref.length; i < len; i++) {
        tool = ref[i];
        if ((await resolveConditions(tool.condition || {}, context))) {
          item = {
            name: tool.name,
            description: tool.description,
            inputSchema: tool.inputSchema
          };
          if (includeIdentity) {
            item.qualifiedName = tool.qualifiedName || `system.${tool.name}`;
          }
          visible.push(item);
        }
      }
      return visible;
    },
    callTool: async function(name, args, context = createContext(), authorize) {
      var tool;
      tool = ((await resolveTools())).find(function(item) {
        return item.name === name;
      });
      if (authorize) {
        await authorize(tool);
      }
      if (!tool) {
        throw new Error(`Tool not found: ${name}`);
      }
      return tool.handler(args, context);
    }
  };
};

createMcpHttpServer = async function(options = {}) {
  var SUPPORTED_PROTOCOL_VERSIONS, app, binding, deny, host, jsonRpcError, jsonRpcResult, mcp, server, sessions, take, validStreamableSession, windows;
  host = options.host || '127.0.0.1';
  if (!((host === '127.0.0.1' || host === '::1' || host === 'localhost') || options.allowRemote === true)) {
    throw new Error('Remote MCP bind requires allowRemote: true');
  }
  app = express();
  app.disable('x-powered-by');
  if (typeof options.bootstrap !== 'function') {
    throw new Error('MCP_BOOTSTRAP_REQUIRED');
  }
  mcp = (await options.bootstrap());
  sessions = new Map();
  windows = new Map();
  deny = function(res, status, code) {
    res.locals.reason = code;
    if (status === 401) {
      res.set('WWW-Authenticate', 'Bearer');
    }
    if (status === 429) {
      res.set('Retry-After', '60');
    }
    return res.status(status).json({
      error: code,
      code
    });
  };
  take = function(key, limit) {
    var entry, id, now, x;
    now = Date.now();
    for (x of windows) {
      [id, entry] = x;
      if (entry.until <= now) {
        windows.delete(id);
      }
    }
    if (!windows.has(key) && windows.size >= 10000) {
      return false;
    }
    entry = windows.get(key) || {
      until: now + 60000,
      count: 0
    };
    windows.set(key, entry);
    return ++entry.count <= limit;
  };
  app.use(function(req, res, next) {
    var correlationId;
    res.set('Cache-Control', 'no-store');
    correlationId = randomUUID();
    res.set('X-Request-Id', correlationId);
    res.on('finish', function() {
      var ref;
      return Promise.resolve(options.auth && options.auth.audit && options.auth.audit({
        timestamp: new Date().toISOString(),
        correlationId,
        credentialId: req.identity && req.identity.credentialId || null,
        principal: req.identity && req.identity.principal && req.identity.principal.subject || null,
        tenant: req.identity && req.identity.tenantId || null,
        sessionId: req.runtimeContext && req.runtimeContext.sessionId || null,
        ip: req.socket.remoteAddress,
        method: req.method,
        operation: (ref = req.path) === '/mcp' || ref === '/mcp/tools' || ref === '/mcp/session' || ref === '/mcp/call' ? req.path : 'unknown',
        tool: req.auditTool || null,
        status: res.statusCode,
        reason: res.locals.reason || null
      })).catch(function() {
        return options.log && options.log('[mcp] Audit sink unavailable');
      });
    });
    if (!take(`ip:${req.socket.remoteAddress}`, options.maxRequestsPerMinute || 600)) {
      return deny(res, 429, 'RATE_LIMITED');
    }
    return next();
  });
  app.use(async function(req, res, next) {
    var identity, match;
    if (false) {
      await void 0;
    }
    match = /^Bearer ([^\s]+)$/i.exec(req.headers.authorization || '');
    if (!match) {
      return deny(res, 401, 'UNAUTHENTICATED');
    }
    if (!options.auth) {
      return deny(res, 503, 'AUTH_UNAVAILABLE');
    }
    try {
      identity = (await options.auth.authenticate(match[1]));
      if (!(identity && identity.credentialId && identity.principal && identity.principal.subject && identity.expiresAt > Date.now())) {
        return deny(res, 401, 'UNAUTHENTICATED');
      }
      req.identity = identity;
      if (!(identity.scopes && identity.scopes.includes('mcp:connect'))) {
        return deny(res, 403, 'SCOPE_DENIED');
      }
      if (!take(`credential:${identity.credentialId}`, identity.maxRequestsPerMinute || 120)) {
        return deny(res, 429, 'RATE_LIMITED');
      }
      req.runtimeContext = options.createContext({
        principal: identity.principal,
        tenantId: identity.tenantId,
        scopes: identity.scopes,
        credentialId: identity.credentialId
      });
      return next();
    } catch (error) {
      return deny(res, 503, 'AUTH_UNAVAILABLE');
    }
  });
  app.use(express.json({
    limit: '1mb'
  }));
  binding = function(identity) {
    return JSON.stringify([identity.credentialId, identity.principal.subject, identity.tenantId || null]);
  };
  SUPPORTED_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26'];
  jsonRpcError = function(res, id, code, message, status = 200) {
    var resolvedId;
    resolvedId = id === void 0 ? null : id;
    return res.status(status).json({
      jsonrpc: '2.0',
      id: resolvedId,
      error: {code, message}
    });
  };
  jsonRpcResult = function(res, id, result) {
    var resolvedId;
    resolvedId = id === void 0 ? null : id;
    return res.json({
      jsonrpc: '2.0',
      id: resolvedId,
      result
    });
  };
  validStreamableSession = function(req) {
    var id, now, session, sessionId, x;
    sessionId = req.headers['mcp-session-id'];
    if (!(typeof sessionId === 'string' && sessionId)) {
      return {
        error: 'MISSING_SESSION',
        status: 400
      };
    }
    now = Date.now();
    for (x of sessions) {
      [id, session] = x;
      if (session.expiresAt <= now) {
        sessions.delete(id);
      }
    }
    session = sessions.get(sessionId);
    if (!(session && session.expiresAt > now && session.binding === binding(req.identity))) {
      return {
        error: 'INVALID_SESSION',
        status: 401
      };
    }
    return {session, sessionId};
  };
  app.get('/mcp', function(_req, res) {
    return res.json({
      protocol: mcp.protocol,
      version: mcp.version
    });
  });
  app.post('/mcp/session', function(req, res) {
    var expiresAt, id, now, session, sessionId, x;
    now = Date.now();
    for (x of sessions) {
      [id, session] = x;
      if (session.expiresAt <= now) {
        sessions.delete(id);
      }
    }
    if (sessions.size >= 10000) {
      return deny(res, 429, 'SESSION_LIMIT');
    }
    sessionId = randomBytes(32).toString('base64url');
    expiresAt = Math.min(now + (options.sessionTtlMs || 3600000), req.identity.expiresAt);
    sessions.set(sessionId, {
      binding: binding(req.identity),
      expiresAt
    });
    return res.status(201).json({sessionId, expiresAt});
  });
  app.get('/mcp/tools', async function(req, res) {
    var i, len, ref, tool, visible;
    if (false) {
      await void 0;
    }
    if (!req.identity.scopes.includes('mcp:tools:read')) {
      return deny(res, 403, 'SCOPE_DENIED');
    }
    try {
      visible = [];
      ref = (await mcp.listTools(req.runtimeContext, true));
      for (i = 0, len = ref.length; i < len; i++) {
        tool = ref[i];
        if ((await options.auth.authorize(req.identity, tool))) {
          visible.push(tool);
        }
      }
      return res.json(visible);
    } catch (error) {
      return deny(res, 503, 'POLICY_UNAVAILABLE');
    }
  });
  app.post('/mcp/call', async function(req, res) {
    var args, authorize, err, name, session, sessionId, status;
    if (false) {
      await void 0;
    }
    sessionId = req.headers['mcp-session-id'];
    session = typeof sessionId === 'string' ? sessions.get(sessionId) : null;
    if (!(session && session.expiresAt > Date.now() && session.binding === binding(req.identity))) {
      return deny(res, 401, 'INVALID_SESSION');
    }
    ({name, args} = req.body || {});
    if (!(typeof name === 'string' && name)) {
      return deny(res, 400, 'TOOL_NAME_REQUIRED');
    }
    req.runtimeContext = options.createContext({
      ...req.runtimeContext,
      sessionId,
      approval: req.body.decisionId ? {
        decisionId: String(req.body.decisionId)
      } : null
    });
    try {
      authorize = async function(tool) {
        var allowed;
        allowed = false;
        try {
          allowed = Boolean(tool) && ((await options.resolveConditions(tool.condition || {}, req.runtimeContext))) && ((await options.auth.authorize(req.identity, {
            ...tool,
            qualifiedName: tool.qualifiedName || `system.${tool.name}`
          }))) === true;
        } catch (error) {
          throw Object.assign(new Error('Policy unavailable'), {
            code: 'POLICY_UNAVAILABLE'
          });
        }
        if (!allowed) {
          throw Object.assign(new Error('Tool denied'), {
            code: 'TOOL_DENIED'
          });
        }
        req.auditTool = tool.name;
      };
      return res.json({
        result: (await mcp.callTool(name, args || {}, req.runtimeContext, authorize))
      });
    } catch (error) {
      err = error;
      status = BLOCK_STATUS[err && err.code];
      res.locals.reason = err && err.code || 'TOOL_ERROR';
      if (status) {
        return res.status(status).json({
          error: err.message,
          code: err.code,
          blocked: true,
          blockedBy: err.blockedBy || null,
          ...(err.details || {})
        });
      }
      return res.status(500).json({
        error: 'Tool execution failed',
        code: 'TOOL_ERROR'
      });
    }
  });
  app.post('/mcp', async function(req, res) {
    var args, authorize, body, checked, err, existing, expiresAt, headerSessionId, i, id, jsonrpc, known, len, method, negotiatedVersion, now, params, ref, requestedVersion, result, session, sessionId, sid, text, tool, tools, value, visible, x;
    if (false) {
      await void 0;
    }
    body = req.body || {};
    if (!(body && typeof body === 'object' && !Array.isArray(body))) {
      return jsonRpcError(res, null, -32600, 'Invalid Request', 400);
    }
    ({jsonrpc, id, method, params} = body);
    if (!(jsonrpc === '2.0' && typeof method === 'string' && method)) {
      return jsonRpcError(res, id, -32600, 'Invalid Request');
    }
    if (method === 'initialize') {
      if (!(params && typeof params.protocolVersion === 'string' && params.protocolVersion)) {
        return jsonRpcError(res, id, -32602, 'Invalid params: protocolVersion is required');
      }
      requestedVersion = params.protocolVersion;
      negotiatedVersion = indexOf.call(SUPPORTED_PROTOCOL_VERSIONS, requestedVersion) >= 0 ? requestedVersion : '2025-06-18';
      now = Date.now();
      for (x of sessions) {
        [sid, session] = x;
        if (session.expiresAt <= now) {
          sessions.delete(sid);
        }
      }
      headerSessionId = req.headers['mcp-session-id'];
      if (typeof headerSessionId === 'string' && headerSessionId) {
        existing = sessions.get(headerSessionId);
        if (!(existing && existing.expiresAt > now && existing.binding === binding(req.identity))) {
          res.locals.reason = 'INVALID_SESSION';
          return res.status(401).json({
            error: 'INVALID_SESSION',
            code: 'INVALID_SESSION'
          });
        }
        sessionId = headerSessionId;
        existing.protocolVersion = negotiatedVersion;
        existing.initialized = false;
      } else {
        sessionId = randomBytes(32).toString('base64url');
        expiresAt = Math.min(now + (options.sessionTtlMs || 3600000), req.identity.expiresAt);
        sessions.set(sessionId, {
          binding: binding(req.identity),
          expiresAt,
          protocolVersion: negotiatedVersion,
          initialized: false
        });
      }
      res.set('Mcp-Session-Id', sessionId);
      return jsonRpcResult(res, id, {
        protocolVersion: negotiatedVersion,
        capabilities: {
          tools: {}
        },
        serverInfo: {
          name: '@thinkiac/module-mcp',
          version: '0.1.0'
        }
      });
    }
    if (typeof method === 'string' && method.indexOf('notifications/') === 0) {
      checked = validStreamableSession(req);
      if (checked.error) {
        res.locals.reason = checked.error;
        return res.status(checked.status).json({
          error: checked.error,
          code: checked.error
        });
      }
      if (method === 'notifications/initialized') {
        checked.session.initialized = true;
      }
      return res.status(202).end();
    }
    checked = validStreamableSession(req);
    if (checked.error) {
      res.locals.reason = checked.error;
      return res.status(checked.status).json({
        error: checked.error,
        code: checked.error
      });
    }
    req.runtimeContext = options.createContext({
      ...req.runtimeContext,
      sessionId: checked.sessionId
    });
    if (method === 'ping') {
      return jsonRpcResult(res, id, {});
    }
    if (method === 'tools/list') {
      if (!(req.identity.scopes && req.identity.scopes.includes('mcp:tools:read'))) {
        res.locals.reason = 'SCOPE_DENIED';
        return res.status(403).json({
          error: 'SCOPE_DENIED',
          code: 'SCOPE_DENIED'
        });
      }
      try {
        visible = [];
        ref = (await mcp.listTools(req.runtimeContext, true));
        for (i = 0, len = ref.length; i < len; i++) {
          tool = ref[i];
          if ((await options.auth.authorize(req.identity, tool))) {
            visible.push(tool);
          }
        }
        return jsonRpcResult(res, id, {
          tools: visible
        });
      } catch (error) {
        return jsonRpcError(res, id, -32603, 'Internal error: tool list unavailable');
      }
    }
    if (method === 'tools/call') {
      if (!(params && typeof params.name === 'string' && params.name)) {
        return jsonRpcError(res, id, -32602, 'Invalid params: name is required');
      }
      args = params.arguments || {};
      if (!(args && typeof args === 'object' && !Array.isArray(args))) {
        return jsonRpcError(res, id, -32602, 'Invalid params: arguments must be an object');
      }
      try {
        tools = (await mcp.listTools(req.runtimeContext, true));
        known = tools.some(function(tool) {
          return tool.name === params.name;
        });
        if (!known) {
          return jsonRpcError(res, id, -32602, `Tool not found: ${params.name}`);
        }
        authorize = async function(tool) {
          var allowed;
          allowed = false;
          try {
            allowed = Boolean(tool) && ((await options.resolveConditions(tool.condition || {}, req.runtimeContext))) && ((await options.auth.authorize(req.identity, {
              ...tool,
              qualifiedName: tool.qualifiedName || `system.${tool.name}`
            }))) === true;
          } catch (error) {
            throw Object.assign(new Error('Policy unavailable'), {
              code: 'POLICY_UNAVAILABLE'
            });
          }
          if (!allowed) {
            throw Object.assign(new Error('Tool denied'), {
              code: 'TOOL_DENIED'
            });
          }
          req.auditTool = tool.name;
        };
        result = (await mcp.callTool(params.name, args, req.runtimeContext, authorize));
        value = result === void 0 ? null : result;
        text = typeof value === 'string' ? value : JSON.stringify(value);
        return jsonRpcResult(res, id, {
          content: [
            {
              type: 'text',
              text
            }
          ],
          isError: false
        });
      } catch (error) {
        err = error;
        if (err && err.message && err.message.indexOf('Tool not found:') === 0) {
          return jsonRpcError(res, id, -32602, err.message);
        }
        if (err && err.code && BLOCK_STATUS[err.code]) {
          res.locals.reason = err.code;
          return jsonRpcError(res, id, -32603, `${err.code}: ${err.message}`);
        }
        text = err && err.message ? err.message : 'Tool execution failed';
        return jsonRpcResult(res, id, {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                error: text
              })
            }
          ],
          isError: true
        });
      }
    }
    return jsonRpcError(res, id, -32601, `Method not found: ${method}`);
  });
  app.delete('/mcp', function(req, res) {
    var checked;
    checked = validStreamableSession(req);
    if (checked.error) {
      res.locals.reason = checked.error;
      return res.status(checked.status).json({
        error: checked.error,
        code: checked.error
      });
    }
    sessions.delete(checked.sessionId);
    return res.status(204).end();
  });
  app.use(function(err, _req, res, _next) {
    if (_req.method === 'POST' && _req.path === '/mcp' && err && err.type === 'entity.parse.failed') {
      return res.status(400).json({
        jsonrpc: '2.0',
        id: null,
        error: {
          code: -32700,
          message: 'Parse error'
        }
      });
    }
    return deny(res, (err && err.type === 'entity.too.large' ? 413 : 400), 'INVALID_BODY');
  });
  server = (await new Promise(function(resolve, reject) {
    var ref, value;
    value = app.listen((ref = options.port) != null ? ref : 3333, host, function() {
      return resolve(value);
    });
    return value.once('error', reject);
  }));
  server.on('close', function() {
    sessions.clear();
    windows.clear();
  });
  return {app, server, mcp};
};

provideMcp = function(host) {
  /*
  @register module mcp
  @context capability
  */
  var bootstrap, cache, invalidating, openTransport, transports;
  cache = null;
  transports = new Set();
  invalidating = ['reload:swapped', 'package:rolled_back', 'package:added', 'package:removed'];
  bootstrap = async function(workspace) {
    var resolveTools;
    resolveTools = async function() {
      return cache || (cache = [...(await host.loadTools(workspace)), ...(host.state('tools').get('kernel') || [])]);
    };
    await resolveTools();
    return createMcpServer(resolveTools, host.createContext, host.resolveConditions);
  };
  openTransport = async function(options = {}) {
    var transport;
    transport = (await createMcpHttpServer({
      ...options,
      bootstrap: function() {
        return bootstrap(options.workspace || host.workspace());
      },
      createContext: host.createContext,
      resolveConditions: host.resolveConditions,
      log: host.log
    }));
    transports.add(transport);
    transport.server.once('close', function() {
      return transports.delete(transport);
    });
    return transport;
  };
  return {
    name: 'mcp',
    phase: 'wire',
    requires: ['tools'],
    start: async function() {
      var ref;
      host.state('runtime').set('mcp', (await bootstrap(host.workspace())));
      if ((ref = host.config().mcp) != null ? ref.http : void 0) {
        await openTransport(host.config().mcp);
      }
    },
    close: async function() {
      var transport;
      for (transport of transports) {
        await new Promise(function(resolve) {
          return transport.server.close(function() {
            return resolve();
          });
        });
      }
      transports.clear();
      cache = null;
    },
    api: {
      createMcpServer: function(source) {
        return createMcpServer(source, host.createContext, host.resolveConditions);
      },
      bootstrapMcp: bootstrap,
      createMcpHttpServer: openTransport
    },
    install: function() {
      var event, i, len;
      for (i = 0, len = invalidating.length; i < len; i++) {
        event = invalidating[i];
        host.on(event, (function() {
          return cache = null;
        }), {
          priority: 10
        });
      }
    }
  };
};

module.exports = {
  createMcpServer,
  createMcpHttpServer,
  provideMcp,
  createRuntimeModule: provideMcp
};

module.exports.createHost = function(...args) {
  return require('@thinkiac/module-runtime-compat').createHost(...args);
};
