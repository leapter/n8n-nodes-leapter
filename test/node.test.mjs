import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

// The compiled build: `pnpm test` runs tsc first
const require = createRequire(import.meta.url);
const { Leapter } = require('../dist/nodes/Leapter/Leapter.node.js');
const { RUN_ADDRESS_MISSING } = require('../dist/nodes/Leapter/cluster.js');
const { NodeApiError, NodeHelpers } = require('n8n-workflow');

const NODE = { name: 'Leapter', type: 'CUSTOM.leapter', typeVersion: 1, position: [0, 0], parameters: {} };

const node = new Leapter();

// As httpRequestWithAuthentication throws: a NodeApiError around the axios error
class AxiosError extends Error {}
const failed = (status, data) =>
  new NodeApiError(
    NODE,
    Object.assign(new AxiosError(`Request failed with status code ${status}`), {
      response: { status, data, headers: {} },
    }),
  );
// The control plane's answer to a path it does not know, such as an engine path
const controlPlane404 = () =>
  failed(404, {
    type: 'https://docs.leapter.com/problems/runtime-management/unknown-endpoint',
    title: 'Not Found',
    status: 404,
  });
// An engine's answer for a project it does not serve (yet)
const engine404 = () => failed(404, '404 page not found');

const ran = () => ({ body: { total: 3 }, headers: { 'x-run-id': 'run-1' } });

// An execution or field-load context for project dev::app, blueprint bp-1, whose credential holds
// a key for the project. `answer` gets each request through the credential; `parameters` replaces
// node parameters.
let serial = 0;
function context({
  credential = {},
  answer = ran,
  parameters: changed = {},
  items = [{ json: {} }],
  continueOnFail = false,
} = {}) {
  serial += 1;
  const calls = [];
  const hints = [];
  const parameters = {
    project: 'dev::app',
    operation: 'bp-1',
    inputMode: 'json',
    parametersJson: '{"a":1}',
    ...changed,
  };
  return {
    calls,
    hints,
    getInputData: () => items,
    getExecutionId: () => 'execution-1',
    getNode: () => NODE,
    async getCredentials() {
      return {
        serviceKey: `lk_mgmt_node_${serial}`,
        clusterUrl: 'https://cluster.example',
        evalKeys: JSON.stringify({ 'dev/app': { id: 'id-1', key: 'lk_dev_app', mintedAt: 1 } }),
        ...credential,
      };
    },
    // Execution: (name, itemIndex, fallback); field load: (name, fallback)
    getNodeParameter: (name, ...rest) =>
      parameters[name] ?? rest.find((value) => typeof value !== 'number' && typeof value !== 'object') ?? {},
    continueOnFail: () => continueOnFail,
    addExecutionHints: (hint) => hints.push(hint),
    helpers: {
      async httpRequestWithAuthentication(_type, options) {
        calls.push(`${options.method} ${options.url}`);
        return answer(options);
      },
      async httpRequest(options) {
        calls.push(`${options.method} ${options.url}`);
        throw new Error('no request without the credential expected');
      },
    },
  };
}

test('a run with a key is one request, to the Leapter Server', async () => {
  const ctx = context();
  const [[item]] = await node.execute.call(ctx);
  assert.deepEqual(ctx.calls, ['POST https://cluster.example/runtime/api/v1/dev/app/models/bp-1/runs']);
  assert.equal(item.json.total, 3);
  assert.equal(item.json._metadata.runId, 'run-1');
});

test('a run goes to the Run Address when the credential has one', async () => {
  const ctx = context({ credential: { runUrl: ' http://localhost:3003/ ' } });
  await node.execute.call(ctx);
  assert.deepEqual(ctx.calls, ['POST http://localhost:3003/runtime/api/v1/dev/app/models/bp-1/runs']);
});

