import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const { Expression, NodeApiError, NodeHelpers, NodeOperationError, Workflow } = require('n8n-workflow');
const { LeapterOAuth2Api } = require('../dist/credentials/LeapterOAuth2Api.credentials.js');
const { accessTokenUsable, oauthKeys, oauthKeyState } = require('../dist/credentials/oauth-keys.js');
const { credentialTypeOf, controlPlaneRequest, engineRequest, provisionKey } = require('../dist/nodes/Leapter/cluster.js');
const { Leapter } = require('../dist/nodes/Leapter/Leapter.node.js');

const credential = new LeapterOAuth2Api();
const node = new Leapter();
const property = (name) => credential.properties.find((entry) => entry.name === name);
const derive = (name, fields) => {
  const value = property(name).default;
  return Expression.resolveWithoutWorkflow(value.startsWith('=') ? value.slice(1) : value, {
    $self: fields,
  });
};
const key = (id) => ({ id, key: `evaluation-${id}`, mintedAt: Date.now() });
let serial = 0;
const jwt = (claims) => `header.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.signature`;
const claimsOf = (token) => JSON.parse(Buffer.from(String(token).split('.')[1], 'base64url').toString());
function data({ expired = false, keys = {}, ...fields } = {}) {
  const claims = { sub: `member-${++serial}`, exp: Date.now() / 1000 + (expired ? -1 : 3600) };
  return {
    clusterUrl: 'https://cluster.example',
    runUrl: 'https://run.example',
    oauthTokenData: {
      // As the cluster's own sign-in service issues them: the id token names the client, the
      // access token names the cluster it may be presented to.
      id_token: jwt({ ...claims, aud: 'client-id' }),
      access_token: jwt({ ...claims, aud: 'https://cluster.example' }),
      refresh_token: 'refresh-token',
      leapter_eval_keys: keys,
    },
    ...fields,
  };
}

function context(credentials = data(), { authentication = 'oAuth2', answer, refresh } = {}) {
  const calls = [];
  const saved = [];
  const parameters = { authentication, project: 'test::app', operation: 'blueprint', inputMode: 'json', parametersJson: '{}' };
  const ctx = {
    calls, saved, credentials,
    getNode: () => ({
      name: 'Leapter', type: 'CUSTOM.leapter', typeVersion: 1, position: [0, 0], parameters,
      credentials: { leapterOAuth2Api: { id: 'credential', name: 'Leapter (Ada)' } },
    }),
    async getCredentials(type) {
      assert.equal(type, authentication === 'oAuth2' ? 'leapterOAuth2Api' : 'leapterApi');
      return credentials;
    },
    getNodeParameter: (name, ...rest) => parameters[name] ?? rest.find((value) => typeof value !== 'number' && typeof value !== 'object') ?? {},
    getInputData: () => [{ json: {} }],
    getExecutionId: () => 'execution',
    continueOnFail: () => false,
    addExecutionHints() {},
    helpers: {
      async httpRequest(options) {
        calls.push(options);
        if (answer) return await answer(options);
        if (options.url.endsWith('/keys')) return { key: 'new-evaluation-key', credential: { id: 'new-key-id' } };
        return { body: { result: 'ok' }, headers: { 'x-run-id': 'run-id' } };
      },
      async httpRequestWithAuthentication() { throw new Error('OAuth signing must not be used'); },
      async refreshOAuth2Token(type) {
        assert.equal(type, 'leapterOAuth2Api');
        if (refresh) await refresh();
        // The sign-in server answers a refresh with a new access token; the id token stays.
        const token = credentials.oauthTokenData;
        token.access_token = jwt({ ...claimsOf(token.access_token), exp: Date.now() / 1000 + 3600 });
        // n8n runs preAuthentication during refresh and persists the merged token data.
        const updated = await credential.preAuthentication.call(ctx, credentials);
        saved.push(updated.oauthTokenData);
        return updated.oauthTokenData;
      },
    },
  };
  return ctx;
}

const management = { method: 'GET', url: 'https://cluster.example/runtime-management/environments' };
const engine = { method: 'GET', url: 'https://run.example/runtime/api/v1/test/app/openapi' };

