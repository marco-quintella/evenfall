export interface ApiRoute {
  method: 'get' | 'post' | 'put' | 'patch' | 'delete';
  path: string;
  tag: string;
  public?: boolean;
}

export const API_ROUTES: ApiRoute[] = [
  ['get', '/api/auth/status', 'auth', true],
  ['post', '/api/auth/setup', 'auth', true],
  ['post', '/api/auth/login', 'auth', true],
  ['post', '/api/auth/logout', 'auth', true],
  ['get', '/api/auth/me', 'auth'],
  ['get', '/api/team', 'team'],
  ['post', '/api/team/invitations', 'team'],
  ['delete', '/api/team/invitations/:id', 'team'],
  ['patch', '/api/team/members/:id/role', 'team'],
  ['delete', '/api/team/members/:id', 'team'],
  ['get', '/api/invitations/:token', 'team', true],
  ['post', '/api/invitations/:token/accept', 'team', true],
  ['get', '/api/projects', 'projects'],
  ['post', '/api/projects', 'projects'],
  ['get', '/api/projects/:id', 'projects'],
  ['patch', '/api/projects/:id', 'projects'],
  ['delete', '/api/projects/:id', 'projects'],
  ['post', '/api/projects/:id/rotate-key', 'projects'],
  ['get', '/api/projects/:id/overview', 'projects'],
  ['get', '/api/projects/:id/gate-policy', 'projects'],
  ['patch', '/api/projects/:id/gate-policy', 'projects'],
  ['get', '/api/projects/:id/members', 'projects'],
  ['patch', '/api/projects/:id/access', 'projects'],
  ['post', '/api/projects/:id/members', 'projects'],
  ['patch', '/api/projects/:id/members/:userId', 'projects'],
  ['delete', '/api/projects/:id/members/:userId', 'projects'],
  ['get', '/api/github', 'github'],
  ['post', '/api/github/installations/claim', 'github'],
  ['post', '/api/projects/:id/github', 'github'],
  ['delete', '/api/projects/:id/github', 'github'],
  ['post', '/api/webhooks/github', 'github', true],
  ['get', '/api/projects/:id/targets', 'targets'],
  ['post', '/api/projects/:id/targets', 'targets'],
  ['patch', '/api/targets/:id', 'targets'],
  ['delete', '/api/targets/:id', 'targets'],
  ['post', '/api/projects/:id/gate', 'scans'],
  ['post', '/api/projects/:id/scans', 'scans'],
  ['get', '/api/projects/:id/scans', 'scans'],
  ['get', '/api/scans/:id', 'scans'],
  ['get', '/api/projects/:id/findings', 'findings'],
  ['get', '/api/findings/:id', 'findings'],
  ['post', '/api/findings/:id/ignore', 'findings'],
  ['post', '/api/findings/:id/unignore', 'findings'],
  ['get', '/api/projects/:id/finding-ignores', 'findings'],
  ['post', '/api/projects/:id/finding-ignores', 'findings'],
  ['delete', '/api/finding-ignores/:id', 'findings'],
  ['get', '/api/projects/:id/issues', 'issues'],
  ['get', '/api/issues/:id', 'issues'],
  ['patch', '/api/issues/:id', 'issues'],
  ['get', '/api/issues/:id/events', 'issues'],
  ['get', '/api/alerts', 'alerts'],
  ['post', '/api/alerts', 'alerts'],
  ['delete', '/api/alerts/:id', 'alerts'],
  ['post', '/api/alerts/:id/test', 'alerts'],
  ['get', '/api/alert-deliveries', 'alerts'],
  ['get', '/api/events', 'events'],
  ['post', '/api/events/:id/replay', 'events'],
  ['get', '/api/settings', 'settings'],
  ['put', '/api/settings', 'settings'],
  ['get', '/api/tokens', 'tokens'],
  ['post', '/api/tokens', 'tokens'],
  ['delete', '/api/tokens/:id', 'tokens'],
  ['post', '/api/:publicId/envelope', 'ingest', true],
  ['post', '/api/:publicId/store', 'ingest', true],
].map(([method, path, tag, isPublic]) => ({ method, path, tag, public: Boolean(isPublic) })) as ApiRoute[];

export function v1Path(path: string): string {
  return path.replace(/^\/api/, '/api/v1').replace(/:([A-Za-z]+)/g, '{$1}');
}

export function buildOpenApi(version: string) {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const route of API_ROUTES) {
    const p = v1Path(route.path);
    paths[p] ??= {};
    paths[p][route.method] = {
      tags: [route.tag],
      operationId: `${route.method}_${route.path.replace(/^\/api\//, '').replace(/[^A-Za-z0-9]+/g, '_')}`,
      ...(route.public ? {} : { security: [{ bearerAuth: [] }, { sessionCookie: [] }] }),
      responses: {
        ...(route.method === 'post' ? { '201': { description: 'Created or accepted' } } : {}),
        '200': { description: 'Successful response' },
        '400': { description: 'Invalid input' },
        '401': { description: 'Unauthenticated' },
        '403': { description: 'Forbidden' },
        '404': { description: 'Not found' },
      },
    };
  }
  paths['/api/v1/openapi.json'] = {
    get: { tags: ['meta'], operationId: 'get_openapi', security: [], responses: { '200': { description: 'OpenAPI document' } } },
  };
  return {
    openapi: '3.1.0',
    info: {
      title: 'Evenfall API',
      version,
      description: 'Versioned HTTP contract. /api keeps working as a legacy alias; new clients use /api/v1.',
    },
    servers: [{ url: '/' }],
    tags: [...new Set(API_ROUTES.map((r) => r.tag))].map((name) => ({ name })),
    components: {
      securitySchemes: {
        bearerAuth: { type: 'http', scheme: 'bearer' },
        sessionCookie: { type: 'apiKey', in: 'cookie', name: 'evenfall_session' },
      },
    },
    paths,
  };
}
