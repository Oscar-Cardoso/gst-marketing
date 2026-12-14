// Modo "borrar dados" para gravar conteúdo: embaça números, nomes de clientes, telefones e e-mails.
// Liga/desliga pelo botão (ou Alt+B). Fica lembrado no navegador, valendo para todas as páginas do site.
// Páginas podem informar nomes a esconder com window.GST_NOMES (lista ou função) e seletores extras com window.GST_BORRAR_SEL.
(function () {
  var CHAVE = 'gst_borrar', html = document.documentElement;
  var ligado = false;
  try { ligado = localStorage.getItem(CHAVE) === '1'; } catch (_) {}
  var soEquipe = document.currentScript && document.currentScript.hasAttribute('data-so-equipe');
  try { if (document.currentScript && document.currentScript.hasAttribute('data-equipe')) localStorage.setItem('gst_equipe', '1'); } catch (_) {}
  var equipe = false;
  try { equipe = localStorage.getItem('gst_equipe') === '1'; } catch (_) {}

  var css = document.createElement('style');
  css.textContent =
    'html.gst-borrar .gst-bx,html.gst-borrar .gst-bn,html.gst-borrar [data-borrar]{filter:blur(6px);user-select:none}' +
    'html.gst-borrar svg text.gst-bn{filter:blur(4px)}' +
    'html.gst-borrar input.gst-bi{filter:blur(5px)}' +
    '.gst-borrar-bt{all:unset;box-sizing:border-box;display:inline-flex;align-items:center;gap:6px;font:600 13px/1 Inter,system-ui,sans-serif;padding:8px 12px;border-radius:99px;border:1px solid rgba(0,0,0,.15);background:#fff;color:#1a1430;cursor:pointer;white-space:nowrap}' +
    '.gst-borrar-bt:hover{border-color:#6447b1}' +
    'html.gst-borrar .gst-borrar-bt{background:#6447b1;border-color:#6447b1;color:#fff}' +
    '.gst-borrar-bt.fixo{position:fixed;top:10px;right:10px;z-index:9999;box-shadow:0 4px 14px rgba(0,0,0,.18)}' +
    '@media(max-width:600px){.gst-borrar-bt .gst-bt-t{display:none}.gst-borrar-bt{padding:8px 10px}}';
  document.head.appendChild(css);

  var DIG = /\d[\d.,:/%\-–]*\d|\d/g;
  var TEL = /\(?\d{2}\)?\s?9?\d{4}[-\s]?\d{4}/g;
  var MAIL = /[\w.+-]+@[\w-]+\.[\w.]+/g;
  var PREF = /^(supermercados?|sup\.?|super|mercado|minimercado|mini|rede|atacarejo|hipermercado)\s+/i;

  function nomes() {
    var l = [];
    try { var n = window.GST_NOMES; l = typeof n === 'function' ? n() : (n || []); } catch (_) {}
    var out = [];
    (l || []).forEach(function (x) {
      x = String(x || '').trim(); if (x.length < 3) return;
      out.push(x);
      var curto = x.replace(PREF, '').trim();
      if (curto !== x && curto.length >= 4) out.push(curto);
    });
    out = out.filter(function (v, i, a) { return a.indexOf(v) === i; }).sort(function (a, b) { return b.length - a.length; });
    return out;
  }
  function escRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

  function regexAtual() {
    var partes = [MAIL.source, TEL.source];
    var ns = nomes();
    if (ns.length) partes.push('\\b(?:' + ns.map(escRe).join('|') + ')\\b');
    partes.push(DIG.source);
    return new RegExp(partes.join('|'), 'gi');
  }

  var PULA = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, TEXTAREA: 1, INPUT: 1, SELECT: 1, OPTION: 1, CODE: 1 };
  function processa(raiz) {
    if (!ligado || !raiz) return;
    var re = regexAtual();
    var walker = document.createTreeWalker(raiz, NodeFilter.SHOW_TEXT, {
      acceptNode: function (n) {
        var p = n.parentNode;
        if (!p || PULA[p.nodeName] || p.closest('.gst-bx,.gst-borrar-bt,[data-nao-borrar]')) return NodeFilter.FILTER_REJECT;
        if (p.closest('svg')) return NodeFilter.FILTER_REJECT;
        re.lastIndex = 0;
        return re.test(n.nodeValue) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
      }
    });
    var lista = []; while (walker.nextNode()) lista.push(walker.currentNode);
    lista.forEach(function (n) {
      var t = n.nodeValue, frag = document.createDocumentFragment(), ult = 0, m;
      re.lastIndex = 0;
      while ((m = re.exec(t))) {
        if (!m[0]) { re.lastIndex++; continue; }
        if (m.index > ult) frag.appendChild(document.createTextNode(t.slice(ult, m.index)));
        var s = document.createElement('span'); s.className = 'gst-bx'; s.textContent = m[0]; frag.appendChild(s);
        ult = m.index + m[0].length;
      }
      if (ult < t.length) frag.appendChild(document.createTextNode(t.slice(ult)));
      n.parentNode.replaceChild(frag, n);
    });
    // textos dentro de gráficos (SVG) e seletores extras da página
    (raiz.querySelectorAll ? raiz : document).querySelectorAll('svg text').forEach(function (el) {
      re.lastIndex = 0; if (re.test(el.textContent)) el.classList.add('gst-bn');
    });
    var sel = window.GST_BORRAR_SEL;
    if (sel) (raiz.querySelectorAll ? raiz : document).querySelectorAll(sel).forEach(function (el) { el.classList.add('gst-bn'); });
    document.querySelectorAll('input[type=tel],input[type=email]').forEach(function (el) { el.classList.add('gst-bi'); });
    document.querySelectorAll('[placeholder]').forEach(function (el) {
      var ph = el.getAttribute('placeholder'); re.lastIndex = 0;
      if (ph && !el.hasAttribute('data-gst-ph') && re.test(ph)) { el.setAttribute('data-gst-ph', ph); re.lastIndex = 0; el.setAttribute('placeholder', ph.replace(re, '•••')); }
    });
  }

  var obs = new MutationObserver(function (muts) {
    if (!ligado) return;
    obs.disconnect();
    muts.forEach(function (m) { m.addedNodes.forEach(function (n) {
      if (n.nodeType === 1) processa(n);
      else if (n.nodeType === 3 && n.parentNode) processa(n.parentNode);
    }); });
    obs.observe(document.body, { childList: true, subtree: true, characterData: true });
  });

  var titulo0 = null;
  function aplica() {
    html.classList.toggle('gst-borrar', ligado);
    document.querySelectorAll('.gst-borrar-bt').forEach(function (b) {
      b.setAttribute('aria-pressed', ligado ? 'true' : 'false');
      b.querySelector('.gst-bt-t').textContent = ligado ? 'Dados borrados' : 'Borrar dados';
    });
    if (ligado) {
      if (titulo0 === null) titulo0 = document.title;
      document.title = 'GST Marketing';
      processa(document.body);
      obs.observe(document.body, { childList: true, subtree: true, characterData: true });
    } else {
      obs.disconnect();
      document.querySelectorAll('[data-gst-ph]').forEach(function (el) { el.setAttribute('placeholder', el.getAttribute('data-gst-ph')); el.removeAttribute('data-gst-ph'); });
      if (titulo0 !== null) { document.title = titulo0; titulo0 = null; }
    }
  }
  function alterna() {
    ligado = !ligado;
    try { localStorage.setItem(CHAVE, ligado ? '1' : '0'); } catch (_) {}
    aplica();
  }
  window.gstBorrar = { alterna: alterna, reprocessa: function () { processa(document.body); } };

  function monta() {
    if (!soEquipe || equipe) {
      var b = document.createElement('button');
      b.type = 'button'; b.className = 'gst-borrar-bt';
      b.title = 'Embaça números, nomes de clientes, telefones e e-mails para gravar conteúdo (atalho: Alt+B)';
      b.innerHTML = '<span aria-hidden="true">🙈</span><span class="gst-bt-t">Borrar dados</span>';
      b.addEventListener('click', alterna);
      var slot = document.querySelector('[data-borrar-slot]');
      if (slot) slot.appendChild(b); else { b.classList.add('fixo'); document.body.appendChild(b); }
    }
    document.addEventListener('keydown', function (e) {
      if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'b' || e.key === 'B' || e.code === 'KeyB')) { e.preventDefault(); alterna(); }
    });
    aplica();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', monta); else monta();
})();