test('by default the credential signs in at the hosted cluster and asks only for the Client ID', () => {
  assert.equal(property('stage'), undefined);
  assert.equal(property('showAdvanced').default, false);
  // Leapter Server and Client ID are always shown; the Client ID has no shared default.
  assert.equal(property('customClusterUrl').displayOptions, undefined);
  assert.equal(property('customClientId').displayOptions, undefined);
  assert.equal(property('customClientId').default, '');
  assert.equal(property('customClientId').required, true);
  const defaults = Object.fromEntries(credential.properties.map(({ name, default: value }) => [name, value]));
  for (const fields of [{}, defaults]) {
    assert.equal(derive('clusterUrl', fields), 'https://runtime.leapter.com');
    assert.equal(derive('runUrl', fields), '');
    assert.equal(derive('clientId', fields), '');
    assert.equal(derive('authUrl', fields), 'https://runtime.leapter.com/auth/authorize');
    assert.equal(derive('accessTokenUrl', fields), 'https://runtime.leapter.com/auth/token');
  }
});

test('a SaaS user enters only the Client ID, and it survives n8n credential save', () => {
  const fields = { customClientId: ' int_abc ' };
  const saved = NodeHelpers.getNodeParameters(credential.properties, fields, false, false, null, null);
  assert.deepEqual(saved, fields);
  for (const values of [fields, saved]) {
    assert.equal(derive('clientId', values), 'int_abc');
    assert.equal(derive('clusterUrl', values), 'https://runtime.leapter.com');
    assert.equal(derive('authUrl', values), 'https://runtime.leapter.com/auth/authorize');
    assert.equal(derive('accessTokenUrl', values), 'https://runtime.leapter.com/auth/token');
  }
});

test("another cluster's sign-in is derived from its Leapter Server", () => {
  const fields = { customClusterUrl: ' https://cluster.example/ ', customClientId: 'int_abc' };
  const saved = NodeHelpers.getNodeParameters(credential.properties, fields, false, false, null, null);
  assert.deepEqual(saved, fields);
  for (const values of [fields, saved]) {
    assert.equal(derive('clusterUrl', values), 'https://cluster.example');
    assert.equal(derive('runUrl', values), '');
    assert.equal(derive('authUrl', values), 'https://cluster.example/auth/authorize');
    assert.equal(derive('accessTokenUrl', values), 'https://cluster.example/auth/token');
  }
});

test('advanced settings override the run address, the sign-in server and each sign-in URL', () => {
  const base = {
    showAdvanced: true, customClusterUrl: 'https://cluster.example', customClientId: 'int_abc',
    customRunUrl: 'https://run.example', customSignInServer: ' https://identity.example/auth/v1/ ',
  };
  // Match the credential editor's save, including its removal of non-displayed fields.
  const saved = NodeHelpers.getNodeParameters(credential.properties, base, false, false, null, null);
  assert.deepEqual(saved, base);
  for (const values of [base, saved]) {
    assert.equal(derive('runUrl', values), 'https://run.example');
    // An empty URL field takes the sign-in server with the path of the cluster's sign-in service.
    assert.equal(derive('authUrl', values), 'https://identity.example/auth/v1/authorize');
    assert.equal(derive('accessTokenUrl', values), 'https://identity.example/auth/v1/token');
  }
  // A filled URL field wins; spaces and trailing slashes are trimmed.
  const urls = {
    ...base,
    customAuthUrl: ' https://identity.example/oauth/authorize/ ',
    customAccessTokenUrl: ' https://identity.example/oauth/token// ',
  };
  assert.equal(derive('authUrl', urls), 'https://identity.example/oauth/authorize');
  assert.equal(derive('accessTokenUrl', urls), 'https://identity.example/oauth/token');
  // Each field stands alone: one filled field does not change the other.
  assert.equal(
    derive('accessTokenUrl', { ...base, customAuthUrl: urls.customAuthUrl }),
    'https://identity.example/auth/v1/token',
  );
  const advanced = credential.properties.filter((entry) => entry.displayOptions?.show?.showAdvanced?.includes(true));
  assert.deepEqual(advanced.map(({ name }) => name), [
    'customRunUrl', 'customSignInServer', 'customAuthUrl', 'customAccessTokenUrl',
  ]);
});