test('a Run Address over http to another machine is refused before any request', async () => {
  const ctx = context({ credential: { runUrl: 'http://cluster.example' } });
  await assert.rejects(node.execute.call(ctx), /is not https:\/\//);
  assert.deepEqual(ctx.calls, []);
});

test('a run that reaches the control plane fails at once and names Run Address', async () => {
  const ctx = context({
    answer: () => {
      throw controlPlane404();
    },
  });
  await assert.rejects(node.execute.call(ctx), (error) => error.message === RUN_ADDRESS_MISSING);
  assert.equal(ctx.calls.length, 1);
});

test("an engine's 404 still counts as activation and asks whether the blueprint is public", async () => {
  const ctx = context({
    answer: ({ url }) => {
      if (url.endsWith('/status')) {
        return { environments: [{ applications: [{ slug: 'app', callable: [] }] }] };
      }
      throw engine404();
    },
  });
  await assert.rejects(node.execute.call(ctx), /is not a public blueprint of app/);
  assert.deepEqual(ctx.calls, [
    'POST https://cluster.example/runtime/api/v1/dev/app/models/bp-1/runs',
    'GET https://cluster.example/runtime-management/environments/dev/status',
  ]);
});

test('a field load that reaches the control plane shows the Run Address notice at once', async () => {
  const ctx = context({
    answer: ({ url }) => {
      if (url.endsWith('/status')) {
        return { environments: [{ applications: [{ slug: 'app', callable: [{ id: 'bp-1' }] }] }] };
      }
      throw controlPlane404();
    },
  });
  const answer = await node.methods.resourceMapping.getOperationFields.call(ctx);
  assert.deepEqual(answer, { fields: [], emptyFieldsNotice: RUN_ADDRESS_MISSING });
  assert.deepEqual(ctx.calls, [
    'GET https://cluster.example/runtime-management/environments/dev/status',
    'GET https://cluster.example/runtime/api/v1/dev/app/openapi',
  ]);
});

// The cluster's answers for project dev::app with blueprint bp-1: `/status`, then the engine
const STATUS = { environments: [{ applications: [{ slug: 'app', callable: [{ id: 'bp-1', name: 'Blueprint' }] }] }] };
const serving = (engine) => (options) => (options.url.endsWith('/status') ? STATUS : engine(options));
const unauthorized = () => {
  throw failed(401, { detail: 'Unauthorized' });
};

// The OpenAPI document of a project whose blueprint bp-1 takes `schema` as its input
const documentWith = (schema, components = {}) => ({
  paths: {
    '/models/bp-1/runs': { post: { requestBody: { content: { 'application/json': { schema } } } } },
  },
  components: { schemas: components },
});
const fieldsOf = async (document) => {
  const ctx = context({ answer: serving(() => document) });
  return (await node.methods.resourceMapping.getOperationFields.call(ctx)).fields;
};
const field = (id, displayName, type, more = {}) => ({
  id,
  displayName,
  required: false,
  defaultMatch: false,
  display: true,
  type,
  canBeUsedToMatch: false,
  ...more,
});

// n8n-workflow's sleep() is a setTimeout: let the pending requests settle, then pass 10 s
const settle = () => new Promise((resolve) => setImmediate(resolve));
async function passRetryIntervals(t, count) {
  for (let interval = 0; interval < count; interval++) {
    await settle();
    t.mock.timers.tick(10_000);
  }
}
const mockClock = (t) => t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });

test("a blueprint's inputs become fields of the matching type", async () => {
  const fields = await fieldsOf(
    documentWith({
      required: ['name'],
      properties: {
        name: { type: 'string', description: 'Full name' },
        age: { type: 'integer' },
        score: { type: 'number' },
        active: { type: 'boolean' },
        address: { type: 'object' },
        untyped: {},
        unknown: { type: 'date' },
      },
    }),
  );
  assert.deepEqual(fields, [
    field('body.name', 'name - Full name', 'string', { required: true }),
    field('body.age', 'age', 'number'),
    field('body.score', 'score', 'number'),
    field('body.active', 'active', 'boolean'),
    field('body.address', 'address', 'object'),
    field('body.untyped', 'untyped', 'string'),
    field('body.unknown', 'unknown', 'string'),
  ]);
});

