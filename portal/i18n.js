// CLaP-R — troca de idioma do portal (português / inglês).
// O português fica escrito no HTML (é o padrão e funciona sem JS); este arquivo
// guarda o inglês. Elementos com data-i18n="chave" recebem o texto traduzido;
// data-i18n-attr="alt=chave;aria-label=chave2" traduz atributos. O texto em
// português de cada elemento é lido do próprio HTML na primeira troca.
// Os textos montados pelo app.js (erros, status do envio) ficam em TEXTOS.
// Escolha: ?lang=en|pt na URL > a que a pessoa escolheu antes > idioma do navegador.
'use strict';

(() => {
  const EN = {
    'meta.title': 'CLaP-R photo submission',
    'meta.desc': 'Send photos of urban trees with cavities, exposed roots, uplifted pavement or pruning cuts to CLaP-R, an open computer vision dataset.',

    'topo.sobre': 'About us',
    'topo.repo': 'Code and dataset',
    'topo.idioma': 'Language',

    'hero.h1': 'Tree photos for research',
    'hero.lead': 'We are expanding <span translate="no">CLaP-R</span>, an open dataset of urban tree images from São Paulo, Brazil, used to train computer vision models. If you find a tree showing any of the signs below, take a photo and send it through this page.',
    'hero.enviar': 'Send photos',
    'hero.sinais': 'What to photograph',
    'hero.emergencia': '<strong>Tree at risk of falling right now?</strong> Call <a href="tel:156">156</a> (City Hall), <a href="tel:199">199</a> (Civil Defense) or <a href="tel:193">193</a> (Fire Department). This page is not an emergency channel.',
    'hero.alt': 'Base of a tree on a São Paulo sidewalk, with colored boxes marking cavities in the trunk, a pruning cut, exposed roots and the sidewalk broken by the roots',
    'hero.legenda': 'A dataset photo with the four classes annotated.',

    'classe.cavidade': 'cavity',
    'classe.levantamento': 'pavement uplift',
    'classe.poda': 'pruning',
    'classe.raiz': 'exposed root',

    'sinais.h2': 'What to photograph',
    'sinais.dica': 'Shoot up close and in daylight, with no people or license plates in the frame. Do not step into the street to get the angle.',
    'sinais.cavidade.alt': 'Trunk with an oval cavity, marked by a red box',
    'sinais.cavidade': '<span class="cor cavidade"></span><strong>Cavity</strong>Hollow or opening in the trunk or branches.',
    'sinais.levantamento.alt': 'Broken, uplifted sidewalk around the base of a tree, marked by a blue box',
    'sinais.levantamento': '<span class="cor levantamento"></span><strong>Pavement uplift</strong>Sidewalk raised or broken by the roots.',
    'sinais.poda.alt': 'Thick branch cut off, with the wood ring exposed, marked by a green box',
    'sinais.poda': '<span class="cor poda"></span><strong>Pruning</strong>Mark left by a branch cut.',
    'sinais.raiz.alt': 'Thick root coming out of the ground next to the curb, marked by a yellow box',
    'sinais.raiz': '<span class="cor raiz"></span><strong>Exposed root</strong>Thick root above the ground.',

    'enviar.h2': 'Send photos',
    'enviar.indisponivel': 'Submissions are temporarily unavailable.',
    'enviar.fotos': 'Photos',
    'enviar.escolher': 'Choose or take photos',
    'enviar.ajuda': 'Up to 10, all of the same tree',
    'enviar.sinais': 'Signs that appear <span class="nota">(optional)</span>',
    'enviar.op.cavidade': 'Cavity',
    'enviar.op.levantamento': 'Pavement uplift',
    'enviar.op.poda': 'Pruning',
    'enviar.op.raiz': 'Exposed root',
    'enviar.op.naosei': 'Not sure',
    'enviar.regiao': 'Region <span class="nota">(optional)</span>',
    'enviar.reg.nao': 'Prefer not to say',
    'enviar.reg.centro': 'Downtown (Centro)',
    'enviar.reg.norte': 'North Zone',
    'enviar.reg.sul': 'South Zone',
    'enviar.reg.leste': 'East Zone',
    'enviar.reg.oeste': 'West Zone',
    'enviar.reg.outro': 'Another city',
    'enviar.bairro': 'Neighborhood <span class="nota">(optional)</span>',
    'enviar.termo': 'I took these photos and authorize their use in <span translate="no">CLaP-R</span>, including publication in an open repository under the <a href="https://creativecommons.org/licenses/by/4.0/deed.en" target="_blank" rel="noopener">CC BY 4.0</a> license. They do not show identifiable people.',
    'enviar.metadados': 'I authorize sending and publishing the photos with their original metadata, including the GPS location where they were taken, the date and the device model.',
    'enviar.recebidas': '<strong>Photos received. Thank you.</strong>',
    'enviar.codigo': 'Submission code:',
    'enviar.guarde': 'Keep this code: it identifies your submission if you ever want the photos removed.',
    'enviar.outras': 'Send more photos',
    'enviar.depois': 'What happens next',
    'enviar.depois1': 'Your device shrinks the photos before sending them, keeping the GPS location and the other metadata.',
    'enviar.depois2': 'The team reviews them and discards photos with no visible sign.',
    'enviar.depois3': 'Approved photos are annotated with boxes, like the ones on this page, and go into the next version of the dataset.',
    'enviar.lateral': 'How it works',

    'priv.h2': 'Privacy',
    'priv.guardamos': '<strong>What we keep.</strong> The photos with their original metadata, including the GPS location, the signs you marked, the region and neighborhood if provided, and the date. We do not ask for your name, email or phone number.',
    'priv.quem': '<strong>Who sees it.</strong> Photos stay in the team\'s private storage until they are reviewed. Approved photos are published in the dataset with the GPS location and the other metadata, but without the neighborhood or region entered here.',
    'priv.local': '<strong>Location.</strong> A photo\'s location shows where it was taken. Do not send photos taken at home or anywhere you do not want to disclose, or turn off location in your camera before shooting.',
    'priv.remocao': '<strong>Removal.</strong> To ask for removal, provide your submission code.',
    'priv.escreva': 'Write to',

    'sobre.h2': 'About us',
    'sobre.p1': '<span translate="no">CLaP-R</span> is a research project from Universidade Paulista (UNIP) and Universidade São Judas Tadeu (USJT), in São Paulo, Brazil. The name comes from the dataset\'s four classes in Portuguese: <strong>C</strong>avidade (cavity), <strong>L</strong>evantamento de pavimento (pavement uplift), <strong>P</strong>oda (pruning) and <strong>R</strong>aiz exposta (exposed root).',
    'sobre.p2': 'We photograph trees on the streets of São Paulo and mark each sign with a box, as in the photos on this page. With these images we train computer vision models that find the signs on their own, to support the inspection of urban trees. The dataset and the code are in a public repository.',
    'sobre.p3': 'The model is a research tool. It does not replace an assessment by a qualified professional.',
    'sobre.n1': '<strong>4</strong> classes of signs',
    'sobre.n2': '<strong>8</strong> team members',
    'sobre.pima.h3': 'From the same group: <span translate="no">PIMA</span>',
    'sobre.pima.p': 'Part of the team also built <span translate="no">PIMA</span>, a platform that brings environmental data from five free APIs into a single dashboard: current weather, forecast, air quality, wildfire hotspots and a map. The <span translate="no">PIMA</span> paper was named the <strong>3rd best short paper at WCAMA 2026</strong>, the workshop on computing applied to the environment at the Brazilian Computer Society Congress, in Gramado, Brazil.',
    'sobre.pima.artigo': 'Read the paper (in Portuguese)',
    'sobre.pima.site': 'Open the platform',
    'sobre.n3': '<strong>2</strong> universities',
    'sobre.equipe': 'Team',
    'sobre.contato': 'Contact',
    'sobre.repo': 'Repository on GitHub',

    'rodape': '<span translate="no">CLaP-R</span> is a research project from Universidade Paulista (UNIP) and Universidade São Judas Tadeu (USJT). This page is a translation; if there is any difference, the Portuguese version of the terms prevails.',
  };

  // Textos usados pelo app.js. {n}, {max}, {codigo}... são trocados pelos valores.
  const TEXTOS = {
    pt: {
      'erro.heic': 'HEIC não suportado neste navegador. Exporte como JPG.',
      'erro.formato': 'Formato não reconhecido.',
      'erro.falha': 'Falha ao processar a foto.',
      'previa.alt': 'Prévia da foto selecionada',
      'previa.baixa': 'baixa resolução',
      'previa.remover': 'Remover esta foto',
      'campo.limite': 'O limite é de {max} fotos por envio. As excedentes ficaram de fora; envie-as num segundo envio.',
      'campo.semfoto': 'Escolha pelo menos uma foto em JPG, PNG ou outro formato de imagem comum.',
      'campo.termo': 'Marque esta caixa para autorizar o uso das fotos.',
      'campo.metadados': 'Marque esta caixa para autorizar o envio com a localização e os metadados.',
      'botao.carregando': 'Carregando fotos…',
      'botao.enviar': 'Enviar fotos',
      'status.enviando': 'Enviando foto {i} de {n}…',
      'status.falha1': '1 foto não pôde ser enviada',
      'status.falhaN': '{n} fotos não puderam ser enviadas',
      'status.recusado': 'O portal não está aceitando novas fotos agora. Tente de novo mais tarde, sem fechar esta página.',
      'status.conexao': 'Verifique a conexão e toque em “Enviar fotos” de novo; as que já foram enviadas não serão repetidas.',
      'status.chegou1': '1 foto já foi recebida',
      'status.chegouN': '{n} fotos já foram recebidas',
      'status.guarde': 'Guarde o código do envio: {codigo}.',
    },
    en: {
      'erro.heic': 'HEIC is not supported in this browser. Export it as JPG.',
      'erro.formato': 'Unrecognized format.',
      'erro.falha': 'Could not process this photo.',
      'previa.alt': 'Preview of the selected photo',
      'previa.baixa': 'low resolution',
      'previa.remover': 'Remove this photo',
      'campo.limite': 'The limit is {max} photos per submission. The extra ones were left out; send them in a second submission.',
      'campo.semfoto': 'Choose at least one photo in JPG, PNG or another common image format.',
      'campo.termo': 'Check this box to authorize the use of the photos.',
      'campo.metadados': 'Check this box to authorize sending them with the location and metadata.',
      'botao.carregando': 'Loading photos…',
      'botao.enviar': 'Send photos',
      'status.enviando': 'Sending photo {i} of {n}…',
      'status.falha1': '1 photo could not be sent',
      'status.falhaN': '{n} photos could not be sent',
      'status.recusado': 'The portal is not accepting new photos right now. Try again later, without closing this page.',
      'status.conexao': 'Check your connection and tap “Send photos” again; photos already sent will not be repeated.',
      'status.chegou1': '1 photo was already received',
      'status.chegouN': '{n} photos were already received',
      'status.guarde': 'Keep your submission code: {codigo}.',
    },
  };

  const CHAVE = 'clapr-idioma';
  const meta = document.querySelector('meta[name="description"]');
  const original = new Map();   // elemento -> {html, attrs} em português, lido do HTML
  const ouvintes = [];
  let idioma = 'pt';

  function guardarOriginal(el) {
    if (original.has(el)) return;
    const attrs = {};
    for (const par of (el.dataset.i18nAttr || '').split(';').filter(Boolean)) {
      const nome = par.split('=')[0].trim();
      attrs[nome] = el.getAttribute(nome);
    }
    original.set(el, { html: el.dataset.i18n ? el.innerHTML : null, attrs });
  }

  function aplicar(novo) {
    idioma = novo === 'en' ? 'en' : 'pt';
    const en = idioma === 'en';
    document.querySelectorAll('[data-i18n], [data-i18n-attr]').forEach((el) => {
      guardarOriginal(el);
      const pt = original.get(el);
      if (el.dataset.i18n) el.innerHTML = en ? EN[el.dataset.i18n] ?? pt.html : pt.html;
      for (const par of (el.dataset.i18nAttr || '').split(';').filter(Boolean)) {
        const [nome, chave] = par.split('=').map((s) => s.trim());
        el.setAttribute(nome, en ? EN[chave] ?? pt.attrs[nome] : pt.attrs[nome]);
      }
    });
    if (!original.has(document)) original.set(document, { titulo: document.title, desc: meta?.content });
    const docPt = original.get(document);
    document.documentElement.lang = en ? 'en' : 'pt-BR';
    document.title = en ? EN['meta.title'] : docPt.titulo;
    if (meta) meta.content = en ? EN['meta.desc'] : docPt.desc;
    document.querySelectorAll('[data-idioma]').forEach((b) => {
      b.setAttribute('aria-pressed', String(b.dataset.idioma === idioma));
    });
    ouvintes.forEach((fn) => fn(idioma));
  }

  function inicial() {
    const daUrl = new URLSearchParams(location.search).get('lang');
    if (daUrl === 'en' || daUrl === 'pt') return daUrl;
    try {
      const salvo = localStorage.getItem(CHAVE);
      if (salvo === 'en' || salvo === 'pt') return salvo;
    } catch { /* navegador sem localStorage */ }
    const nav = (navigator.languages || [navigator.language || 'pt']).find(Boolean) || 'pt';
    return /^pt\b/i.test(nav) ? 'pt' : 'en';
  }

  window.I18N = {
    get idioma() { return idioma; },
    t(chave, valores = {}) {
      const texto = TEXTOS[idioma][chave] ?? TEXTOS.pt[chave] ?? chave;
      return texto.replace(/\{(\w+)\}/g, (_, k) => String(valores[k] ?? ''));
    },
    aoMudar(fn) { ouvintes.push(fn); },
  };

  document.querySelectorAll('[data-idioma]').forEach((b) => {
    b.addEventListener('click', () => {
      try { localStorage.setItem(CHAVE, b.dataset.idioma); } catch { /* ignora */ }
      aplicar(b.dataset.idioma);
    });
  });

  const primeiro = inicial();
  if (primeiro !== 'pt') aplicar(primeiro);
  else document.querySelectorAll('[data-idioma]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.idioma === 'pt')));
})();