test('turning off advanced settings drops the overrides before and after n8n saves', () => {
  const plain = { customClusterUrl: 'https://cluster.example', customClientId: 'int_abc' };
  const fields = {
    ...plain,
    showAdvanced: false,
    customRunUrl: 'https://run.example',
    customSignInServer: 'https://identity.example/auth/v1',
    customAuthUrl: 'https://identity.example/oauth/authorize',
    customAccessTokenUrl: 'https://identity.example/oauth/token',
  };
  const saved = NodeHelpers.getNodeParameters(credential.properties, fields, false, false, null, null);
  assert.deepEqual(saved, plain);
  for (const name of ['clusterUrl', 'runUrl', 'clientId', 'authUrl', 'accessTokenUrl']) {
    assert.equal(derive(name, fields), derive(name, plain));
    assert.equal(derive(name, saved), derive(name, plain));
  }
});

test('sign-in uses PKCE, hides OAuth plumbing, and keeps keys inside token data only', () => {
  assert.equal(credential.name, 'leapterOAuth2Api');
  assert.equal(credential.displayName, 'Leapter OAuth2 API');
  assert.deepEqual(credential.extends, ['oAuth2Api']);
  assert.equal(property('grantType').default, 'pkce');
  assert.equal(property('scope').default, 'openid email profile');
  assert.equal(property('evalKeys'), undefined);
  assert.equal(credential.authenticate, undefined);
  assert.equal(credential.properties[0].type, 'notice');
  for (const name of ['authUrl', 'accessTokenUrl', 'clientId', 'clusterUrl', 'runUrl']) {
    assert.equal(property(name).type, 'hidden');
  }
});

test('authentication defaults to Service Account Key and binds each credential to its option', () => {
  const auth = node.description.properties.find((entry) => entry.name === 'authentication');
  assert.equal(auth.default, 'serviceAccountKey');
  assert.deepEqual(auth.options, [
    { name: 'Service Account Key', value: 'serviceAccountKey' }, { name: 'OAuth2', value: 'oAuth2' },
  ]);
  assert.deepEqual(node.description.credentials.map(({ name, displayOptions }) => [name, displayOptions.show.authentication]), [
    ['leapterApi', ['serviceAccountKey']], ['leapterOAuth2Api', ['oAuth2']],
  ]);
  assert.equal(credentialTypeOf({ getNode: () => ({ parameters: {} }) }), 'leapterApi');
});

test('management sends the access token as Bearer through plain HTTP, never the id token', async () => {
  const ctx = context();
  await controlPlaneRequest(ctx, { ...management, headers: { authorization: 'wrong', 'x-api-key': 'wrong', Accept: 'application/json' } });
  assert.deepEqual(ctx.calls[0].headers, { Accept: 'application/json', Authorization: `Bearer ${ctx.credentials.oauthTokenData.access_token}` });
  assert.equal(ctx.calls[0].disableFollowRedirect, true);
  // A token with time left is sent as it is: no refresh, so n8n stores nothing.
  assert.deepEqual(ctx.saved, []);
});

test('a spent access token is refreshed once and the request carries the fresh one', async () => {
  const ctx = context(data({ expired: true }));
  const spent = ctx.credentials.oauthTokenData.access_token;
  await controlPlaneRequest(ctx, management);
  assert.equal(ctx.saved.length, 1);
  const fresh = ctx.credentials.oauthTokenData.access_token;
  assert.notEqual(fresh, spent);
  assert.equal(ctx.calls.length, 1);
  assert.equal(ctx.calls[0].headers.Authorization, `Bearer ${fresh}`);
});

test('overlapping requests refresh a spent sign-in only once', async () => {
  const ctx = context(data({ expired: true }));
  await Promise.all([
    controlPlaneRequest(ctx, management),
    controlPlaneRequest(ctx, management),
    controlPlaneRequest(ctx, { ...management, url: 'https://cluster.example/runtime-management/environments/test/status' }),
  ]);
  assert.equal(ctx.saved.length, 1);
  const fresh = ctx.credentials.oauthTokenData.access_token;
  assert.equal(ctx.calls.length, 3);
  for (const call of ctx.calls) assert.equal(call.headers.Authorization, `Bearer ${fresh}`);
});