test('an input with fixed values becomes a dropdown, a list an array field without a made-up default', async () => {
  const fields = await fieldsOf(
    documentWith({
      properties: {
        level: { type: 'string', enum: ['low', 'high'] },
        tags: { type: 'array', items: { type: 'string' }, description: 'Labels' },
        counts: { type: 'array', items: { type: 'integer' } },
        anything: { type: 'array' },
      },
    }),
  );
  assert.deepEqual(fields, [
    field('body.level', 'level', 'options', {
      options: [
        { name: 'low', value: 'low' },
        { name: 'high', value: 'high' },
      ],
    }),
    field('body.tags', 'tags - Labels', 'array'),
    field('body.counts', 'counts', 'array'),
    field('body.anything', 'anything', 'array'),
  ]);
});

test('a number choice, which the cluster writes as nested anyOf, becomes a dropdown of numbers', async () => {
  const one = (value) => ({ type: 'number', enum: [value] });
  const fields = await fieldsOf(
    documentWith(
      {
        properties: {
          stars: { description: 'Rating', anyOf: [{ anyOf: [one(1), one(2)] }, one(3)] },
          referenced: { anyOf: [{ $ref: '#/components/schemas/Low' }, one(20)] },
          open: { anyOf: [one(1), { type: 'number' }] },
          empty: { anyOf: [] },
        },
      },
      { Low: { type: 'number', enum: [10] } },
    ),
  );
  assert.deepEqual(fields, [
    field('body.stars', 'stars - Rating', 'options', {
      options: [
        { name: '1', value: 1 },
        { name: '2', value: 2 },
        { name: '3', value: 3 },
      ],
    }),
    field('body.referenced', 'referenced', 'options', {
      options: [
        { name: '10', value: 10 },
        { name: '20', value: 20 },
      ],
    }),
    // A leaf without fixed values: not a choice, so the field stays as it was.
    field('body.open', 'open', 'string'),
    field('body.empty', 'empty', 'string'),
  ]);
});

test('a list without a description shows the description of its items, which names the allowed values', async () => {
  const fields = await fieldsOf(
    documentWith(
      {
        properties: {
          tags: {
            type: 'array',
            items: { type: 'string', enum: ['new', 'vip'], description: 'Labels Allowed options are [new, vip]' },
          },
          own: { type: 'array', description: 'Own text', items: { type: 'string', description: 'Item text' } },
          referenced: { type: 'array', items: { $ref: '#/components/schemas/Label' } },
        },
      },
      { Label: { type: 'string', description: 'A label' } },
    ),
  );
  assert.deepEqual(fields, [
    field('body.tags', 'tags - Labels Allowed options are [new, vip]', 'array'),
    field('body.own', 'own - Own text', 'array'),
    field('body.referenced', 'referenced - A label', 'array'),
  ]);
});

test("references into the document's schemas are followed, for the input and for a field", async () => {
  const fields = await fieldsOf(
    documentWith(
      { $ref: '#/components/schemas/Input' },
      {
        Input: { required: ['level'], properties: { level: { $ref: '#/components/schemas/Level' } } },
        Level: { type: 'string', enum: ['low', 'high'], description: 'Risk' },
      },
    ),
  );
  assert.equal(fields.length, 1);
  assert.equal(fields[0].displayName, 'level - Risk');
  assert.equal(fields[0].type, 'options');
  assert.equal(fields[0].required, true);
});

test('a blueprint without inputs gets one hidden placeholder field', async () => {
  const placeholder = [
    field('__leapter_no_inputs', 'This blueprint takes no inputs', 'string', { display: false }),
  ];
  assert.deepEqual(await fieldsOf({ paths: { '/models/bp-1/runs': { post: {} } } }), placeholder);
  assert.deepEqual(await fieldsOf(documentWith({ type: 'object' })), placeholder);
});

