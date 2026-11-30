import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('Code.gs', import.meta.url), 'utf8');
const origin = 'https://bandarlog.app';
const group = 'a'.repeat(32);
const token = 'b'.repeat(64);

function fixture({ document, responses = [] } = {}) {
  const properties = new Map();
  const calls = [];
  const context = vm.createContext({
    PropertiesService: {
      getUserProperties: () => ({
        getProperty: (name) => properties.get(name),
        setProperty: (name, value) => properties.set(name, value),
        deleteProperty: (name) => properties.delete(name),
      }),
    },
    DocumentApp: {
      TabType: { DOCUMENT_TAB: 'document' },
      getActiveDocument: () => document,
    },
    LockService: { getUserLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    Session: { getScriptTimeZone: () => 'Europe/Madrid' },
    UrlFetchApp: {
      fetch(url, options) {
        calls.push({ url, options });
        const { status = 200, body } = responses.shift();
        return { getResponseCode: () => status, getContentText: () => JSON.stringify(body) };
      },
    },
  });
  vm.runInContext(source, context);
  return { context, calls, properties };
}

function tab(text, children = []) {
  return {
    getType: () => 'document',
    asDocumentTab: () => ({ getBody: () => ({ getText: () => text }) }),
    getChildTabs: () => children,
  };
}

test('selected text preserves partial ranges and never reads other document text', () => {
  const { context } = fixture();
  const result = context.readDocument_(
    {
      getSelection: () => ({
        getRangeElements: () => [
          {
            getElement: () => ({ getText: () => 'abcENCARGOdef' }),
            isPartial: () => true,
            getStartOffset: () => 3,
            getEndOffsetInclusive: () => 9,
          },
          { getElement: () => ({ getText: () => 'otro párrafo' }), isPartial: () => false },
        ],
      }),
      getTabs: () => assert.fail('the unselected document must stay untouched'),
    },
    'selection',
  );
  assert.equal(result, 'ENCARGO\notro párrafo');
  assert.throws(
    () => context.readDocument_({ getSelection: () => null }, 'selection'),
    /Selecciona texto/,
  );
});

test('document mode reads tabs and subtabs and rejects content beyond the size limit', () => {
  const { context } = fixture();
  assert.equal(
    context.readDocument_(
      { getTabs: () => [tab('primera', [tab('hija')]), tab('final')] },
      'document',
    ),
    'primera\nhija\nfinal',
  );
  assert.throws(
    () => context.readDocument_({ getTabs: () => [tab('a'.repeat(24000)), tab('b')] }, 'document'),
    /supera el límite/,
  );
});

test('calls the fixed origin, exchanges a PKCE code and keeps the bearer out of sidebar state', () => {
  const { context, calls, properties } = fixture({
    document: { getTabs: () => [tab('Un acta sintética')] },
    responses: [
      {
        body: { access_token: token, expires_in: 28800, scope: 'connection:read document:analyze' },
      },
      { body: { analysisId: 'sample-id', suggestions: [{ title: 'Tarea' }] } },
    ],
  });
  const groupUrl = origin + '/g/' + group + '/';
  const code = 'c'.repeat(64);
  const verifier = 'A'.repeat(43);
  for (const bad of [
    origin + '.example/g/' + group,
    groupUrl + '?next=https://example.test',
    'https://example.test/g/' + group,
  ]) {
    assert.throws(() => context.linkBandarlog(bad, code, verifier), /enlace privado/);
  }
  assert.equal(calls.length, 0);
  assert.doesNotMatch(
    JSON.stringify(context.linkBandarlog(groupUrl, code, verifier)),
    new RegExp(token),
  );
  assert.equal(calls[0].url, groupUrl + 'api/integrations/google-docs/token');
  assert.deepEqual(JSON.parse(calls[0].options.payload), {
    grant_type: 'authorization_code',
    code,
    code_verifier: verifier,
  });
  const result = context.analyzeBandarlog('document', '2026-11-30', 'Europe/Madrid');
  assert.equal(result.suggestions[0].title, 'Tarea');
  assert.equal(calls[1].options.headers.Authorization, 'Bearer ' + token);
  assert.equal(calls[1].options.followRedirects, false);
  assert.deepEqual(JSON.parse(calls[1].options.payload), {
    content: 'Un acta sintética',
    referenceDate: '2026-11-30',
    timeZone: 'Europe/Madrid',
  });
  assert.equal(context.forgetBandarlog().group, null);
  assert.equal(properties.size, 0);
});

test('does not retain tokens without document analysis or surface upstream response bodies', () => {
  const { context, properties } = fixture({
    responses: [
      { body: { access_token: token, expires_in: 600, scope: 'connection:read' } },
      { status: 400, body: { error: 'sensitive response' } },
    ],
  });
  const groupUrl = origin + '/g/' + group;
  assert.throws(
    () => context.linkBandarlog(groupUrl, 'c'.repeat(64), 'A'.repeat(43)),
    /debe autorizar/,
  );
  assert.throws(
    () => context.linkBandarlog(groupUrl, 'c'.repeat(64), 'A'.repeat(43)),
    /ha caducado/,
  );
  assert.equal(properties.size, 0);
});
