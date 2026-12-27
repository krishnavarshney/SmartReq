/* Search, copy, themes and Try it. Every page reads fine without this file. */
(function () {
  'use strict';
  var doc = document;
  var root = doc.documentElement;
  var base = root.getAttribute('data-root') || '';

  /** Builds an element. Text always goes in as text, never as markup. */
  function el(tag, props, children) {
    var node = doc.createElement(tag);
    Object.keys(props || {}).forEach(function (k) {
      if (props[k] === undefined || props[k] === false) return;
      if (k === 'text') node.textContent = props[k];
      else if (k.slice(0, 2) === 'on') node.addEventListener(k.slice(2), props[k]);
      else node.setAttribute(k, props[k] === true ? '' : props[k]);
    });
    (children || []).forEach(function (c) {
      if (c) node.append(c);
    });
    return node;
  }
  function store(key, value) {
    try {
      if (value === undefined) return localStorage.getItem(key);
      localStorage.setItem(key, value);
    } catch (e) {
      /* storage is blocked */
    }
    return null;
  }
  function each(selector, fn, from) {
    Array.prototype.forEach.call((from || doc).querySelectorAll(selector), fn);
  }

  /* Theme ------------------------------------------------------------ */
  each('.theme-button', function (button) {
    button.addEventListener('click', function () {
      var now = root.getAttribute('data-theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
      var next = now === 'dark' ? 'light' : 'dark';
      root.setAttribute('data-theme', next);
      store('docs-theme', next);
    });
  });

  /* Copy ------------------------------------------------------------- */
  var live = el('p', { class: 'sr', role: 'status' });
  doc.body.append(live);
  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
    // Pages opened over plain http have no clipboard API.
    var area = el('textarea', { class: 'sr', 'aria-hidden': 'true' });
    area.value = text;
    doc.body.append(area);
    area.select();
    var ok = doc.execCommand('copy');
    area.remove();
    return ok ? Promise.resolve() : Promise.reject(new Error('copy'));
  }
  doc.addEventListener('click', function (e) {
    var button = e.target.closest && e.target.closest('.copy');
    if (!button) return;
    var text = button.getAttribute('data-copy');
    if (text === null) text = button.parentElement.querySelector('pre').textContent;
    copyText(text).then(
      function () {
        button.classList.add('done');
        live.textContent = 'Copied';
        setTimeout(function () {
          button.classList.remove('done');
          live.textContent = '';
        }, 1500);
      },
      function () {
        live.textContent = "Couldn't copy. Select the text instead.";
      }
    );
  });

  /* Remember the language ------------------------------------------- */
  var language = store('docs-language');
  each('input[name="sample"]', function (input) {
    if (input.value === language) input.checked = true;
    input.addEventListener('change', function () {
      store('docs-language', input.value);
    });
  });

  /* Point at the matching line of the example ------------------------- */
  function light(row, on) {
    each('.lit', function (n) {
      n.classList.remove('lit');
    });
    if (!on) return;
    var pre = doc.querySelector('pre[data-example="' + CSS.escape(row.getAttribute('data-for')) + '"]');
    if (!pre || !pre.offsetParent) return;
    var first;
    each('[data-p]', function (n) {
      if (n.getAttribute('data-p') !== row.getAttribute('data-path')) return;
      n.classList.add('lit');
      first = first || n;
    }, pre);
    // Only the example scrolls, never the page under the pointer.
    if (first && matchMedia('(min-width: 1181px)').matches) {
      var at = first.getBoundingClientRect();
      var box = pre.getBoundingClientRect();
      if (at.top < box.top || at.bottom > box.bottom) pre.scrollTop += at.top - box.top - box.height / 3;
    }
  }
  doc.addEventListener('mouseover', function (e) {
    var row = e.target.closest && e.target.closest('li[data-for]');
    light(row, !!row);
  });

  /* Opening a response shows its example ------------------------------ */
  each('details.response', function (d) {
    d.addEventListener('toggle', function () {
      if (!d.open) return;
      each('input[name="example"]', function (input) {
        if (input.value === d.getAttribute('data-status')) input.checked = true;
      });
    });
  });

  var here = doc.querySelector('.menu [aria-current]');
  if (here && here.offsetParent) here.scrollIntoView({ block: 'nearest' });

  /* Search ----------------------------------------------------------- */
  var dialog, field, results, shown = [], selected = 0, loading;
  function loadIndex() {
    loading =
      loading ||
      new Promise(function (done, fail) {
        doc.head.append(el('script', { src: base + 'assets/search.js', onload: done, onerror: fail }));
      });
    return loading;
  }
  function score(row, words) {
    var total = 0;
    for (var i = 0; i < words.length; i++) {
      var w = words[i];
      var name = row[1].toLowerCase();
      var s = 0;
      if (name.indexOf(w) === 0) s = 60;
      else if ((' ' + name).indexOf(' ' + w) >= 0) s = 45;
      else if (name.indexOf(w) >= 0) s = 25;
      if (row[2].toLowerCase() === w) s = Math.max(s, 30);
      if (row[3].toLowerCase().indexOf(w) >= 0) s = Math.max(s, 22);
      if (row[4].toLowerCase().indexOf(w) >= 0) s = Math.max(s, 15);
      if (row[5].toLowerCase().indexOf(w) >= 0) s = Math.max(s, (' ' + row[5].toLowerCase() + ' ').indexOf(' ' + w + ' ') >= 0 ? 20 : 10);
      if (row[6].toLowerCase().indexOf(w) >= 0) s = Math.max(s, 6);
      if (!s) return 0;
      total += s;
    }
    return total;
  }
  function marked(cls, text, words) {
    var node = el('span', { class: cls });
    var lower = text.toLowerCase();
    var at = 0;
    while (at < text.length) {
      var next = -1, length = 0;
      words.forEach(function (w) {
        var i = lower.indexOf(w, at);
        if (i >= 0 && (next < 0 || i < next)) {
          next = i;
          length = w.length;
        }
      });
      if (next < 0) break;
      node.append(text.slice(at, next), el('mark', { text: text.slice(next, next + length) }));
      at = next + length;
    }
    node.append(text.slice(at));
    return node;
  }
  function select(i) {
    selected = i;
    each('li', function (li, n) {
      li.setAttribute('aria-selected', String(n === i));
      if (n === i) li.scrollIntoView({ block: 'nearest' });
    }, results);
    if (shown.length) field.setAttribute('aria-activedescendant', 'hit-' + i);
    else field.removeAttribute('aria-activedescendant');
  }
  function go(row) {
    location.href = base + row[0] + '/index.html';
  }
  function update() {
    var words = field.value.toLowerCase().split(/\s+/).filter(Boolean);
    var rows = window.docsSearch || [];
    shown = words.length
      ? rows
          .map(function (row, i) {
            return { row: row, score: score(row, words), i: i };
          })
          .filter(function (x) {
            return x.score;
          })
          .sort(function (a, b) {
            return b.score - a.score || a.i - b.i;
          })
          .slice(0, 30)
          .map(function (x) {
            return x.row;
          })
      : rows.slice(0, 30);
    results.replaceChildren.apply(
      results,
      shown.map(function (row, i) {
        var m = row[2].toLowerCase();
        // Say which field matched when nothing else on the line shows why this is here.
        var visible = (row[1] + ' ' + row[3]).toLowerCase();
        var hit = words
          .filter(function (w) {
            return visible.indexOf(w) < 0;
          })
          .map(function (w) {
            return row[5].split(' ').filter(function (f) {
              return f.toLowerCase().indexOf(w) >= 0;
            })[0];
          })
          .filter(Boolean)[0];
        return el('li', { id: 'hit-' + i, role: 'option', onclick: function () { go(row); }, onmousemove: function () { if (selected !== i) select(i); } }, [
          el('span', { class: 'method m-' + (/^(get|post|put|patch|delete)$/.test(m) ? m : 'other'), text: row[2] }),
          marked('label', row[1], words),
          el('span', { class: 'where' }, [marked('', row[3], words), hit && doc.createTextNode(' · field '), hit && marked('', hit, words)]),
        ]);
      })
    );
    dialog.querySelector('.empty').hidden = !!shown.length;
    dialog.querySelector('.empty').textContent = shown.length ? '' : 'No request matches “' + field.value.trim() + '”.';
    select(0);
  }
  function openSearch() {
    if (!dialog) {
      field = el('input', { type: 'text', role: 'combobox', 'aria-expanded': 'true', 'aria-controls': 'results', 'aria-autocomplete': 'list', 'aria-label': 'Search requests and fields', placeholder: 'Search requests, paths and fields', autocomplete: 'off', spellcheck: 'false', oninput: update });
      results = el('ul', { class: 'results', id: 'results', role: 'listbox', 'aria-label': 'Results' });
      dialog = el('dialog', { class: 'search', 'aria-label': 'Search' }, [
        el('div', { class: 'search-field' }, [field, el('button', { type: 'button', class: 'icon', 'aria-label': 'Close search', onclick: function () { dialog.close(); } }, [el('kbd', { text: 'Esc' })])]),
        results,
        el('p', { class: 'empty', role: 'status', hidden: true }),
      ]);
      field.addEventListener('keydown', function (e) {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          if (shown.length) select((selected + (e.key === 'ArrowDown' ? 1 : shown.length - 1)) % shown.length);
        } else if (e.key === 'Enter' && shown[selected]) {
          e.preventDefault();
          go(shown[selected]);
        }
      });
      dialog.addEventListener('click', function (e) {
        if (e.target === dialog) dialog.close();
      });
      doc.body.append(dialog);
    }
    if (!dialog.open) dialog.showModal();
    field.select();
    loadIndex().then(update, function () {
      dialog.querySelector('.empty').hidden = false;
      dialog.querySelector('.empty').textContent = "The search index didn't load. Reload the page to try again.";
    });
  }
  each('.search-button', function (b) {
    b.addEventListener('click', openSearch);
    b.addEventListener('pointerenter', function () { loadIndex().catch(function () {}); }, { once: true });
  });
  doc.addEventListener('keydown', function (e) {
    var typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) && e.target.type !== 'radio';
    if ((e.key === '/' && !typing && !e.ctrlKey && !e.metaKey && !e.altKey) || (e.key.toLowerCase() === 'k' && (e.metaKey || e.ctrlKey))) {
      e.preventDefault();
      openSearch();
    }
  });

  /* Try it ------------------------------------------------------------ */
  var side = doc.querySelector('[data-try]');
  if (side) setUpTry(side, JSON.parse(side.getAttribute('data-try')));

  function setUpTry(aside, spec) {
    var opener = el('button', { type: 'button', class: 'button try-open', text: 'Try it' });
    var panel;
    opener.addEventListener('click', function () {
      panel = panel || build();
      opener.replaceWith(panel);
      var first = panel.querySelector('input, select, textarea, button[type="submit"]');
      if (first) first.focus();
    });
    aside.prepend(opener);

    function build() {
      var inputs = [];
      function input(label, meta, props, options) {
        var control = options
          ? el('select', props, [el('option', { value: '', text: 'Not set' })].concat(options.map(function (o) { return el('option', { value: o, text: o }); })))
          : el('input', Object.assign({ type: 'text', autocomplete: 'off', spellcheck: 'false' }, props));
        return { control: control, row: el('label', {}, [el('span', {}, [el('code', { text: label }), meta && el('span', { class: meta === 'required' ? 'must' : 'type', text: meta })]), control]) };
      }
      var rows = [];
      // Kept in these inputs only. Nothing is stored, and leaving the page forgets it.
      var secret, user;
      if (spec.auth) {
        if (spec.auth.type === 'basic') {
          user = input('Username', '', {});
          rows.push(user.row);
        }
        secret = input(spec.auth.type === 'basic' ? 'Password' : spec.auth.label, '', { type: 'password', autocomplete: 'off' });
        rows.push(secret.row);
        rows.push(el('p', { class: 'hint', text: 'Kept in this tab until you leave the page, and sent only to ' + spec.base + '.' }));
      }
      spec.params.forEach(function (p) {
        var made = input(p.name, p.required ? 'required' : p.in, { placeholder: p.hint, required: p.required }, p.enum);
        if (p.value !== undefined) made.control.value = p.value;
        inputs.push({ param: p, control: made.control });
        rows.push(made.row);
      });
      var body;
      var form = [];
      if (spec.body && spec.body.form) {
        spec.body.form.forEach(function (name) {
          var made = input(name, 'form field', {});
          form.push({ name: name, control: made.control });
          rows.push(made.row);
        });
      } else if (spec.body) {
        body = el('textarea', { rows: 8, spellcheck: 'false' });
        body.value = spec.body.example || '';
        rows.push(el('label', {}, [el('span', {}, [el('code', { text: 'Body' }), el('span', { class: 'type', text: spec.body.type })]), body]));
      }
      var changes = ['GET', 'HEAD', 'OPTIONS'].indexOf(spec.method) < 0;
      var send = el('button', { type: 'submit', class: 'button', text: 'Send' });
      rows.push(el('div', { class: 'row' }, [send, changes && el('p', { class: 'hint', text: 'This sends a real ' + spec.method + ' request and can change data.' })]));
      var result = el('div', { class: 'result', 'aria-live': 'polite', hidden: true });
      var formNode = el('form', { onsubmit: submit }, rows);
      var box = el('section', { class: 'panel try', 'aria-label': 'Try it' }, [
        el('div', { class: 'try-head' }, [el('h2', { text: 'Try it' }), el('button', { type: 'button', class: 'button quiet', text: 'Close', onclick: function () { box.replaceWith(opener); opener.focus(); } })]),
        formNode,
        result,
      ]);
      return box;

      function problem(title, text) {
        result.replaceChildren(el('div', { class: 'problem' }, [el('strong', { text: title }), el('span', { text: text })]));
        show();
      }

      function show() {
        result.hidden = false;
        result.scrollIntoView({ block: 'nearest' });
      }

      function submit(e) {
        e.preventDefault();
        var path = spec.path;
        var query = new URLSearchParams();
        var headers = new Headers();
        var bad;
        inputs.forEach(function (i) {
          var v = i.control.value;
          if (i.param.in === 'path') {
            // "." and ".." would climb out of the published path even when encoded.
            if (!v || /^\.{1,2}$/.test(v)) bad = i.param.name;
            path = path.split('{' + i.param.name + '}').join(encodeURIComponent(v));
          } else if (v !== '') {
            try {
              if (i.param.in === 'query') query.append(i.param.name, v);
              else headers.set(i.param.name, v);
            } catch (err) {
              bad = i.param.name;
            }
          }
        });
        if (bad) return problem('Check ' + bad, "That value can't be sent. Change it and try again.");
        try {
          if (secret && secret.control.value) {
            var key = secret.control.value;
            if (spec.auth.type === 'apiKey' && spec.auth.in === 'query') query.append(spec.auth.name, key);
            else if (spec.auth.type === 'apiKey') headers.set(spec.auth.name || 'X-Api-Key', key);
            else if (spec.auth.type === 'basic') headers.set('Authorization', 'Basic ' + btoa(String.fromCharCode.apply(null, new TextEncoder().encode(user.control.value + ':' + key))));
            else headers.set('Authorization', 'Bearer ' + key);
          }
        } catch (err) {
          return problem('Check the ' + spec.auth.label, 'It has a character that a header can\'t hold, such as a line break.');
        }
        var url = new URL(spec.base + path + (query.toString() ? '?' + query : ''));
        // The page's content policy enforces this too.
        if ((url.origin + url.pathname).indexOf(new URL(spec.base + '/').href) !== 0) return problem('Not sent', 'The address would leave ' + spec.base + '.');
        var options = { method: spec.method, headers: headers, credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', redirect: 'error' };
        if (form.length) {
          options.body = /multipart/i.test(spec.body.type) ? new FormData() : new URLSearchParams();
          form.forEach(function (f) { if (f.control.value !== '') options.body.append(f.name, f.control.value); });
        } else if (body && body.value) {
          options.body = body.value;
          headers.set('Content-Type', spec.body.type);
        }
        send.disabled = true;
        send.textContent = 'Sending…';
        var started = performance.now();
        fetch(url, options)
          .then(function (res) {
            return res.text().then(function (text) {
              var ms = Math.round(performance.now() - started);
              var pretty = text;
              try {
                pretty = JSON.stringify(JSON.parse(text), null, 2);
              } catch (err) {
                /* not JSON */
              }
              if (pretty.length > 200000) pretty = pretty.slice(0, 200000) + '\n… the rest is not shown';
              result.replaceChildren(
                el('p', { class: 'top' }, [el('span', { class: 'status ' + (res.ok ? 'ok' : 'bad'), text: String(res.status) }), el('span', { text: res.statusText }), el('span', { class: 'type', text: ms + ' ms' })]),
                el('pre', { tabindex: '0', 'aria-label': 'Response body', text: pretty || '(empty)' })
              );
              show();
            });
          })
          .catch(function () {
            if (navigator.onLine === false) return problem('You are offline', 'Connect to the internet and send it again.');
            if (location.protocol === 'https:' && url.protocol === 'http:') return problem('The browser blocked this call', 'This page uses https and the API uses http. Use the curl sample instead.');
            problem(
              'The browser blocked this call, or the API is not reachable',
              'Most often the API does not allow calls from ' + (location.origin === 'null' || location.protocol === 'file:' ? 'pages opened from a disk' : location.origin) + ' (CORS), or it answered with a redirect. The API may still have received it. The curl sample works either way.'
            );
          })
          .then(function () {
            send.disabled = false;
            send.textContent = 'Send';
          });
      }
    }
  }
})();