test("a document without the blueprint's run path fails the field load", async () => {
  await assert.rejects(
    fieldsOf({ paths: { '/models/other/runs': { post: {} } } }),
    /Failed to load operation fields: Path \/models\/bp-1\/runs not found in spec/,
  );
});

test('a field load asks 7 times over a minute, then says the access is still not active', async (t) => {
  mockClock(t);
  const ctx = context({ answer: serving(unauthorized) });
  const load = node.methods.resourceMapping.getOperationFields.call(ctx);
  await passRetryIntervals(t, 6);
  assert.deepEqual(await load, {
    fields: [],
    emptyFieldsNotice: 'Access to app is still not active after a minute. Click Retry to try again.',
  });
  assert.equal(ctx.calls.filter((call) => call.endsWith('/openapi')).length, 7);
});

test('a Visual Mapping run sends the mapped fields, lists and objects parsed from their JSON text', async () => {
  let sent;
  const ctx = context({
    parameters: {
      inputMode: 'visual',
      parameters: {
        value: {
          'body.name': 'Ann',
          'body.age': 41,
          'body.tags': ' ["a", "b"] ',
          'body.address': '{"city": "Ulm"}',
          'body.note': '[not JSON]',
          __leapter_no_inputs: '',
          other: 'not a blueprint input',
        },
      },
    },
    answer: (options) => {
      sent = options;
      return ran();
    },
  });
  const [[item]] = await node.execute.call(ctx);
  assert.deepEqual(sent.body, {
    name: 'Ann',
    age: 41,
    tags: ['a', 'b'],
    address: { city: 'Ulm' },
    note: '[not JSON]',
  });
  assert.equal(sent.headers['X-Correlation-Id'], 'execution-1');
  assert.deepEqual(item.pairedItem, { item: 0 });
});

// A Visual Mapping run whose body the test reads back
async function sentBody(mapping, json = {}) {
  let sent;
  const ctx = context({
    parameters: { inputMode: 'visual', parameters: mapping },
    items: [{ json }],
    answer: (options) => {
      sent = options;
      return ran();
    },
  });
  await node.execute.call(ctx);
  return sent.body;
}

test('Map Automatically sends the input fields named like a blueprint input, and nothing else', async () => {
  const body = await sentBody(
    {
      mappingMode: 'autoMapInputData',
      value: null,
      schema: [{ id: 'body.positionen' }, { id: 'body.name' }, { id: '__leapter_no_inputs' }],
    },
    { positionen: [1, 2], name: 'Acme', other: true, __leapter_no_inputs: 'x' },
  );
  assert.deepEqual(body, { positionen: [1, 2], name: 'Acme' });
});

test("Map Automatically keeps an item's string a string, even when it looks like JSON", async () => {
  const body = await sentBody(
    { mappingMode: 'autoMapInputData', value: null, schema: [{ id: 'body.note' }] },
    { note: '["draft"]' },
  );
  assert.deepEqual(body, { note: '["draft"]' });
});

test('mapped list inputs are sent as arrays, from JSON text (as 0.2.0 saved them) or an array', async () => {
  const body = await sentBody({
    mappingMode: 'defineBelow',
    value: { 'body.saved': '[1, 2, 3]', 'body.mapped': ['a'] },
  });
  assert.deepEqual(body, { saved: [1, 2, 3], mapped: ['a'] });
});

test('a Visual Mapping run of a blueprint without inputs sends an empty body', async () => {
  let sent;
  const ctx = context({
    parameters: { inputMode: 'visual', parameters: { value: { __leapter_no_inputs: '' } } },
    answer: (options) => {
      sent = options;
      return ran();
    },
  });
  await node.execute.call(ctx);
  assert.deepEqual(sent.body, {});
});