test('a refresh answered with the whole credential is read as well', async () => {
  const ctx = context(data({ expired: true }));
  const fresh = jwt({ sub: 'member', exp: Date.now() / 1000 + 3600 });
  ctx.helpers.refreshOAuth2Token = async () => ({ oauthTokenData: { access_token: fresh } });
  await controlPlaneRequest(ctx, management);
  assert.equal(ctx.calls[0].headers.Authorization, `Bearer ${fresh}`);
});

test('a sign-in that cannot be refreshed asks to reconnect and sends no request', async () => {
  const ctx = context(data({ expired: true }), { refresh: () => { throw new Error('refresh failed'); } });
  await assert.rejects(controlPlaneRequest(ctx, management), /sign-in could not be refreshed.*reconnect.*Runs keep working/);
  assert.deepEqual(ctx.calls, []);
  assert.deepEqual(ctx.saved, []);
});

test('engine sends only the evaluation key and keeps non-auth headers', async () => {
  const stored = key('app');
  const ctx = context(data({ keys: { 'test/app': stored } }));
  await engineRequest(ctx, 'test', 'app', {
    ...engine, headers: { Authorization: 'secret', authorization: 'secret', 'X-API-Key': 'old', 'x-api-key': 'old', 'X-Correlation-Id': 'execution' },
  });
  assert.deepEqual(ctx.calls[0].headers, { 'X-API-Key': stored.key, 'X-Correlation-Id': 'execution' });
  assert.equal(ctx.calls[0].disableFollowRedirect, true);
});

test('a missing key is created with the access token and saved immediately through OAuth refresh', async () => {
  const ctx = context();
  const bearer = ctx.credentials.oauthTokenData.access_token;
  await provisionKey(ctx, 'https://run.example', 'test', 'app');
  assert.equal(ctx.calls.length, 1);
  assert.equal(ctx.calls[0].method, 'POST');
  assert.equal(ctx.calls[0].url, 'https://cluster.example/runtime-management/environments/test/applications/app/keys');
  assert.equal(ctx.calls[0].headers.Authorization, `Bearer ${bearer}`);
  assert.deepEqual(ctx.calls[0].body, { reason: 'n8n node (sign in)', usedBy: 'n8n: Leapter (Ada)' });
  assert.equal(ctx.saved.length, 1);
  assert.equal(ctx.saved[0].leapter_eval_keys['test/app'].id, 'new-key-id');
  for (const name of ['access_token', 'refresh_token', 'id_token']) {
    assert.equal(ctx.saved[0][name], ctx.credentials.oauthTokenData[name]);
  }
});

test('a key is named after the credential on one line of at most 64 characters', async () => {
  for (const [name, expected] of [
    [undefined, 'n8n'],
    ['  ', 'n8n'],
    ['Line\nbreak here', 'n8n: Line break here'],
    ['x'.repeat(80), `n8n: ${'x'.repeat(59)}`],
    ['😀'.repeat(70), `n8n: ${'😀'.repeat(59)}`],
  ]) {
    const ctx = context();
    const getNode = ctx.getNode;
    ctx.getNode = () => ({ ...getNode(), credentials: { leapterOAuth2Api: { id: 'credential', name } } });
    await provisionKey(ctx, 'https://run.example', 'test', 'app');
    assert.equal(ctx.calls[0].body.usedBy, expected);
  }
});

test('a spent sign-in is refreshed before a key is created', async () => {
  const ctx = context(data({ expired: true }));
  const spent = ctx.credentials.oauthTokenData.access_token;
  // Saving the new key refreshes the sign-in a second time, so the credential's final token is
  // not the one the key was created with: keep the answer of each refresh.
  const refreshed = [];
  const refresh = ctx.helpers.refreshOAuth2Token;
  ctx.helpers.refreshOAuth2Token = async function (type) {
    const token = await refresh.call(this, type);
    refreshed.push(token.access_token);
    return token;
  };
  const [[item]] = await node.execute.call(ctx);
  assert.equal(item.json.result, 'ok');
  const mints = ctx.calls.filter(({ url }) => url.endsWith('/keys'));
  assert.equal(mints.length, 1);
  assert.notEqual(refreshed[0], spent);
  assert.equal(mints[0].headers.Authorization, `Bearer ${refreshed[0]}`);
});

