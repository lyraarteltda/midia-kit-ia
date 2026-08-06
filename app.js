/**
 * Mídia Kit IA — app.js
 * Design direction: "Cover Story" (glossy magazine feature).
 *
 * Turns a creator's raw inputs into a polished, downloadable MEDIA-KIT one-pager
 * that renders as a magazine feature sheet (masthead + cover line + hero +
 * by-the-numbers + drop-capped feature column + partnerships + rate card +
 * contact). The AI writes the positioning/bio/audience/deliverables/packages
 * copy; rendering is deterministic → PNG export (SVG foreignObject → canvas,
 * SYSTEM fonts inline → no taint, single-quoted font stacks per COR-045) +
 * copy text + localStorage library.
 *
 * BYOK: the user's OWN key (OpenRouter preferred, OpenAI native) — localStorage
 * only, never sent to our servers. Membership/feedback/deletion via n8n gateway.
 */
(function () {
  'use strict';

  // ================= tiny utils =================
  function $(id) { return document.getElementById(id); }
  function clean(v) { return (v == null ? '' : String(v)).replace(/\s+/g, ' ').trim(); }
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function slug(s) { return (clean(s) || 'midia-kit').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'midia-kit'; }
  function splitList(v) { return clean(v).split(/[,;\n|•]+/).map(function (x) { return clean(x); }).filter(Boolean); }
  function toast(msg, isErr) {
    var t = $('toast'); if (!t) return;
    t.textContent = msg; t.className = 'show' + (isErr ? ' err' : '');
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { t.className = ''; }, isErr ? 4200 : 2600);
  }
  function normalizeHex(h) {
    h = clean(h).replace(/^#?/, '#');
    if (/^#[0-9a-fA-F]{3}$/.test(h)) h = '#' + h[1] + h[1] + h[2] + h[2] + h[3] + h[3];
    if (!/^#[0-9a-fA-F]{6}$/.test(h)) return '';
    return h.toLowerCase();
  }
  function initialsOf(name) {
    var parts = clean(name).replace(/^@/, '').split(' ').filter(Boolean);
    if (!parts.length) return 'MK';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }

  // ================= state =================
  var currentData = null, currentOpts = null, currentPhoto = null;
  var pendingPhoto = null; // data URL of the user's chosen file (export-safe, local only)
  var wired = false;
  var LIB_KEY = 'midiakit_library_v1';

  // ================= chip groups =================
  function chipVal(groupId) {
    var g = $(groupId); if (!g) return '';
    var a = g.querySelector('.chip.active');
    return a ? a.getAttribute('data-val') : '';
  }
  function wireChips(groupId) {
    var g = $(groupId); if (!g) return;
    function activate(chip) {
      if (g.getAttribute('data-single')) g.querySelectorAll('.chip').forEach(function (c) { c.classList.remove('active'); });
      chip.classList.toggle('active');
    }
    g.querySelectorAll('.chip').forEach(function (chip) {
      chip.addEventListener('click', function () { activate(chip); });
      chip.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); activate(chip); } });
    });
  }
  function setChip(groupId, val) {
    var g = $(groupId); if (!g) return;
    var found = false;
    g.querySelectorAll('.chip').forEach(function (c) {
      var m = c.getAttribute('data-val') === val;
      c.classList.toggle('active', m); if (m) found = true;
    });
    if (!found) { var first = g.querySelector('.chip'); if (first) first.classList.add('active'); }
  }

  // ================= LLM plumbing (reused pattern, COR-034/35/32) =================
  function activeKey() { return window.ApiKeyManager ? ApiKeyManager.getActiveKey() : null; }

  function friendlyHttp(status, body) {
    var detail = '';
    try { var j = JSON.parse(body); detail = (j.error && (j.error.message || j.error)) || j.message || ''; } catch (_) {}
    if (status === 401) return 'Chave inválida ou expirada. Verifique em Gerenciar chaves.';
    if (status === 402) return 'Créditos insuficientes na sua chave. Adicione créditos ou escolha um modelo do grupo Grátis.';
    if (status === 403) return 'Acesso negado pelo provedor. ' + (detail || 'Verifique permissões/faturamento da sua chave.');
    if (status === 429) return 'Muitas requisições ou limite atingido. Aguarde alguns segundos e tente de novo.';
    if (status >= 500) return 'O provedor de IA está instável agora. Tente novamente em instantes.';
    return 'Erro do provedor (' + status + ')' + (detail ? ': ' + detail : '') + '.';
  }

  function fetchContent(messages, active, temperature, noReasoning) {
    var model = ApiKeyManager.getModel();
    var url, headers, body;
    if (active.service === 'openrouter') {
      url = 'https://openrouter.ai/api/v1/chat/completions';
      headers = {
        'Authorization': 'Bearer ' + active.key,
        'Content-Type': 'application/json',
        'HTTP-Referer': 'https://midiakitia.maestrosdaia.com',
        'X-Title': 'Mídia Kit IA'
      };
      body = { model: model, messages: messages, temperature: temperature, max_tokens: 4000 };
      var isDeepSeek = model.indexOf('deepseek/') === 0;
      if (!noReasoning && !isDeepSeek) body.reasoning = { effort: 'low' };
    } else {
      url = 'https://api.openai.com/v1/chat/completions';
      headers = { 'Authorization': 'Bearer ' + active.key, 'Content-Type': 'application/json' };
      var oaModel = (model.indexOf('openai/') === 0) ? model.slice(7) : 'gpt-5.5';
      body = { model: oaModel, messages: messages, temperature: temperature, max_tokens: 4000 };
    }
    return fetch(url, { method: 'POST', headers: headers, body: JSON.stringify(body) })
      .then(function (res) {
        return res.text().then(function (txt) {
          if (!res.ok) { var e = new Error(friendlyHttp(res.status, txt)); e.status = res.status; throw e; }
          var data; try { data = JSON.parse(txt); } catch (_) { throw new Error('Resposta inesperada do provedor.'); }
          var choice = (data.choices && data.choices[0]) || {};
          var content = choice.message && choice.message.content;
          if (!content || !String(content).trim()) { var e2 = new Error('Resposta vazia do modelo.'); e2.emptyContent = true; throw e2; }
          return String(content);
        });
      });
  }
  function fetchResilient(messages, active, temperature) {
    return fetchContent(messages, active, temperature, false).catch(function (e) {
      if (e && e.emptyContent && active.service === 'openrouter') return fetchContent(messages, active, temperature, true);
      throw e;
    });
  }

  // ---------- JSON repair ladder ----------
  function stripToObject(s) {
    s = s.replace(/```json/gi, '').replace(/```/g, '');
    var i = s.indexOf('{'), j = s.lastIndexOf('}');
    if (i >= 0 && j > i) s = s.slice(i, j + 1);
    return s.trim();
  }
  function tryParse(s) { try { return JSON.parse(s); } catch (_) { return null; } }
  function repairJSON(raw) {
    var cand = stripToObject(raw);
    var out = tryParse(cand); if (out) return out;
    var c2 = cand.replace(/,(\s*[}\]])/g, '$1');
    out = tryParse(c2); if (out) return out;
    var c3 = c2.replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/[\x00-\x1f]+/g, ' ');
    out = tryParse(c3); if (out) return out;
    return null;
  }
  function generateJSON(messages, active) {
    return RateLimiter.executeWithLimit('midiakit-generate', function () {
      return fetchResilient(messages, active, 0.8).then(function (text) {
        var obj = repairJSON(text);
        if (obj) return obj;
        var strict = messages.concat([{
          role: 'user',
          content: 'Sua resposta anterior NÃO era um JSON válido. Responda NOVAMENTE apenas com o objeto JSON pedido, com aspas retas ("), sem markdown, sem comentários e sem texto fora do JSON.'
        }]);
        return fetchResilient(strict, active, 0.4).then(function (t2) {
          var o2 = repairJSON(t2);
          if (o2) return o2;
          throw new Error('O modelo não devolveu um JSON válido. Tente gerar novamente.');
        });
      });
    });
  }

  // ================= prompt =================
  function buildMessages(opts) {
    var sys = 'Você é um redator especialista em mídia kits de criadores de conteúdo e influenciadores brasileiros. ' +
      'Escreve em português do Brasil, com tom persuasivo mas honesto, focado em CONVERTER marcas em parcerias. ' +
      'Nunca invente números que o criador não forneceu. Se um dado não foi dado, não o cite. ' +
      'Responda SOMENTE com um objeto JSON válido (aspas retas), sem markdown nem texto fora do JSON.';

    var schema = {
      cover_line: 'string — chamada de capa curta e magnética (5 a 10 palavras) que posiciona o criador para marcas. Sem aspas.',
      sobre: 'array de 2 strings — dois parágrafos curtos (2-3 frases cada) apresentando o criador, seu conteúdo, seu público e por que uma marca deveria fechar com ele. Tom de matéria de revista.',
      publico: { descricao: 'string curta (1 linha) do público', genero: 'string curta ou ""', idade: 'faixa etária ou ""', local: 'localização predominante ou ""' },
      numeros: 'array de até 4 objetos {valor:"52k", rotulo:"Seguidores Instagram"} — formate os números que o criador deu de forma limpa (ex.: "52k", "4,2%", "180k"). Só inclua os que ele informou.',
      entregaveis: 'array de 4 a 7 strings — formatos de conteúdo que ele oferece a marcas (ex.: "Reels patrocinado", "Sequência de Stories", "Post carrossel no feed", "Unboxing", "Review honesto"). Use os do criador se houver; senão sugira coerentes com o nicho.',
      pacotes: 'array de 2 a 4 objetos {nome:"", descricao:"", preco:"R$ 1.200"} — tabela de investimento. Se o criador informou preços, estruture-os. Se NÃO informou, sugira uma tabela-base coerente com o porte dele e marque como "Sob consulta" quando não tiver base. Sempre em Reais.',
      diferenciais: 'array de exatamente 3 strings curtas — diferenciais competitivos do criador.'
    };

    var u = 'Gere o conteúdo do mídia kit para este criador.\n\n' +
      'NOME/MARCA: ' + (opts.nome || '(não informado)') + '\n' +
      'ARROBA: ' + (opts.handle || '(não informado)') + '\n' +
      'CIDADE/REGIÃO: ' + (opts.cidade || '(não informado)') + '\n' +
      'NICHO: ' + opts.nicho + '\n' +
      'SOBRE (nas palavras do criador): ' + opts.sobre + '\n' +
      'NÚMEROS INFORMADOS: ' + (opts.numerosRaw.join(' | ') || '(nenhum)') + '\n' +
      'PÚBLICO: ' + (opts.publico || '(não informado — infira do nicho de forma conservadora)') + '\n' +
      'MARCAS/PARCERIAS ANTERIORES: ' + (opts.marcas.join(', ') || '(nenhuma informada)') + '\n' +
      'ENTREGÁVEIS QUE OFERECE: ' + (opts.entregaveis.join(', ') || '(não informado — sugira você)') + '\n' +
      'FAIXA DE PREÇO/PACOTES: ' + (opts.precos || '(não informado — sugira uma tabela-base)') + '\n' +
      'TOM DESEJADO: ' + opts.tom + '\n\n' +
      'Formato de saída (JSON, exatamente estas chaves):\n' + JSON.stringify(schema, null, 2);

    return [{ role: 'system', content: sys }, { role: 'user', content: u }];
  }

  // ================= normalize =================
  function normalizeData(raw, opts) {
    var d = raw || {};
    var out = {};
    out.cover_line = clean(d.cover_line) || 'Parcerias que convertem de verdade';

    var sobre = d.sobre;
    if (typeof sobre === 'string') sobre = sobre.split(/\n\n+/);
    if (!Array.isArray(sobre)) sobre = [];
    sobre = sobre.map(clean).filter(Boolean);
    if (!sobre.length) sobre = [clean(opts.sobre) || 'Criador de conteúdo dedicado a construir uma audiência engajada e entregar resultado real para marcas parceiras.'];
    out.sobre = sobre.slice(0, 3);

    var pub = d.publico || {};
    out.publico = {
      descricao: clean(pub.descricao) || clean(opts.publico),
      genero: clean(pub.genero), idade: clean(pub.idade), local: clean(pub.local) || clean(opts.cidade)
    };

    var nums = Array.isArray(d.numeros) ? d.numeros : [];
    out.numeros = nums.map(function (n) { return { valor: clean(n && n.valor), rotulo: clean(n && n.rotulo) }; })
      .filter(function (n) { return n.valor && n.rotulo; }).slice(0, 4);
    if (!out.numeros.length && opts.numerosRaw.length) {
      out.numeros = opts.numerosRaw.slice(0, 4).map(function (s) {
        var parts = s.split(':');
        if (parts.length >= 2) return { valor: clean(parts.slice(1).join(':')), rotulo: clean(parts[0]) };
        return { valor: clean(s), rotulo: 'Métrica' };
      });
    }

    var ent = Array.isArray(d.entregaveis) ? d.entregaveis.map(clean).filter(Boolean) : [];
    if (!ent.length) ent = opts.entregaveis.length ? opts.entregaveis : ['Reels patrocinado', 'Sequência de Stories', 'Post no feed', 'Review de produto'];
    out.entregaveis = ent.slice(0, 8);

    var pac = Array.isArray(d.pacotes) ? d.pacotes : [];
    out.pacotes = pac.map(function (p) {
      return { nome: clean(p && p.nome), descricao: clean(p && p.descricao), preco: clean(p && p.preco) };
    }).filter(function (p) { return p.nome; }).slice(0, 4);
    if (!out.pacotes.length) {
      out.pacotes = [
        { nome: 'Reels patrocinado', descricao: '1 Reels + divulgação nos Stories', preco: 'Sob consulta' },
        { nome: 'Combo campanha', descricao: '1 Reels + 3 Stories + 1 post no feed', preco: 'Sob consulta' }
      ];
    }

    var dif = Array.isArray(d.diferenciais) ? d.diferenciais.map(clean).filter(Boolean) : [];
    out.diferenciais = dif.slice(0, 3);

    out.marcas = opts.marcas.slice(0, 10);
    out.nome = opts.nome || (opts.handle ? opts.handle.replace(/^@/, '') : 'Criador');
    out.handle = opts.handle;
    out.nicho = opts.nicho;
    out.contato = { email: opts.email, whats: opts.whats };
    out.cor = opts.cor;
    return out;
  }

  // ================= RENDER (deterministic magazine sheet) =================
  function buildSheet(data, opts) {
    var spot = normalizeHex(opts.cor) || '#ff2e63';
    var initials = initialsOf(data.nome);
    var handle = data.handle ? (data.handle[0] === '@' ? data.handle : '@' + data.handle) : '';

    var portrait = (currentPhoto)
      ? '<div class="mk-portrait"><img src="' + esc(currentPhoto) + '" alt=""></div>'
      : '<div class="mk-portrait"><span class="mk-monogram">' + esc(initials) + '</span></div>';

    var numbersHtml = data.numeros.length ? '<div class="mk-numbers">' + data.numeros.map(function (n) {
      return '<div class="mk-num"><b>' + esc(n.valor) + '</b><span>' + esc(n.rotulo) + '</span></div>';
    }).join('') + '</div>' : '';

    var featureHtml = '<div class="mk-feature">' + data.sobre.map(function (p) { return '<p>' + esc(p) + '</p>'; }).join('') + '</div>';

    var audItems = [];
    if (data.publico.descricao) audItems.push('<div><b>Perfil</b>' + esc(data.publico.descricao) + '</div>');
    if (data.publico.genero) audItems.push('<div><b>Gênero</b>' + esc(data.publico.genero) + '</div>');
    if (data.publico.idade) audItems.push('<div><b>Idade</b>' + esc(data.publico.idade) + '</div>');
    if (data.publico.local) audItems.push('<div><b>Localização</b>' + esc(data.publico.local) + '</div>');
    var audienceHtml = audItems.length ? '<div class="mk-h">Público</div><div class="mk-audience">' + audItems.join('') + '</div>' : '';

    var delivHtml = data.entregaveis.length ? '<div class="mk-h">O que ofereço</div><div class="mk-pills">' +
      data.entregaveis.map(function (e) { return '<span class="mk-pill">' + esc(e) + '</span>'; }).join('') + '</div>' : '';

    var brandsHtml = data.marcas.length ? '<div class="mk-h">Já trabalhei com</div><div class="mk-brands">' +
      data.marcas.map(function (b) { return '<span class="mk-brand">' + esc(b) + '</span>'; }).join('') + '</div>' : '';

    var ratesHtml = '<div class="mk-h">Investimento</div><table class="mk-rates">' + data.pacotes.map(function (p) {
      return '<tr><td><div class="mk-rate-name">' + esc(p.nome) + '</div>' +
        (p.descricao ? '<div class="mk-rate-desc">' + esc(p.descricao) + '</div>' : '') + '</td>' +
        '<td class="mk-rate-price">' + esc(p.preco || 'Sob consulta') + '</td></tr>';
    }).join('') + '</table>';

    var contactBits = [];
    if (handle) contactBits.push('<b>' + esc(handle) + '</b>');
    if (data.contato.email) contactBits.push(esc(data.contato.email));
    if (data.contato.whats) contactBits.push(esc(data.contato.whats));
    var footHtml = '<div class="mk-foot"><div class="mk-foot-l">' +
      '<p class="mk-foot-cta">Vamos criar juntos?</p>' +
      '<p class="mk-foot-sub">Fechar parceria</p></div>' +
      '<div class="mk-foot-r">' + (contactBits.join('<br>') || 'Entre em contato') + '</div></div>';

    var nicheTag = data.nicho ? '<span class="mk-hero-niche">' + esc(data.nicho) + '</span>' : '';
    var handleLine = handle ? '<div class="mk-hero-handle">' + esc(handle) + '</div>' : '';

    var html =
      '<div class="mk-sheet" style="--spot:' + esc(spot) + '"><div class="mk-inner">' +
        '<p class="mk-kicker">Mídia Kit ' + new Date().getFullYear() + '</p>' +
        '<h1 class="mk-masthead">' + esc(data.nome) + '</h1>' +
        '<div class="mk-rule"></div>' +
        '<p class="mk-coverline">' + esc(data.cover_line) + '</p>' +
        '<div class="mk-hero">' + portrait + '<div class="mk-hero-meta">' +
          '<div class="mk-hero-tag">Creator · ' + esc(data.nicho || 'Conteúdo') + '</div>' +
          handleLine + nicheTag +
        '</div></div>' +
        numbersHtml +
        '<div class="mk-h">Sobre</div>' + featureHtml +
        audienceHtml +
        delivHtml +
        brandsHtml +
        ratesHtml +
        footHtml +
        '<p class="mk-brandmark">Gerado com Mídia Kit IA · Maestros da IA</p>' +
      '</div></div>';
    return html;
  }

  // ================= preview + fit =================
  function renderPreview(data, opts) {
    var body = $('stage-body');
    body.innerHTML = buildSheet(data, opts);
    requestAnimationFrame(fitPreview);
  }
  var _fitTimer;
  function fitPreview() {
    var frame = document.querySelector('.stage-frame');
    var scaleBox = $('preview-scale');
    var sheet = scaleBox && scaleBox.querySelector('.mk-sheet');
    if (!frame || !scaleBox || !sheet) return;
    var avail = frame.clientWidth - 36;
    var natural = 1080;
    var scale = Math.min(1, avail / natural);
    scaleBox.style.transform = 'scale(' + scale + ')';
    scaleBox.style.height = (sheet.getBoundingClientRect().height) + 'px';
    frame.style.minHeight = (sheet.offsetHeight * scale + 36) + 'px';
  }
  window.addEventListener('resize', function () { clearTimeout(_fitTimer); _fitTimer = setTimeout(fitPreview, 150); });

  // ================= export (SVG foreignObject → canvas) =================
  function renderToCanvas(sheetNode, scale) {
    return new Promise(function (resolve, reject) {
      try {
        var W = 1080;
        var clone = sheetNode.cloneNode(true);
        clone.style.transform = 'none';
        var holder = document.createElement('div');
        holder.style.cssText = 'position:fixed;left:-99999px;top:0;width:' + W + 'px;';
        holder.appendChild(clone);
        document.body.appendChild(holder);
        var h = Math.ceil(clone.getBoundingClientRect().height);
        document.body.removeChild(holder);
        if (!h) h = 1400;

        var xhtml = new XMLSerializer().serializeToString(clone);
        var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + W + '" height="' + h + '">' +
          '<foreignObject width="100%" height="100%">' +
          '<div xmlns="http://www.w3.org/1999/xhtml">' + xhtml + '</div>' +
          '</foreignObject></svg>';
        var svgUrl = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
        var img = new Image();
        img.onload = function () {
          var canvas = document.createElement('canvas');
          canvas.width = W * scale; canvas.height = h * scale;
          var ctx = canvas.getContext('2d');
          ctx.fillStyle = '#f7f4ee'; ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.setTransform(scale, 0, 0, scale, 0, 0);
          ctx.drawImage(img, 0, 0);
          resolve(canvas);
        };
        img.onerror = function () { reject(new Error('img')); };
        img.src = svgUrl;
      } catch (e) { reject(e); }
    });
  }
  function sheetNode() {
    var el = $('stage-body') && $('stage-body').querySelector('.mk-sheet');
    return el || null;
  }
  function exportPNG() {
    var node = sheetNode();
    if (!node) { toast('Gere um mídia kit primeiro.', true); return; }
    toast('Renderizando PNG...');
    renderToCanvas(node, 2).then(function (canvas) {
      canvas.toBlob(function (blob) {
        if (!blob) { toast('Não foi possível exportar. Tente copiar o texto.', true); return; }
        var a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'midia-kit-' + slug(currentData && currentData.nome) + '.png';
        document.body.appendChild(a); a.click(); document.body.removeChild(a);
        setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
        toast('Mídia kit baixado em PNG.');
      }, 'image/png');
    }).catch(function () { toast('Não foi possível gerar a imagem. Tente copiar o texto.', true); });
  }
  function makeThumb() {
    var node = sheetNode();
    if (!node) return Promise.resolve('');
    return renderToCanvas(node, 0.32).then(function (canvas) {
      try { return canvas.toDataURL('image/jpeg', 0.7); } catch (_) { return ''; }
    }).catch(function () { return ''; });
  }

  // ================= copy text =================
  function dataToText(d) {
    var L = [];
    L.push('MÍDIA KIT — ' + (d.nome || 'Criador'));
    if (d.handle) L.push(d.handle);
    L.push(d.cover_line);
    L.push('');
    if (d.numeros.length) { L.push('NÚMEROS'); d.numeros.forEach(function (n) { L.push('- ' + n.valor + ' ' + n.rotulo); }); L.push(''); }
    L.push('SOBRE'); d.sobre.forEach(function (p) { L.push(p); }); L.push('');
    if (d.publico.descricao) { L.push('PÚBLICO: ' + d.publico.descricao); L.push(''); }
    if (d.entregaveis.length) { L.push('O QUE OFEREÇO: ' + d.entregaveis.join(', ')); L.push(''); }
    if (d.marcas.length) { L.push('JÁ TRABALHEI COM: ' + d.marcas.join(', ')); L.push(''); }
    L.push('INVESTIMENTO');
    d.pacotes.forEach(function (p) { L.push('- ' + p.nome + (p.descricao ? ' (' + p.descricao + ')' : '') + ': ' + (p.preco || 'Sob consulta')); });
    L.push('');
    L.push('CONTATO');
    if (d.handle) L.push(d.handle);
    if (d.contato.email) L.push(d.contato.email);
    if (d.contato.whats) L.push(d.contato.whats);
    return L.join('\n');
  }
  function copyText() {
    if (!currentData) { toast('Gere um mídia kit primeiro.', true); return; }
    var txt = dataToText(currentData);
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(txt).then(function () { toast('Texto copiado.'); }, function () { fallbackCopy(txt); });
    } else { fallbackCopy(txt); }
  }
  function fallbackCopy(txt) {
    var ta = document.createElement('textarea'); ta.value = txt; ta.style.position = 'fixed'; ta.style.left = '-9999px';
    document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); toast('Texto copiado.'); } catch (_) { toast('Não foi possível copiar.', true); }
    document.body.removeChild(ta);
  }

  // ================= library =================
  function loadLib() { try { return JSON.parse(localStorage.getItem(LIB_KEY)) || []; } catch (_) { return []; } }
  function saveLib(list) { try { localStorage.setItem(LIB_KEY, JSON.stringify(list)); } catch (_) {} }
  function saveCurrent() {
    if (!currentData) { toast('Gere um mídia kit primeiro.', true); return; }
    toast('Salvando...');
    makeThumb().then(function (thumb) {
      var list = loadLib();
      list.unshift({ id: 'mk_' + Date.now(), data: currentData, opts: currentOpts, photo: currentPhoto, thumb: thumb, nome: currentData.nome });
      if (list.length > 12) list = list.slice(0, 12);
      saveLib(list); renderLibrary(); toast('Salvo na banca.');
    });
  }
  function renderLibrary() {
    var grid = $('library-grid'); if (!grid) return;
    var list = loadLib();
    var count = $('lib-count');
    if (count) count.textContent = list.length ? (list.length + ' salvo' + (list.length > 1 ? 's' : '')) : '';
    if (!list.length) { grid.innerHTML = '<p class="lib-empty">Nenhum mídia kit salvo ainda. Gere um e clique em “Salvar”.</p>'; return; }
    grid.innerHTML = '';
    list.forEach(function (item, i) {
      var card = document.createElement('div'); card.className = 'lib-card';
      var num = ('00' + (list.length - i)).slice(-3);
      card.innerHTML =
        '<div class="lib-thumb">' + (item.thumb ? '<img alt="" src="' + item.thumb + '">' : '') + '</div>' +
        '<div class="lib-meta"><span class="lib-num">Nº' + num + '</span>' +
        '<span class="lib-title">' + esc(item.nome || 'Mídia Kit') + '</span>' +
        '<button class="lib-del" data-id="' + item.id + '">Excluir</button></div>';
      card.querySelector('.lib-thumb').addEventListener('click', function () { reopen(item); });
      card.querySelector('.lib-title').addEventListener('click', function () { reopen(item); });
      card.querySelector('.lib-del').addEventListener('click', function (e) { e.stopPropagation(); delItem(item.id); });
      grid.appendChild(card);
    });
  }
  function reopen(item) {
    currentData = item.data; currentOpts = item.opts; currentPhoto = item.photo || null; pendingPhoto = currentPhoto;
    applyOptsToControls(item.opts);
    renderPreview(currentData, currentOpts);
    $('stage-actions').style.display = 'flex';
    $('run-stamp').textContent = 'Reaberto';
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  function delItem(id) {
    saveLib(loadLib().filter(function (x) { return x.id !== id; })); renderLibrary(); toast('Removido da banca.');
  }
  function applyOptsToControls(o) {
    if (!o) return;
    var map = { nome: 'in-nome', handle: 'in-handle', cidade: 'in-cidade', sobre: 'in-sobre', publico: 'in-publico', precos: 'in-precos', email: 'in-email', whats: 'in-whats' };
    Object.keys(map).forEach(function (k) { if ($(map[k]) && o[k] != null) $(map[k]).value = o[k]; });
    if (o.marcas && $('in-marcas')) $('in-marcas').value = o.marcas.join(', ');
    if (o.entregaveis && $('in-entregaveis')) $('in-entregaveis').value = o.entregaveis.join(', ');
    if (o.numerosRaw) { ['in-ig', 'in-tiktok', 'in-yt', 'in-eng', 'in-alcance'].forEach(function (id, idx) { if ($(id)) $(id).value = o.numerosRaw[idx] || ''; }); }
    setChip('chips-nicho', o.nicho); setChip('chips-tom', o.tom);
    if (o.cor && $('in-cor')) { $('in-cor').value = o.cor; if ($('cor-hex')) $('cor-hex').textContent = o.cor.toUpperCase(); }
  }

  // ================= photo (local file → data URL, export-safe) =================
  function readPhotoFile(file) {
    return new Promise(function (resolve) {
      if (!file || !/^image\//.test(file.type)) { resolve(null); return; }
      if (file.size > 6 * 1024 * 1024) { toast('Foto muito grande (máx. 6MB).', true); resolve(null); return; }
      var fr = new FileReader();
      fr.onload = function () { resolve(String(fr.result)); };
      fr.onerror = function () { resolve(null); };
      fr.readAsDataURL(file);
    });
  }

  // ================= generate =================
  function setBusy(b) {
    var g = $('btn-generate'); if (g) { g.disabled = b; g.textContent = b ? 'Gerando...' : 'Gerar mídia kit'; }
    var r = $('btn-regenerate'); if (r) r.disabled = b;
  }
  function collectOpts() {
    var numerosRaw = [];
    ['in-ig', 'in-tiktok', 'in-yt', 'in-eng', 'in-alcance'].forEach(function (id) { var v = clean($(id) ? $(id).value : ''); numerosRaw.push(v); });
    return {
      nome: clean($('in-nome') ? $('in-nome').value : ''),
      handle: clean($('in-handle') ? $('in-handle').value : ''),
      cidade: clean($('in-cidade') ? $('in-cidade').value : ''),
      nicho: chipVal('chips-nicho') || 'Lifestyle',
      sobre: clean($('in-sobre') ? $('in-sobre').value : ''),
      numerosRaw: numerosRaw.filter(Boolean),
      publico: clean($('in-publico') ? $('in-publico').value : ''),
      marcas: splitList($('in-marcas') ? $('in-marcas').value : ''),
      entregaveis: splitList($('in-entregaveis') ? $('in-entregaveis').value : ''),
      precos: clean($('in-precos') ? $('in-precos').value : ''),
      email: clean($('in-email') ? $('in-email').value : ''),
      whats: clean($('in-whats') ? $('in-whats').value : ''),
      tom: chipVal('chips-tom') || 'Profissional e confiável',
      cor: normalizeHex($('in-cor') ? $('in-cor').value : '') || '#ff2e63'
    };
  }
  function generate() {
    var opts = collectOpts();
    if (!opts.nome && !opts.handle) { toast('Informe seu nome ou @.', true); if ($('in-nome')) $('in-nome').focus(); return; }
    if (!opts.sobre || opts.sobre.length < 12) { toast('Escreva um pouco sobre você (o que faz, seu diferencial).', true); if ($('in-sobre')) $('in-sobre').focus(); return; }
    var active = activeKey();
    if (!active) { toast('Configure sua chave de IA primeiro.', true); if (window.MembershipGate) MembershipGate.showScreen('key-screen'); return; }

    setBusy(true);
    $('stage-body').innerHTML =
      '<div class="stage-loading"><div class="mag-anim"><span></span><span></span><span></span><span></span></div>' +
      '<p>Fechando a edição da sua capa...</p></div>';
    $('stage-actions').style.display = 'none';
    $('run-stamp').textContent = 'Gerando...';

    currentPhoto = pendingPhoto;
    generateJSON(buildMessages(opts), active).then(function (raw) {
      var data = normalizeData(raw, opts);
      currentData = data; currentOpts = opts;
      renderPreview(data, opts);
      $('stage-actions').style.display = 'flex';
      $('run-stamp').textContent = 'Pronto';
      toast('Mídia kit gerado!');
    }).catch(function (err) {
      $('stage-body').innerHTML = '<div class="stage-empty"><h3>Não deu certo</h3><p>' + esc(err && err.message ? err.message : 'Erro ao gerar. Tente novamente.') + '</p></div>';
      $('run-stamp').textContent = 'Banca · pronta';
      toast(err && err.message ? err.message : 'Erro ao gerar.', true);
    }).then(function () { setBusy(false); });
  }

  // ================= wire (idempotent) =================
  function wire() {
    if (wired) return;
    if (!$('app-screen') || !$('app-screen').classList.contains('active')) return;
    wired = true;

    wireChips('chips-nicho'); wireChips('chips-tom');

    var cor = $('in-cor');
    if (cor) cor.addEventListener('input', function () { if ($('cor-hex')) $('cor-hex').textContent = normalizeHex(cor.value).toUpperCase(); });
    var presets = $('cor-presets');
    if (presets) presets.querySelectorAll('i').forEach(function (i) {
      i.addEventListener('click', function () {
        var c = i.getAttribute('data-c'); if (cor) cor.value = c; if ($('cor-hex')) $('cor-hex').textContent = c.toUpperCase();
      });
    });

    var foto = $('in-foto');
    if (foto) foto.addEventListener('change', function () {
      var file = foto.files && foto.files[0];
      readPhotoFile(file).then(function (dataUrl) {
        pendingPhoto = dataUrl;
        if (file && !dataUrl) { toast('Não consegui usar essa foto.', true); return; }
        if (dataUrl) toast('Foto adicionada.');
        currentPhoto = pendingPhoto;
        if (currentData) renderPreview(currentData, currentOpts || collectOpts());
      });
    });

    if (window.ApiKeyManager && ApiKeyManager.renderModelPicker) ApiKeyManager.renderModelPicker('model-select');

    var g = $('btn-generate'); if (g) g.addEventListener('click', generate);
    var rg = $('btn-regenerate'); if (rg) rg.addEventListener('click', generate);
    var ex = $('btn-export'); if (ex) ex.addEventListener('click', exportPNG);
    var cp = $('btn-copy'); if (cp) cp.addEventListener('click', copyText);
    var sv = $('btn-save'); if (sv) sv.addEventListener('click', saveCurrent);

    renderLibrary();
  }

  // 3 idempotent init triggers (COR-008 + COR-044)
  function go() { wire(); }
  document.addEventListener('maestria:app-ready', go);
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { setTimeout(go, 60); });
  } else { setTimeout(go, 60); }
  (function () {
    var app = document.getElementById('app-screen');
    if (!app || !window.MutationObserver) return;
    var mo = new MutationObserver(function () { if (app.classList.contains('active')) go(); });
    mo.observe(app, { attributes: true, attributeFilter: ['class'] });
  })();

})();