test('Parameters (JSON) takes an object or its JSON text', async () => {
  for (const parametersJson of ['{"a": {"b": [1]}}', { a: { b: [1] } }]) {
    let sent;
    const ctx = context({
      parameters: { parametersJson },
      answer: (options) => {
        sent = options;
        return ran();
      },
    });
    await node.execute.call(ctx);
    assert.deepEqual(sent.body, { a: { b: [1] } });
  }
});

test('Parameters (JSON) that is not a JSON object fails before any request', async () => {
  const invalid = context({ parameters: { parametersJson: '{"a": 1' } });
  await assert.rejects(node.execute.call(invalid), /Parameters \(JSON\) is not valid JSON/);
  assert.deepEqual(invalid.calls, []);

  for (const parametersJson of ['[1, 2]', '"text"', '3', 'null']) {
    const ctx = context({ parameters: { parametersJson } });
    await assert.rejects(node.execute.call(ctx), /Parameters \(JSON\) must be a JSON object/);
    assert.deepEqual(ctx.calls, []);
  }
});

test('a project value that is not environment::application fails before any request', async () => {
  for (const project of ['', 'dev', 'dev::', 'dev::app::extra']) {
    const ctx = context({ parameters: { project } });
    await assert.rejects(node.execute.call(ctx), /No project selected/);
    assert.deepEqual(ctx.calls, []);
  }
});

test('the project list has every project with a public blueprint, sorted, and filters by the search text', async () => {
  const applications = {
    dev: [
      { slug: 'zeta', callable: [{ id: 'bp-1', name: 'Blueprint' }] },
      { slug: 'empty', callable: [] },
      { slug: 'beta', callable: [{ id: 'bp-2', name: 'Blueprint' }] },
    ],
    prod: [{ slug: 'alpha', callable: [{ id: 'bp-3', name: 'Blueprint' }] }, { slug: 'undeployed' }],
  };
  const answer = ({ url }) => {
    const environment = /environments\/([^/]+)\/status$/.exec(url)?.[1];
    return environment
      ? { environments: [{ applications: applications[environment] }] }
      : { environments: [{ slug: 'dev' }, { slug: 'prod' }] };
  };
  const all = await node.methods.listSearch.searchProjects.call(context({ answer }));
  assert.deepEqual(all, {
    results: [
      { name: 'dev · beta', value: 'dev::beta' },
      { name: 'dev · zeta', value: 'dev::zeta' },
      { name: 'prod · alpha', value: 'prod::alpha' },
    ],
  });
  const found = await node.methods.listSearch.searchProjects.call(context({ answer }), ' PROD ');
  assert.deepEqual(found, { results: [{ name: 'prod · alpha', value: 'prod::alpha' }] });
});

test('with one environment the project list shows the project names alone', async () => {
  const answer = ({ url }) => (url.endsWith('/status') ? STATUS : { environments: [{ slug: 'dev' }] });
  const ctx = context({ answer });
  assert.deepEqual(await node.methods.listSearch.searchProjects.call(ctx), {
    results: [{ name: 'app', value: 'dev::app' }],
  });
  assert.deepEqual(ctx.calls, [
    'GET https://cluster.example/runtime-management/environments',
    'GET https://cluster.example/runtime-management/environments/dev/status',
  ]);
});

test("the blueprint list is sorted by name and requests the project's engine ahead of the field load", async () => {
  const callable = [
    { id: 'bp-1', name: 'Blueprint' },
    { id: 'bp-0', name: 'Appraisal' },
  ];
  const ctx = context({
    answer: ({ url }) =>
      url.endsWith('/status') ? { environments: [{ applications: [{ slug: 'app', callable }] }] } : {},
  });
  assert.deepEqual(await node.methods.loadOptions.getOperations.call(ctx), [
    { name: 'Appraisal', value: 'bp-0' },
    { name: 'Blueprint', value: 'bp-1' },
  ]);
  await settle();
  assert.deepEqual([...ctx.calls].sort(), [
    'GET https://cluster.example/runtime-management/environments/dev/status',
    'GET https://cluster.example/runtime/api/v1/dev/app/openapi',
  ]);
});