test('a sign-in that cannot be refreshed creates no key and asks to reconnect', async () => {
  const ctx = context(data({ expired: true }), { refresh: () => { throw new Error('refresh failed'); } });
  await assert.rejects(node.execute.call(ctx), /Access to app needs a new sign-in: the Leapter sign-in could not be refreshed\. Open the credential and reconnect\./);
  assert.deepEqual(ctx.calls, []);
  assert.deepEqual(ctx.saved, []);
});

test('disconnect clears access to stored and cached keys and asks to connect without sending requests', async () => {
  const credentials = data({ keys: { 'test/app': key('stored') } });
  oauthKeyState(credentials).latest['test/app'] = key('cached');
  // n8n's Disconnect action deletes the entire OAuth token-data block.
  delete credentials.oauthTokenData;
  assert.deepEqual(oauthKeys(credentials), {});
  for (const method of [node.execute, node.methods.listSearch.searchProjects, node.methods.loadOptions.getOperations]) {
    const ctx = context(credentials);
    await assert.rejects(method.call(ctx), /The Leapter credential is not connected\. Open the credential and connect\./);
    assert.deepEqual(ctx.calls, []);
    assert.deepEqual(ctx.saved, []);
  }
});

test('sign-ins that cannot be refreshed block project and blueprint lists and send no requests', async () => {
  for (const method of [node.methods.listSearch.searchProjects, node.methods.loadOptions.getOperations]) {
    const ctx = context(data({ expired: true }), { refresh: () => { throw new Error('refresh failed'); } });
    await assert.rejects(method.call(ctx), /The Leapter sign-in could not be refreshed, so projects and blueprints cannot be listed\. Open the credential and reconnect\. Runs keep working\./);
    assert.deepEqual(ctx.calls, []);
    assert.deepEqual(ctx.saved, []);
  }
});

test('a run with a stored key is one engine request even after the sign-in expires', async () => {
  const ctx = context(data({ expired: true, keys: { 'test/app': key('app') } }));
  const [[item]] = await node.execute.call(ctx);
  assert.equal(item.json.result, 'ok');
  assert.equal(item.json._metadata.runId, 'run-id');
  assert.equal(ctx.calls.length, 1);
  assert.match(ctx.calls[0].url, /\/models\/blueprint\/runs$/);
  assert.equal(ctx.calls[0].headers.Authorization, undefined);
  assert.deepEqual(ctx.saved, []);
});

test('the access token expiry check has a 60 second margin and leaves unreadable tokens to the cluster', () => {
  for (const access_token of [undefined, '', jwt({ exp: Date.now() / 1000 + 59 })]) {
    assert.equal(accessTokenUsable({ access_token }), false);
  }
  // Only an expiry this node can read may refuse a token. An opaque one is the cluster's to judge.
  for (const access_token of ['opaque', 'x.invalid.y', jwt({}), jwt({ exp: 'later' }), jwt({ exp: Date.now() / 1000 + 61 })]) {
    assert.equal(accessTokenUsable({ access_token }), true);
  }
});

test('a sign-in is identified by its subject, so a refreshed access token keeps its key state', () => {
  const credentials = data();
  const state = oauthKeyState(credentials);
  credentials.oauthTokenData.access_token = jwt({ ...claimsOf(credentials.oauthTokenData.id_token) });
  assert.equal(oauthKeyState(credentials), state);
  // Without a readable subject the token itself identifies the sign-in, so the queue still works.
  const opaque = { ...credentials, oauthTokenData: { access_token: 'opaque' } };
  assert.equal(oauthKeyState(opaque), oauthKeyState({ ...opaque }));
  assert.notEqual(oauthKeyState(opaque), oauthKeyState({ ...credentials, oauthTokenData: { access_token: 'other' } }));
});

