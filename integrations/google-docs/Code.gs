/** @OnlyCurrentDoc */
const BANDARLOG_ORIGIN = 'https://bandarlog.app';
const CONNECTION_PROPERTY = 'bandarlogConnection';
const DOCUMENT_LIMIT = 24000;
const OPAQUE_SECRET = /^[a-f0-9]{64}$/;

function onOpen() {
  DocumentApp.getUi().createAddonMenu().addItem('Abrir Bandarlog', 'showBandarlog').addToUi();
}

function onInstall(e) {
  onOpen(e);
}

function showBandarlog() {
  DocumentApp.getUi().showSidebar(
    HtmlService.createHtmlOutputFromFile('Sidebar').setTitle('Bandarlog'),
  );
}

function getBandarlogState() {
  const connection = readConnection_();
  return {
    group: connection ? BANDARLOG_ORIGIN + '/g/' + connection.groupId + '/' : null,
    timeZone: Session.getScriptTimeZone(),
  };
}

function linkBandarlog(groupUrl, code, verifier) {
  const groupId = groupIdFromUrl_(groupUrl);
  if (!OPAQUE_SECRET.test(code) || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) {
    throw new Error('Revisa el código y vuelve a intentar la vinculación.');
  }
  const lock = LockService.getUserLock();
  if (!lock.tryLock(5000)) throw new Error('Hay otra vinculación en curso.');
  try {
    const result = callBandarlog_(groupId, 'token', {
      grant_type: 'authorization_code',
      code,
      code_verifier: verifier,
    });
    if (
      typeof result.access_token !== 'string' ||
      !OPAQUE_SECRET.test(result.access_token) ||
      !Number.isInteger(result.expires_in) ||
      result.expires_in <= 0 ||
      result.expires_in > 28800 ||
      typeof result.scope !== 'string' ||
      !result.scope.split(' ').includes('document:analyze')
    ) {
      throw new Error('El código debe autorizar el análisis de documentos.');
    }
    PropertiesService.getUserProperties().setProperty(
      CONNECTION_PROPERTY,
      JSON.stringify({
        groupId,
        token: result.access_token,
        expiresAt: Date.now() + result.expires_in * 1000,
      }),
    );
  } finally {
    lock.releaseLock();
  }
  return getBandarlogState();
}

function forgetBandarlog() {
  const lock = LockService.getUserLock();
  if (!lock.tryLock(5000)) throw new Error('Espera a que termine la vinculación.');
  try {
    PropertiesService.getUserProperties().deleteProperty(CONNECTION_PROPERTY);
  } finally {
    lock.releaseLock();
  }
  return getBandarlogState();
}

function analyzeBandarlog(scope, referenceDate, timeZone) {
  const connection = readConnection_();
  if (!connection) throw new Error('Vincula Bandarlog para analizar el acta.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(referenceDate) || !/^[A-Za-z0-9_+/-]{1,100}$/.test(timeZone)) {
    throw new Error('Indica la fecha del acta y su zona horaria.');
  }
  const content = readDocument_(DocumentApp.getActiveDocument(), scope);
  const result = callBandarlog_(
    connection.groupId,
    'analysis',
    { content, referenceDate, timeZone },
    connection.token,
  );
  if (!Array.isArray(result.suggestions))
    throw new Error('Bandarlog devolvió una respuesta inesperada.');
  return { analysisId: result.analysisId || null, suggestions: result.suggestions };
}

function readConnection_() {
  const raw = PropertiesService.getUserProperties().getProperty(CONNECTION_PROPERTY);
  if (!raw) return null;
  const connection = JSON.parse(raw);
  return connection.expiresAt > Date.now() ? connection : null;
}

function groupIdFromUrl_(url) {
  const prefix = BANDARLOG_ORIGIN + '/g/';
  const value = String(url).trim();
  const group = value.startsWith(prefix) && /^([a-f0-9]{32})\/?$/.exec(value.slice(prefix.length));
  if (!group) throw new Error('Pega el enlace privado de tu grupo en Bandarlog.');
  return group[1];
}

function readDocument_(document, scope) {
  if (!document) throw new Error('Abre un documento de Google Docs.');
  const fragments = [];
  let length = 0;
  const append = (text) => {
    if (!text) return;
    length += text.length + (fragments.length ? 1 : 0);
    if (length > DOCUMENT_LIMIT) {
      throw new Error('El texto supera el límite. Selecciona un fragmento más breve.');
    }
    fragments.push(text);
  };
  if (scope === 'selection') {
    const range = document.getSelection();
    for (const entry of range ? range.getRangeElements() : []) {
      const element = entry.getElement();
      if (typeof element.getText !== 'function') continue;
      const text = element.getText();
      append(
        entry.isPartial()
          ? text.slice(entry.getStartOffset(), entry.getEndOffsetInclusive() + 1)
          : text,
      );
    }
  } else if (scope === 'document') {
    const visit = (tab) => {
      if (tab.getType() === DocumentApp.TabType.DOCUMENT_TAB) {
        append(tab.asDocumentTab().getBody().getText());
      }
      for (const child of tab.getChildTabs()) visit(child);
    };
    for (const tab of document.getTabs()) visit(tab);
  } else {
    throw new Error('Elige qué texto quieres analizar.');
  }
  const content = fragments.join('\n');
  if (!content.trim()) {
    throw new Error(
      scope === 'selection'
        ? 'Selecciona texto en el acta y vuelve a intentarlo.'
        : 'El documento no contiene texto.',
    );
  }
  return content;
}

function callBandarlog_(groupId, endpoint, payload, token) {
  const url = BANDARLOG_ORIGIN + '/g/' + groupId + '/api/integrations/google-docs/' + endpoint;
  let response;
  try {
    response = UrlFetchApp.fetch(url, {
      method: 'post',
      contentType: 'application/json',
      headers: token ? { Authorization: 'Bearer ' + token } : {},
      payload: JSON.stringify(payload),
      followRedirects: false,
      muteHttpExceptions: true,
    });
  } catch {
    throw new Error('No se pudo contactar con Bandarlog. Vuelve a intentarlo.');
  }
  const status = response.getResponseCode();
  if (status === 200) {
    try {
      return JSON.parse(response.getContentText());
    } catch {
      throw new Error('Bandarlog devolvió una respuesta inesperada.');
    }
  }
  if (status === 401)
    throw new Error('La conexión ha caducado o se ha revocado. Vincula el grupo de nuevo.');
  if (status === 413)
    throw new Error('El texto supera el límite. Selecciona un fragmento más breve.');
  if (status === 429)
    throw new Error('Se ha alcanzado el límite de análisis. Vuelve a intentarlo más tarde.');
  if (status === 400 && endpoint === 'token') {
    throw new Error(
      'El código ha caducado o no corresponde a este desafío. Solicita otro en Bandarlog.',
    );
  }
  if (status === 400) throw new Error('Revisa la fecha, la zona horaria y el texto del acta.');
  throw new Error('El servicio de Bandarlog no está disponible para este grupo.');
}
