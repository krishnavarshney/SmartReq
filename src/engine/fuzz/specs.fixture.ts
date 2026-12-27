/** Shortened excerpts of public API descriptions, for checking generated cases against schemas people really write. */

export const petstore2 = {
  swagger: '2.0',
  info: { title: 'Swagger Petstore', version: '1.0.7' },
  host: 'petstore.swagger.io',
  basePath: '/v2',
  paths: {
    '/pet': {
      post: {
        consumes: ['application/json', 'application/xml'],
        parameters: [{ in: 'body', name: 'body', description: 'Pet object', required: true, schema: { $ref: '#/definitions/Pet' } }],
        responses: { 405: { description: 'Invalid input' } },
        security: [{ petstore_auth: ['write:pets', 'read:pets'] }],
      },
    },
    '/pet/findByStatus': {
      get: {
        parameters: [{ name: 'status', in: 'query', required: true, type: 'array', items: { type: 'string', enum: ['available', 'pending', 'sold'], default: 'available' }, collectionFormat: 'multi' }],
        responses: { 200: { description: 'ok', schema: { type: 'array', items: { $ref: '#/definitions/Pet' } } }, 400: { description: 'Invalid status value' } },
      },
    },
    '/store/order/{orderId}': {
      get: { parameters: [{ name: 'orderId', in: 'path', required: true, type: 'integer', maximum: 10, minimum: 1, format: 'int64' }], responses: { 200: { description: 'ok', schema: { $ref: '#/definitions/Order' } } } },
    },
  },
  securityDefinitions: { api_key: { type: 'apiKey', name: 'api_key', in: 'header' }, petstore_auth: { type: 'oauth2', authorizationUrl: 'https://petstore.swagger.io/oauth/authorize', flow: 'implicit', scopes: {} } },
  definitions: {
    Category: { type: 'object', properties: { id: { type: 'integer', format: 'int64' }, name: { type: 'string' } } },
    Tag: { type: 'object', properties: { id: { type: 'integer', format: 'int64' }, name: { type: 'string' } } },
    Order: { type: 'object', properties: { id: { type: 'integer', format: 'int64' }, quantity: { type: 'integer', format: 'int32' }, shipDate: { type: 'string', format: 'date-time' }, complete: { type: 'boolean' } } },
    Pet: {
      type: 'object',
      required: ['name', 'photoUrls'],
      properties: {
        id: { type: 'integer', format: 'int64' },
        category: { $ref: '#/definitions/Category' },
        name: { type: 'string', example: 'doggie' },
        photoUrls: { type: 'array', items: { type: 'string' } },
        tags: { type: 'array', items: { $ref: '#/definitions/Tag' } },
        status: { type: 'string', enum: ['available', 'pending', 'sold'] },
      },
    },
  },
};

export const petstore3 = {
  openapi: '3.0.2',
  info: { title: 'Swagger Petstore - OpenAPI 3.0', version: '1.0.17' },
  servers: [{ url: '/api/v3' }],
  paths: {
    '/user': { post: { requestBody: { content: { 'application/json': { schema: { $ref: '#/components/schemas/User' } } } }, responses: { default: { description: 'ok' } } } },
    '/customer': { post: { requestBody: { content: { 'application/json': { schema: { $ref: '#/components/schemas/Customer' } } } }, responses: { default: { description: 'ok' } } } },
  },
  components: {
    schemas: {
      User: { type: 'object', properties: { id: { type: 'integer', format: 'int64', example: 10 }, username: { type: 'string', example: 'theUser' }, email: { type: 'string', example: 'john@email.com' }, password: { type: 'string', example: '12345' }, userStatus: { type: 'integer', format: 'int32', example: 1 } } },
      Address: { type: 'object', properties: { street: { type: 'string', example: '437 Lytton' }, city: { type: 'string' }, zip: { type: 'string', example: '94301' } } },
      Customer: { type: 'object', properties: { id: { type: 'integer', format: 'int64' }, username: { type: 'string' }, address: { type: 'array', xml: { wrapped: true }, items: { $ref: '#/components/schemas/Address' } } } },
    },
  },
};