test('concurrent first uses mint once and stale copies preserve keys for other projects', async () => {
  const ctx = context();
  await Promise.all([
    provisionKey(ctx, 'https://run.example', 'test', 'app'),
    provisionKey(ctx, 'https://run.example', 'test', 'app'),
    provisionKey(ctx, 'https://run.example', 'test', 'other'),
  ]);
  assert.equal(ctx.calls.length, 2);
  assert.equal(ctx.saved.length, 2);
  assert.deepEqual(Object.keys(ctx.saved[1].leapter_eval_keys).sort(), ['test/app', 'test/other']);
});

test('a failed save is reported and retried without creating a duplicate key', async () => {
  let attempts = 0;
  const ctx = context(data(), { refresh: () => { if (++attempts === 1) throw new Error('refresh failed'); } });
  await assert.rejects(provisionKey(ctx, 'https://run.example', 'test', 'app'), /could not be saved.*reconnect/);
  await provisionKey(ctx, 'https://run.example', 'test', 'app');
  assert.equal(ctx.calls.length, 1);
  assert.equal(attempts, 2);
  assert.equal(ctx.saved.length, 1);
});

test('a refused mint leaves the queue usable and is not treated as a saved key', async () => {
  let attempts = 0;
  const ctx = context(data(), { answer: () => {
    if (++attempts === 1) throw Object.assign(new Error('Forbidden'), { response: { status: 403 } });
    return { key: 'evaluation-key', credential: { id: 'new-key' } };
  } });
  await assert.rejects(provisionKey(ctx, 'https://run.example', 'test', 'app'));
  assert.deepEqual(oauthKeys(ctx.credentials), {});
  await provisionKey(ctx, 'https://run.example', 'test', 'app');
  assert.equal(ctx.saved.length, 1);
});

for (const [status, expected] of [
  [401, /cluster rejected the Leapter sign-in.*reconnect/],
  [404, /could not find the requested environment, project or management endpoint/],
  [403, /signed-in account.*operator role/],
  [500, /Request failed with status 500/],
  [undefined, /offline/],
]) {
  test(`key creation failure (${status ?? 'network'}) is not retried by runs or field loads`, { timeout: 1500 }, async () => {
    for (const method of [node.execute, node.methods.resourceMapping.getOperationFields]) {
      const ctx = context(data(), { answer: ({ url }) => {
        if (url.endsWith('/status')) {
          return { environments: [{ applications: [{ slug: 'app', callable: [{ id: 'blueprint' }] }] }] };
        }
        assert.ok(url.endsWith('/keys'), 'no engine call before a key is created');
        throw Object.assign(new Error('offline'), status ? { response: { status, data: {}, headers: {} } } : {});
      } });
      if (method === node.execute) {
        await assert.rejects(method.call(ctx), expected);
      } else {
        const result = await method.call(ctx);
        assert.deepEqual(result.fields, []);
        assert.match(result.emptyFieldsNotice, expected);
      }
      assert.equal(ctx.calls.filter(({ url }) => url.endsWith('/keys')).length, 1);
      assert.deepEqual(ctx.saved, []);
    }
  });
}

test('field loads show management failures during blueprint discovery as notices', { timeout: 1500 }, async () => {
  for (const [status, expected] of [
    [401, /cluster rejected the Leapter sign-in.*reconnect/],
    [403, /signed-in account.*operator role/],
    [404, /could not find the requested environment/],
  ]) {
    const ctx = context(data(), { answer: () => {
      throw Object.assign(new Error('Refused'), { response: { status } });
    } });
    const result = await node.methods.resourceMapping.getOperationFields.call(ctx);
    assert.deepEqual(result.fields, []);
    assert.match(result.emptyFieldsNotice, expected);
    assert.equal(ctx.calls.length, 1);
    assert.ok(ctx.calls[0].url.endsWith('/status'));
    assert.deepEqual(ctx.saved, []);
  }
});

