/* global module, URL */
const installed = new WeakMap();
const networkProtocols = new Set(['http:', 'https:', 'ws:', 'wss:']);
const controlledError = () => Error('网络采集器只支持已资格的生产监听形状');

function ownData(value, key) {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor && Object.hasOwn(descriptor, 'value') ? descriptor.value : undefined;
}
function fileFilter(value) {
  if (!value || typeof value !== 'object' || Reflect.ownKeys(value).length !== 1) return false;
  const urls = ownData(value, 'urls');
  return (
    Array.isArray(urls) &&
    Reflect.ownKeys(urls).length === 2 &&
    ownData(urls, 'length') === 1 &&
    ownData(urls, '0') === 'file://*/*'
  );
}
function registration(args) {
  if (args.length === 1 && (typeof args[0] === 'function' || args[0] === null))
    return args[0] === null ? null : { scope: 'all', listener: args[0] };
  if (
    args.length === 2 &&
    fileFilter(args[0]) &&
    (typeof args[1] === 'function' || args[1] === null)
  )
    return args[1] === null ? null : { scope: 'file', listener: args[1] };
  throw controlledError();
}

/**
 * Install during session-created, before any product listener. Electron has one native
 * slot; production registrations update only the inner last-listener state. No teardown
 * is exposed: null removes the production handler, never the qualification boundary.
 * Qualified production responses are exactly { cancel: boolean }; redirects and unknown
 * filters/responses fail closed. This is a bounded probe helper, not a general matcher.
 */
function installProbeNetworkAdmission(session, report, { local }) {
  const webRequest = session?.webRequest;
  if (
    !webRequest ||
    typeof webRequest.onBeforeRequest !== 'function' ||
    typeof local !== 'function' ||
    !report?.network ||
    !['local', 'denied'].every(
      (key) => Number.isSafeInteger(report.network[key]) && report.network[key] >= 0,
    )
  )
    throw controlledError();
  const previous = installed.get(session);
  if (previous) {
    if (
      previous.report !== report ||
      previous.local !== local ||
      webRequest.onBeforeRequest !== previous.register
    )
      throw controlledError();
    return;
  }
  report.networkAdmission ??= {
    version: 1,
    sessions: 0,
    productionRegistrations: 0,
    unsupportedRegistrations: 0,
    productionDenials: 0,
    callbackFailures: 0,
  };
  const audit = report.networkAdmission;
  if (
    audit.version !== 1 ||
    ![
      'sessions',
      'productionRegistrations',
      'unsupportedRegistrations',
      'productionDenials',
      'callbackFailures',
    ].every((key) => Number.isSafeInteger(audit[key]) && audit[key] >= 0)
  )
    throw controlledError();
  const nativeRegister = webRequest.onBeforeRequest;
  let production = null;
  let invalidRegistration = false;
  const register = function (...args) {
    try {
      const next = registration(args);
      production = next;
      invalidRegistration = false;
      audit.productionRegistrations++;
    } catch {
      invalidRegistration = true;
      audit.unsupportedRegistrations++;
      throw controlledError();
    }
  };
  const combined = (details, callback) => {
    let replied = false;
    const finish = (cancel) => {
      if (replied) return;
      replied = true;
      callback({ cancel });
    };
    let protocol;
    try {
      protocol = new URL(details.url).protocol;
    } catch {
      report.network.denied++;
      finish(true);
      return;
    }
    if (networkProtocols.has(protocol)) {
      let allowed = false;
      try {
        allowed = local(details.url, details) === true;
      } catch {
        // Neither URL nor error text belongs in the evidence counters.
      }
      report.network[allowed ? 'local' : 'denied']++;
      if (!allowed) {
        finish(true);
        return;
      }
    }
    if (invalidRegistration) {
      finish(true);
      return;
    }
    const selected = production;
    if (!selected || (selected.scope === 'file' && protocol !== 'file:')) {
      finish(false);
      return;
    }
    const failed = () => {
      audit.callbackFailures++;
      finish(true);
    };
    const productionCallback = (response) => {
      if (replied) return;
      try {
        if (
          !response ||
          typeof response !== 'object' ||
          Reflect.ownKeys(response).length !== 1 ||
          typeof ownData(response, 'cancel') !== 'boolean'
        ) {
          failed();
          return;
        }
        const cancel = ownData(response, 'cancel');
        if (cancel) audit.productionDenials++;
        finish(cancel);
      } catch {
        failed();
      }
    };
    try {
      const result = selected.listener(details, productionCallback);
      // Deferred callbacks retain the handler selected when this request arrived.
      if (result !== undefined) Promise.resolve(result).catch(failed);
    } catch {
      failed();
    }
  };
  webRequest.onBeforeRequest = register;
  try {
    nativeRegister.call(webRequest, combined);
  } catch {
    webRequest.onBeforeRequest = nativeRegister;
    throw controlledError();
  }
  audit.sessions++;
  installed.set(session, { report, local, register });
}
module.exports = { installProbeNetworkAdmission };