export const github = {
  openapi: '3.0.3',
  info: { title: 'GitHub v3 REST API', version: '1.1.4' },
  servers: [{ url: 'https://api.github.com' }],
  paths: {
    '/repos/{owner}/{repo}/issues': {
      parameters: [{ $ref: '#/components/parameters/owner' }, { $ref: '#/components/parameters/repo' }],
      get: {
        parameters: [
          { name: 'state', in: 'query', schema: { type: 'string', enum: ['open', 'closed', 'all'], default: 'open' } },
          { name: 'sort', in: 'query', schema: { type: 'string', enum: ['created', 'updated', 'comments'], default: 'created' } },
          { name: 'since', in: 'query', required: false, schema: { type: 'string', format: 'date-time' } },
          { name: 'per_page', in: 'query', schema: { type: 'integer', default: 30 } },
          { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
        ],
        responses: { 200: { description: 'ok' } },
      },
      post: {
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['title'],
                properties: {
                  title: { oneOf: [{ type: 'string' }, { type: 'integer' }] },
                  body: { type: 'string' },
                  assignee: { type: 'string', nullable: true },
                  milestone: { nullable: true, oneOf: [{ type: 'string' }, { type: 'integer' }] },
                  labels: {
                    type: 'array',
                    items: { oneOf: [{ type: 'string' }, { type: 'object', properties: { id: { type: 'integer' }, name: { type: 'string' }, description: { type: 'string', nullable: true }, color: { type: 'string', nullable: true } } }] },
                  },
                  assignees: { type: 'array', items: { type: 'string' } },
                },
              },
            },
          },
        },
        responses: { 201: { description: 'Created' } },
      },
    },
    '/repos/{owner}/{repo}/check-runs': {
      parameters: [{ $ref: '#/components/parameters/owner' }, { $ref: '#/components/parameters/repo' }],
      post: {
        requestBody: {
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['name', 'head_sha'],
                properties: {
                  name: { type: 'string' },
                  head_sha: { type: 'string' },
                  status: { type: 'string', enum: ['queued', 'in_progress', 'completed'], default: 'queued' },
                  started_at: { type: 'string', format: 'date-time' },
                  output: {
                    type: 'object',
                    required: ['title', 'summary'],
                    properties: {
                      title: { type: 'string' },
                      summary: { type: 'string', maxLength: 65535 },
                      annotations: {
                        type: 'array',
                        maxItems: 50,
                        items: { type: 'object', required: ['path', 'start_line', 'annotation_level'], properties: { path: { type: 'string' }, start_line: { type: 'integer' }, annotation_level: { type: 'string', enum: ['notice', 'warning', 'failure'] } } },
                      },
                    },
                  },
                  actions: { type: 'array', maxItems: 3, items: { type: 'object', required: ['label', 'identifier'], properties: { label: { type: 'string', maxLength: 20 }, identifier: { type: 'string', maxLength: 20 } } } },
                },
              },
            },
          },
        },
        responses: { 201: { description: 'Created' } },
      },
    },
  },
  components: { parameters: { owner: { name: 'owner', in: 'path', required: true, schema: { type: 'string' } }, repo: { name: 'repo', in: 'path', required: true, schema: { type: 'string' } } } },
};

export const spotify = {
  openapi: '3.0.3',
  info: { title: 'Spotify Web API', version: '1.0.0' },
  servers: [{ url: 'https://api.spotify.com/v1' }],
  security: [{ oauth_2_0: [] }],
  paths: {
    '/search': {
      get: {
        parameters: [
          { name: 'q', in: 'query', required: true, schema: { type: 'string' } },
          { name: 'type', in: 'query', required: true, explode: false, schema: { type: 'array', items: { type: 'string', enum: ['album', 'artist', 'playlist', 'track'] } } },
          { name: 'market', in: 'query', schema: { type: 'string' } },
          { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 0, maximum: 50, default: 20 } },
          { name: 'offset', in: 'query', schema: { type: 'integer', minimum: 0, maximum: 1000, default: 0 } },
        ],
        responses: { 200: { description: 'ok' } },
      },
    },
    '/playlists/{playlist_id}/tracks': {
      put: {
        parameters: [{ name: 'playlist_id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: { content: { 'application/json': { schema: { type: 'object', additionalProperties: true, properties: { uris: { type: 'array', items: { type: 'string' } }, range_start: { type: 'integer' }, insert_before: { type: 'integer' }, range_length: { type: 'integer' }, snapshot_id: { type: 'string' } } } } } },
        responses: { 200: { description: 'ok' } },
      },
    },
  },
  components: { securitySchemes: { oauth_2_0: { type: 'oauth2', flows: {} } } },
};