test('field loads show unrefreshable and disconnected sign-ins without making requests', async () => {
  for (const [credentials, options, expected] of [
    [data({ expired: true }), { refresh: () => { throw new Error('refresh failed'); } }, /could not be refreshed.*reconnect/],
    [data({ oauthTokenData: undefined }), {}, /not connected.*connect/],
  ]) {
    const ctx = context(credentials, options);
    const result = await node.methods.resourceMapping.getOperationFields.call(ctx);
    assert.deepEqual(result.fields, []);
    assert.match(result.emptyFieldsNotice, expected);
    assert.deepEqual(ctx.calls, []);
    assert.deepEqual(ctx.saved, []);
  }
});

test('field loads show expiry between discovery and key creation without minting a key', async () => {
  const credentials = data();
  const ctx = context(credentials, {
    answer: ({ url }) => {
      assert.ok(url.endsWith('/status'));
      credentials.oauthTokenData.access_token = jwt({ sub: 'member', exp: 1 });
      return { environments: [{ applications: [{ slug: 'app', callable: [{ id: 'blueprint' }] }] }] };
    },
    refresh: () => { throw new Error('refresh failed'); },
  });
  const result = await node.methods.resourceMapping.getOperationFields.call(ctx);
  assert.deepEqual(result.fields, []);
  assert.match(result.emptyFieldsNotice, /Access to app needs a new sign-in.*reconnect/);
  assert.equal(ctx.calls.length, 1);
  assert.deepEqual(ctx.saved, []);
});

test('field loads show key persistence failures and do not call the engine', { timeout: 1500 }, async () => {
  const ctx = context(data(), {
    answer: ({ url }) => {
      if (url.endsWith('/status')) {
        return { environments: [{ applications: [{ slug: 'app', callable: [{ id: 'blueprint' }] }] }] };
      }
      assert.ok(url.endsWith('/keys'), 'no engine request before the key is saved');
      return { key: 'evaluation-key', credential: { id: 'new-key' } };
    },
    refresh: () => { throw new Error('Save failed'); },
  });
  const result = await node.methods.resourceMapping.getOperationFields.call(ctx);
  assert.deepEqual(result.fields, []);
  assert.match(result.emptyFieldsNotice, /access key for app could not be saved.*reconnect/);
  assert.equal(ctx.calls.filter(({ url }) => url.endsWith('/keys')).length, 1);
  assert.deepEqual(ctx.saved, []);
});

