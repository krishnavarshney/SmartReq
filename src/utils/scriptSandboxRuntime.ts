/**
 * Pure ES2020 guest-realm scripting runtime.
 *
 * This source string is evaluated INSIDE the isolated sandbox realm (Node.js
 * restricted subprocess `vm.Context`, or browser opaque-origin iframe / Web Worker).
 * Only a plain JSON string crosses into `__runSmartReqSandbox(payloadJson)` and
 * only a plain JSON string is returned, so no host object references or prototype
 * chains ever enter the guest realm.
 */

export const SHADOWED_GLOBALS = [
  'window',
  'document',
  'localStorage',
  'sessionStorage',
  'indexedDB',
  'caches',
  'fetch',
  'XMLHttpRequest',
  'WebSocket',
  'EventSource',
  'navigator',
  'location',
  'self',
  'top',
  'parent',
  'frames',
  'opener',
  'globalThis',
  'alert',
  'confirm',
  'prompt',
  'open',
  'close',
  'postMessage',
  'importScripts',
  'setTimeout',
  'setInterval',
  'clearTimeout',
  'clearInterval',
  'process',
  'require',
  'module',
  'exports',
  'global',
  'Buffer',
  'Deno',
  'Bun',
] as const;

export const GUEST_RUNTIME_SOURCE = `
function __runSmartReqSandbox(payloadJson) {
  var payload = JSON.parse(payloadJson);

  var typeOf = function(value) {
    if (value === null) return 'null';
    if (Array.isArray(value)) return 'array';
    return typeof value;
  };

  var deepEqual = function(a, b) {
    if (Object.is(a, b)) return true;
    if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    if (Array.isArray(a) && Array.isArray(b)) {
      return a.length === b.length && a.every(function(item, i) { return deepEqual(item, b[i]); });
    }
    var ka = Object.keys(a);
    var kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    return ka.every(function(k) { return Object.prototype.hasOwnProperty.call(b, k) && deepEqual(a[k], b[k]); });
  };

  var show = function(value) {
    if (typeof value === 'string') return JSON.stringify(value);
    if (value === undefined) return 'undefined';
    try {
      var text = JSON.stringify(value);
      return text.length > 120 ? text.slice(0, 117) + '...' : text;
    } catch (_e) {
      return String(value);
    }
  };

  class AssertionError extends Error {
    constructor(message) {
      super(message);
      this.name = 'AssertionError';
    }
  }

  class Assertion {
    constructor(actual) {
      this.actual = actual;
      this.negated = false;
      this.deepFlag = false;
    }
    get to() { return this; }
    get be() { return this; }
    get been() { return this; }
    get is() { return this; }
    get that() { return this; }
    get which() { return this; }
    get and() { return this; }
    get has() { return this; }
    get have() { return this; }
    get with() { return this; }
    get at() { return this; }
    get of() { return this; }
    get same() { return this; }
    get does() { return this; }
    get not() { this.negated = !this.negated; return this; }
    get deep() { this.deepFlag = true; return this; }

    check(pass, message, negatedMessage) {
      if (this.negated ? pass : !pass) throw new AssertionError(this.negated ? negatedMessage : message);
      return this;
    }

    equal(expected) {
      var pass = this.deepFlag ? deepEqual(this.actual, expected) : this.actual === expected;
      return this.check(pass, 'expected ' + show(this.actual) + ' to equal ' + show(expected), 'expected ' + show(this.actual) + ' to not equal ' + show(expected));
    }
    equals(expected) { return this.equal(expected); }
    eq(expected) { return this.equal(expected); }

    eql(expected) {
      return this.check(
        deepEqual(this.actual, expected),
        'expected ' + show(this.actual) + ' to deeply equal ' + show(expected),
        'expected ' + show(this.actual) + ' to not deeply equal ' + show(expected)
      );
    }

    a(type) {
      var actualType = typeOf(this.actual);
      var wanted = String(type).toLowerCase();
      return this.check(actualType === wanted, 'expected ' + show(this.actual) + ' to be a ' + wanted, 'expected ' + show(this.actual) + ' not to be a ' + wanted);
    }
    an(type) { return this.a(type); }

    include(subset) {
      var value = this.actual;
      var pass;
      if (Array.isArray(value)) pass = value.some(function(item) { return deepEqual(item, subset); });
      else if (typeof value === 'string') pass = value.includes(String(subset));
      else if (value && typeof value === 'object') {
        pass = typeof subset === 'object' && subset !== null
          ? Object.entries(subset).every(function(entry) { return deepEqual(value[entry[0]], entry[1]); })
          : Object.prototype.hasOwnProperty.call(value, String(subset));
      } else pass = false;
      return this.check(pass, 'expected ' + show(value) + ' to include ' + show(subset), 'expected ' + show(value) + ' to not include ' + show(subset));
    }
    includes(subset) { return this.include(subset); }
    contain(subset) { return this.include(subset); }
    contains(subset) { return this.include(subset); }

    property(name) {
      var value = this.actual;
      var has = value !== null && value !== undefined && typeof value === 'object' && name in value;
      if (arguments.length === 1) {
        this.check(has, 'expected ' + show(value) + " to have property '" + name + "'", 'expected ' + show(value) + " to not have property '" + name + "'");
      } else {
        var expected = arguments[1];
        var propValue = has ? value[name] : undefined;
        var pass = has && (this.deepFlag ? deepEqual(propValue, expected) : propValue === expected);
        this.check(
          pass,
          'expected ' + show(value) + " to have property '" + name + "' of " + show(expected) + (has ? ', but got ' + show(propValue) : ''),
          'expected ' + show(value) + " to not have property '" + name + "' of " + show(expected)
        );
      }
      return this.negated ? this : new Assertion(has ? value[name] : undefined);
    }

    lengthOf(n) {
      var len = this.actual != null && this.actual.length !== undefined
        ? this.actual.length
        : (this.actual instanceof Map || this.actual instanceof Set ? this.actual.size : undefined);
      return this.check(len === n, 'expected ' + show(this.actual) + ' to have a length of ' + n + ' but got ' + len, 'expected ' + show(this.actual) + ' to not have a length of ' + n);
    }

    above(n) { return this.check(this.actual > n, 'expected ' + show(this.actual) + ' to be above ' + n, 'expected ' + show(this.actual) + ' to be at most ' + n); }
    gt(n) { return this.above(n); }
    greaterThan(n) { return this.above(n); }

    below(n) { return this.check(this.actual < n, 'expected ' + show(this.actual) + ' to be below ' + n, 'expected ' + show(this.actual) + ' to be at least ' + n); }
    lt(n) { return this.below(n); }
    lessThan(n) { return this.below(n); }

    least(n) { return this.check(this.actual >= n, 'expected ' + show(this.actual) + ' to be at least ' + n, 'expected ' + show(this.actual) + ' to be below ' + n); }
    gte(n) { return this.least(n); }

    most(n) { return this.check(this.actual <= n, 'expected ' + show(this.actual) + ' to be at most ' + n, 'expected ' + show(this.actual) + ' to be above ' + n); }
    lte(n) { return this.most(n); }

    within(min, max) {
      var pass = this.actual >= min && this.actual <= max;
      return this.check(pass, 'expected ' + show(this.actual) + ' to be within ' + min + '..' + max, 'expected ' + show(this.actual) + ' to not be within ' + min + '..' + max);
    }

    oneOf(list) {
      var selfVal = this.actual;
      var pass = list.some(function(item) { return deepEqual(item, selfVal); });
      return this.check(pass, 'expected ' + show(this.actual) + ' to be one of ' + show(list), 'expected ' + show(this.actual) + ' to not be one of ' + show(list));
    }

    match(re) {
      return this.check(re.test(String(this.actual)), 'expected ' + show(this.actual) + ' to match ' + re, 'expected ' + show(this.actual) + ' not to match ' + re);
    }

    get ok() { return this.check(!!this.actual, 'expected ' + show(this.actual) + ' to be truthy', 'expected ' + show(this.actual) + ' to be falsy'); }
    get true() { return this.check(this.actual === true, 'expected ' + show(this.actual) + ' to be true', 'expected ' + show(this.actual) + ' to not be true'); }
    get false() { return this.check(this.actual === false, 'expected ' + show(this.actual) + ' to be false', 'expected ' + show(this.actual) + ' to not be false'); }
    get null() { return this.check(this.actual === null, 'expected ' + show(this.actual) + ' to be null', 'expected ' + show(this.actual) + ' to not be null'); }
    get undefined() { return this.check(this.actual === undefined, 'expected ' + show(this.actual) + ' to be undefined', 'expected value to not be undefined'); }
    get exist() { return this.check(this.actual !== null && this.actual !== undefined, 'expected ' + show(this.actual) + ' to exist', 'expected ' + show(this.actual) + ' to not exist'); }
    get empty() {
      var v = this.actual;
      var isEmpty = v == null ? true : typeof v === 'string' || Array.isArray(v) ? v.length === 0 : typeof v === 'object' ? Object.keys(v).length === 0 : false;
      return this.check(isEmpty, 'expected ' + show(v) + ' to be empty', 'expected ' + show(v) + ' to not be empty');
    }
  }

  var expect = function(value) { return new Assertion(value); };

  var randomUuid = function() {
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function(c) {
      var r = (Math.random() * 16) | 0;
      return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
    });
  };

  var DYNAMIC_VARIABLES = {
    $guid: randomUuid,
    $randomuuid: randomUuid,
    $timestamp: function() { return String(Math.floor(Date.now() / 1000)); },
    $isotimestamp: function() { return new Date().toISOString(); },
    $randomint: function() { return String(Math.floor(Math.random() * 1001)); },
  };

  var interpolateString = function(template, variables) {
    if (!template) return '';
    return String(template).replace(/\\{\\{(.+?)\\}\\}/g, function(match, key) {
      var trimmedKey = String(key).trim().toLowerCase();
      var value = variables[trimmedKey];
      if (value !== undefined) return value;
      var dynamic = DYNAMIC_VARIABLES[trimmedKey];
      return dynamic ? dynamic() : match;
    });
  };

  var createVariableScope = function(initial) {
    var store = Object.create(null);
    Object.entries(initial || {}).forEach(function(entry) {
      store[String(entry[0]).toLowerCase()] = typeof entry[1] === 'string' ? entry[1] : String(entry[1]);
    });
    var toPlain = function() {
      var out = {};
      Object.keys(store).forEach(function(k) { out[k] = store[k]; });
      return out;
    };
    var scope = {
      get: function(key) { return store[String(key).toLowerCase()]; },
      set: function(key, value) {
        store[String(key).toLowerCase()] = typeof value === 'string' ? value : JSON.stringify(value);
      },
      has: function(key) { return String(key).toLowerCase() in store; },
      unset: function(key) { delete store[String(key).toLowerCase()]; },
      toObject: toPlain,
      replaceIn: function(template) { return interpolateString(template, store); },
    };
    return { scope: scope, toPlain: toPlain };
  };

  var shadowed = ${JSON.stringify([...SHADOWED_GLOBALS])};
  var executeUserScript = function(script, pmObj) {
    var args = ['pm', 'expect'].concat(shadowed, ['"use strict";\\n' + String(script)]);
    var fn = Function.apply(null, args);
    fn.call(undefined, pmObj, expect);
  };

  if (payload.kind === 'test') {
    var response = payload.response;
    var results = [];
    var testDepth = 0;
    var varBag = createVariableScope(payload.env);

    var record = function(name, passed, error) {
      if (testDepth > 0) {
        if (!passed) throw new AssertionError(error);
        return;
      }
      results.push(passed ? { name: name, passed: true } : { name: name, passed: false, error: error });
    };

    var findHeader = function(key) {
      var hdrs = response.headers || {};
      var target = String(key).toLowerCase();
      var match = Object.keys(hdrs).find(function(h) { return h.toLowerCase() === target; });
      return match ? hdrs[match] : undefined;
    };

    var parseJson = function() {
      if (typeof response.body !== 'string') return response.body;
      try {
        return JSON.parse(response.body);
      } catch (_e) {
        throw new Error('Response body is not valid JSON');
      }
    };

    var responseAssertions = {
      status: function(code) {
        var passed = typeof code === 'number'
          ? response.status === code
          : String(response.statusText || '').toLowerCase() === String(code).toLowerCase();
        record('Status code is ' + code, passed, ('expected status ' + code + ' but got ' + response.status + ' ' + (response.statusText || '')).trim());
      },
      header: function(key, value) {
        var actual = findHeader(key);
        var passed = actual !== undefined && (value === undefined || actual === value);
        record(
          value === undefined ? "Header '" + key + "' is present" : "Header '" + key + "' is '" + value + "'",
          passed,
          actual === undefined ? "expected header '" + key + "' to be present" : "expected header '" + key + "' to be '" + value + "' but got '" + actual + "'"
        );
      },
      jsonBody: function(path) {
        var body;
        try {
          body = parseJson();
        } catch (_e) {
          record('Body is JSON', false, 'expected the response body to be valid JSON');
          return;
        }
        if (!path) {
          record('Body is JSON', true, '');
          return;
        }
        var value = String(path).split('.').reduce(function(acc, part) { return acc == null ? undefined : acc[part]; }, body);
        record("Body has '" + path + "'", value !== undefined, "expected the JSON body to have '" + path + "'");
      },
    };

    var pmResponse = Object.assign({}, response, {
      code: response.status,
      responseTime: response.duration,
      json: parseJson,
      text: function() { return typeof response.body === 'string' ? response.body : JSON.stringify(response.body); },
      headers: {
        get: findHeader,
        has: function(key) { return findHeader(key) !== undefined; },
        toObject: function() { return Object.assign({}, response.headers || {}); },
      },
      to: {
        have: responseAssertions,
        be: {
          get ok() {
            record('Status is 2xx', response.status >= 200 && response.status < 300, 'expected a 2xx status but got ' + response.status);
            return true;
          },
          get success() {
            record('Status is 2xx', response.status >= 200 && response.status < 300, 'expected a 2xx status but got ' + response.status);
            return true;
          },
        },
      },
    });

    var pmTest = {
      response: pmResponse,
      test: function(name, callback) {
        testDepth++;
        try {
          callback();
          results.push({ name: String(name), passed: true });
        } catch (e) {
          results.push({ name: String(name), passed: false, error: e instanceof Error ? e.message : String(e) });
        } finally {
          testDepth--;
        }
      },
      expect: expect,
      variables: varBag.scope,
      environment: varBag.scope,
      globals: varBag.scope,
    };

    try {
      executeUserScript(payload.script, pmTest);
    } catch (e) {
      results.push({ name: 'Script error', passed: false, error: e instanceof Error ? e.message : String(e) });
    }

    return JSON.stringify({ ok: true, results: results, variables: varBag.toPlain() });
  }

  if (payload.kind === 'preRequest') {
    var input = payload.input;
    var preVarBag = createVariableScope(input.variables);
    var headers = (input.headers || []).map(function(h) { return Object.assign({}, h); });
    var nextId = Date.now();
    var state = { url: String(input.url || ''), method: String(input.method || 'GET') };

    var findIndex = function(key) {
      var target = String(key).toLowerCase();
      return headers.findIndex(function(h) { return h.enabled && String(h.key || '').toLowerCase() === target; });
    };

    var headerApi = {
      add: function(header, value) {
        var h = typeof header === 'string' ? { key: header, value: value } : header;
        headers.push({ id: nextId++, key: String(h.key), value: String(h.value != null ? h.value : ''), enabled: true });
      },
      upsert: function(header) {
        var idx = findIndex(header.key);
        var item = { id: nextId++, key: String(header.key), value: String(header.value != null ? header.value : ''), enabled: true };
        if (idx >= 0) headers[idx] = Object.assign({}, headers[idx], { value: item.value });
        else headers.push(item);
      },
      remove: function(key) {
        var target = String(key).toLowerCase();
        headers = headers.filter(function(h) { return String(h.key || '').toLowerCase() !== target; });
      },
      get: function(key) {
        var idx = findIndex(key);
        return idx >= 0 ? headers[idx].value : undefined;
      },
      has: function(key) { return findIndex(key) >= 0; },
      toObject: function() {
        var obj = {};
        headers.forEach(function(h) { if (h.enabled && h.key) obj[h.key] = h.value; });
        return obj;
      },
    };

    var pmPre = {
      variables: preVarBag.scope,
      environment: preVarBag.scope,
      globals: preVarBag.scope,
      request: {
        get url() { return state.url; },
        set url(value) { state.url = String(value); },
        get method() { return state.method; },
        set method(value) { state.method = String(value).toUpperCase(); },
        headers: headerApi,
        body: { raw: input.body != null ? String(input.body) : '' },
      },
      expect: expect,
    };

    var preError;
    try {
      executeUserScript(payload.script, pmPre);
    } catch (e) {
      preError = e instanceof Error ? e.message : String(e);
    }

    return JSON.stringify({
      ok: true,
      method: state.method,
      url: state.url,
      headers: headers,
      variables: preVarBag.toPlain(),
      error: preError,
    });
  }

  return JSON.stringify({ ok: false, error: 'Unknown sandbox payload kind' });
}
`;