test('without a project the blueprint list is empty and nothing is requested', async () => {
  const ctx = context({ parameters: { project: '' } });
  assert.deepEqual(await node.methods.loadOptions.getOperations.call(ctx), []);
  await settle();
  assert.deepEqual(ctx.calls, []);
});

test("with Continue On Fail a failed run becomes an item with the error and the cluster's answer", async () => {
  let requests = 0;
  const ctx = context({
    items: [{ json: {} }, { json: {} }],
    continueOnFail: true,
    answer: () => {
      requests += 1;
      if (requests === 1) {
        throw failed(422, { title: 'Unprocessable', detail: 'age must be a number' });
      }
      return ran();
    },
  });
  const [[refused, succeeded]] = await node.execute.call(ctx);
  assert.equal(refused.json.statusCode, 422);
  assert.equal(refused.json.detail, 'age must be a number');
  assert.equal(typeof refused.json.error, 'string');
  assert.deepEqual(refused.pairedItem, { item: 0 });
  assert.equal(succeeded.json.total, 3);
  assert.deepEqual(succeeded.pairedItem, { item: 1 });
});

test('with Continue On Fail an error without an answer of the cluster is the message alone', async () => {
  const ctx = context({ continueOnFail: true, parameters: { parametersJson: '[]' } });
  const [[item]] = await node.execute.call(ctx);
  assert.deepEqual(item.json, {
    error: 'Blueprint execution failed: Parameters (JSON) must be a JSON object.',
  });
});

test('a run that waited for its access says for how long', async (t) => {
  mockClock(t);
  let requests = 0;
  const ctx = context({
    answer: () => {
      requests += 1;
      return requests === 1 ? unauthorized() : ran();
    },
  });
  const run = node.execute.call(ctx);
  await passRetryIntervals(t, 1);
  const [[item]] = await run;
  assert.equal(item.json.total, 3);
  assert.deepEqual(ctx.hints, [
    { message: 'Access to app was activated; this run waited 10 s.', type: 'info', location: 'outputPane' },
  ]);
});

test('a run without a wait adds no hint', async () => {
  const ctx = context();
  await node.execute.call(ctx);
  assert.deepEqual(ctx.hints, []);
});

test('a run asks 7 times over a minute, then fails', async (t) => {
  mockClock(t);
  const ctx = context({ answer: unauthorized });
  const run = node.execute.call(ctx);
  const refused = assert.rejects(run);
  await passRetryIntervals(t, 6);
  await refused;
  assert.equal(ctx.calls.length, 7);
});

// --- What n8n's scanner checks ---

test('Input Mode is a required choice with a default', () => {
  const inputMode = node.description.properties.find((entry) => entry.name === 'inputMode');
  assert.equal(inputMode.required, true);
  assert.equal(inputMode.default, 'visual');
});

test('a node saved without Input Mode gets Visual Mapping and has no missing parameter', () => {
  // As an older version of the node saved it: n8n does not store a value that equals the default
  const saved = { ...NODE, parameters: { project: { __rl: true, mode: 'list', value: 'dev::app' }, operation: 'bp-1' } };
  const parameters = NodeHelpers.getNodeParameters(
    node.description.properties,
    saved.parameters,
    true,
    false,
    saved,
    node.description,
  );
  assert.equal(parameters.inputMode, 'visual');
  const issues = NodeHelpers.getNodeParametersIssues(
    node.description.properties,
    { ...saved, parameters },
    node.description,
  );
  assert.equal(issues?.parameters?.inputMode, undefined);
});

test("the codex names the node by the package name and the node's name, joined by a dot", () => {
  const codex = require('../nodes/Leapter/Leapter.node.json');
  const { name } = require('../package.json');
  assert.equal(codex.node, `${name}.${node.description.name}`);
});