test('an OAuth engine 403 refers to the evaluation key, not the signed-in account or service key', { timeout: 1500 }, async () => {
  const ctx = context(data({ keys: { 'test/app': key('app') } }), { answer: () => {
    throw Object.assign(new Error('Forbidden'), { response: { status: 403 } });
  } });
  await assert.rejects(node.execute.call(ctx), (error) => {
    assert.match(error.message, /engine refused the project's access key.*evaluation key/);
    assert.doesNotMatch(error.message, /operator|signed-in|service key|reconnect/i);
    return true;
  });
  assert.equal(ctx.calls.length, 1);
  assert.match(ctx.calls[0].url, /\/models\/blueprint\/runs$/);
  assert.deepEqual(ctx.saved, []);
});

test('management 401s ask to reconnect for project and blueprint lists, including with a saved key', async () => {
  for (const method of [node.methods.listSearch.searchProjects, node.methods.loadOptions.getOperations]) {
    const ctx = context(data({ keys: { 'test/app': key('app') } }), { answer: () => {
      throw Object.assign(new Error('Unauthorized'), { response: { status: 401 } });
    } });
    await assert.rejects(method.call(ctx), (error) => {
      assert.match(error.message, /cluster rejected the Leapter sign-in.*reconnect/);
      assert.doesNotMatch(error.message, /activat|minute|revoked/);
      return true;
    });
    // Blueprint discovery may also prewarm the engine with the already stored key.
    assert.equal(ctx.calls.filter(({ url }) => url.includes('/runtime-management/')).length, 1);
    assert.deepEqual(ctx.saved, []);
  }
});

test('only management failures become non-retryable: engine 401 and 404 retain activation status', async () => {
  for (const status of [401, 404]) {
    const ctx = context(data({ keys: { 'test/app': key('app') } }), { answer: () => {
      throw Object.assign(new Error('Not active'), { response: { status } });
    } });
    await assert.rejects(controlPlaneRequest(ctx, management), (error) => {
      assert.ok(error instanceof NodeOperationError);
      assert.equal(error.httpCode, undefined);
      return true;
    });
    await assert.rejects(engineRequest(ctx, 'test', 'app', engine), (error) => {
      assert.ok(error instanceof NodeApiError);
      assert.equal(error.httpCode, String(status));
      return true;
    });
  }
});

test('in-memory keys are isolated by sign-in and cluster, and stored keys are cluster-bound', async () => {
  const ctx = context();
  await provisionKey(ctx, 'https://run.example', 'test', 'app');
  assert.deepEqual(oauthKeys(data()), {});
  assert.deepEqual(oauthKeys({ ...ctx.credentials, clusterUrl: 'https://another.example' }), {});
  const savedElsewhere = { ...ctx.credentials, clusterUrl: 'https://another.example', oauthTokenData: ctx.saved[0] };
  assert.deepEqual(oauthKeys(savedElsewhere), {});
});

test('reconnect carries stored keys into a new sign-in without dropping any tokens', async () => {
  const credentials = data({ keys: { 'test/app': key('app'), 'test/other': key('other') } });
  const { oauthTokenData } = await credential.preAuthentication.call({}, credentials);
  assert.deepEqual(oauthTokenData, credentials.oauthTokenData);
  assert.deepEqual(oauthKeyState(credentials).latest, {});
});

test('plain OAuth requests refuse insecure remote addresses before sending credentials', async () => {
  const ctx = context(data({ clusterUrl: 'http://insecure.example', keys: { 'test/app': key('app') } }));
  await assert.rejects(controlPlaneRequest(ctx, { ...management, url: 'http://insecure.example/runtime-management/environments' }), /not https/);
  await assert.rejects(engineRequest(ctx, 'test', 'app', { ...engine, url: 'http://insecure.example/runtime/api/v1/test/app/openapi' }), /not https/);
  await assert.rejects(provisionKey(ctx, 'https://run.example', 'test', 'other'), /not https/);
  assert.deepEqual(ctx.calls, []);
});

test('a refresh that skips preAuthentication must not silently lose a newly created key', async () => {
  const ctx = context();
  const save = ctx.helpers.refreshOAuth2Token;
  ctx.helpers.refreshOAuth2Token = async () => ctx.credentials.oauthTokenData;
  await assert.rejects(provisionKey(ctx, 'https://run.example', 'test', 'app'), /could not be saved/);
  ctx.helpers.refreshOAuth2Token = save;
  await provisionKey(ctx, 'https://run.example', 'test', 'app');
  assert.equal(ctx.calls.length, 1);
  assert.equal(ctx.saved.length, 1);
});

test('OAuth permission failures name the signed-in account and required role', async () => {
  const ctx = context(data(), { answer: () => {
    throw Object.assign(new Error('Forbidden'), { response: { status: 403 } });
  } });
  await assert.rejects(node.execute.call(ctx), /signed-in account.*operator role/);
});


test('n8n fills the default and accepts the old credential when loading an unchanged saved workflow', () => {
  const savedNode = {
    name: 'Leapter', type: 'CUSTOM.leapter', typeVersion: 1, position: [0, 0],
    parameters: { project: { __rl: true, mode: 'list', value: 'test::app' }, operation: 'blueprint' },
    credentials: { leapterApi: { id: 'existing-credential', name: 'Leapter API' } },
  };
  const workflow = new Workflow({
    id: 'saved-workflow', nodes: [savedNode], connections: {}, active: false,
    nodeTypes: { getByNameAndVersion: () => node },
  });
  const loaded = workflow.getNode('Leapter');
  assert.equal(loaded.parameters.authentication, 'serviceAccountKey');
  const displayed = node.description.credentials.filter((entry) =>
    NodeHelpers.displayParameter(loaded.parameters, entry, loaded, node.description, loaded.parameters),
  );
  assert.deepEqual(displayed.map((entry) => entry.name), ['leapterApi']);
  assert.deepEqual(loaded.credentials, savedNode.credentials);
});
