// CLaP-R — administracao dos envios.
// A seguranca esta no banco (supabase/setup.sql, secao 3): esta pagina so usa a chave
// publica e o login da pessoa, e o Supabase so responde a quem esta em public.admins.
'use strict';

const CFG = window.PORTAL_CONFIG || {};
const BASE = (CFG.supabaseUrl || '').trim().replace(/\/+$/, '').replace(/\/(rest|storage)\/v1$/, '');
const BUCKET = 'envios';
const LIMITE_BYTES = 800 * 1024 * 1024;   // o mesmo de envio_liberado() no setup.sql
const POR_PAGINA = 24;
const VALIDADE_LINK = 3600;               // segundos
const SESSAO = 'clapr-admin';

const SITUACOES = { pendente: 'Pendentes', aprovada: 'Aprovadas', descartada: 'Descartadas', importada: 'Importadas' };
const SINAIS = { cavidade: 'Cavidade', levantamento_pavimento: 'Levantamento de pavimento', poda: 'Poda', raiz_exposta: 'Raiz exposta', nao_sei: 'Não sei' };
const ZONAS = { centro: 'Centro', norte: 'Zona Norte', sul: 'Zona Sul', leste: 'Zona Leste', oeste: 'Zona Oeste', outro_municipio: 'Outro município' };

const $ = (s) => document.querySelector(s);
const detalhe = $('#detalhe');
const formatoData = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' });

let envios = [];
let filtro = 'pendente';
let visiveis = POR_PAGINA;
let atual = null;                // envio aberto no detalhe
let ocupado = false;
const links = new Map();         // arquivo -> { url, ate } (url vazia = foto ausente)

const situacao = (e) => (e.importado_em ? 'importada' : e.triagem);
const codigo = (e) => e.lote.slice(0, 8).toUpperCase();
const nomesSinais = (e) => e.sinais.map((s) => SINAIS[s] || s).join(', ') || 'Nenhum sinal marcado';
const fotos = (n) => `${n} foto${n === 1 ? '' : 's'}`;

function avisar(el, texto, erro = false) {
  el.textContent = texto;
  el.classList.toggle('erro', erro);
}

// ---------------------------------------------------------------- sessao

class SemSessao extends Error {}

// sessionStorage: o login termina ao fechar a aba.
const lerSessao = () => { try { return JSON.parse(sessionStorage.getItem(SESSAO)); } catch { return null; } };
function guardarSessao(d) {
  sessionStorage.setItem(SESSAO, JSON.stringify({
    acesso: d.access_token, renovar: d.refresh_token, ate: Date.now() + d.expires_in * 1000,
  }));
}

async function autenticar(tipo, corpo) {
  const r = await fetch(`${BASE}/auth/v1/token?grant_type=${tipo}`, {
    method: 'POST',
    headers: { apikey: CFG.supabaseKey, 'Content-Type': 'application/json' },
    body: JSON.stringify(corpo),
  });
  if (r.ok) { guardarSessao(await r.json()); return; }
  const d = await r.json().catch(() => ({}));
  throw Object.assign(new Error(`login ${r.status}`), { status: r.status, codigo: d.error_code });
}

let renovacao = null;   // uma renovacao por vez: o token de renovacao so vale uma vez
async function tokenValido() {
  const s = lerSessao();
  if (!s) throw new SemSessao();
  if (s.ate - Date.now() > 60000) return s.acesso;
  renovacao ??= autenticar('refresh_token', { refresh_token: s.renovar }).finally(() => { renovacao = null; });
  try {
    await renovacao;
  } catch (e) {
    if (e.status >= 400 && e.status < 500 && e.status !== 429) throw new SemSessao();
    throw e;
  }
  const nova = lerSessao();
  if (!nova) throw new SemSessao();
  return nova.acesso;
}

async function api(caminho, { metodo = 'GET', corpo, cab = {} } = {}) {
  const r = await fetch(`${BASE}${caminho}`, {
    method: metodo,
    headers: {
      apikey: CFG.supabaseKey, Authorization: `Bearer ${await tokenValido()}`,
      ...(corpo === undefined ? {} : { 'Content-Type': 'application/json' }), ...cab,
    },
    body: corpo === undefined ? undefined : JSON.stringify(corpo),
  });
  if (r.status === 401) throw new SemSessao();
  const texto = await r.text();
  if (!r.ok) throw new Error(`${metodo} ${caminho.split('?')[0]}: ${r.status} ${texto.slice(0, 200)}`);
  return texto ? JSON.parse(texto) : null;
}

function mostrarLogin(texto = '', erro = false) {
  sessionStorage.removeItem(SESSAO);
  envios = [];
  links.clear();
  metas.clear();
  atual = null;
  if (detalhe.open) detalhe.close();
  $('#d-img').removeAttribute('src');
  $('#grade').replaceChildren();
  $('#tela-painel').hidden = true;
  $('#sair').hidden = true;
  $('#tela-login').hidden = false;
  avisar($('#status-login'), texto, erro);
}

function tratarErro(e, el) {
  if (e instanceof SemSessao) { mostrarLogin('Sua sessão terminou. Entre de novo.', true); return; }
  console.error(e);
  avisar(el, 'Não foi possível concluir. Verifique a conexão e tente de novo.', true);
}

$('#form-login').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const st = $('#status-login');
  $('#entrar').disabled = true;
  avisar(st, 'Entrando…');
  try {
    await autenticar('password', { email: $('#email').value.trim(), password: $('#senha').value });
    $('#senha').value = '';
    await abrirPainel();
  } catch (e) {
    console.error(e);
    sessionStorage.removeItem(SESSAO);
    avisar(st, e.codigo === 'email_not_confirmed' ? 'Este e-mail ainda não foi confirmado no Supabase.'
      : e.status === 400 ? 'E-mail ou senha incorretos.'
      : e.status === 429 ? 'Muitas tentativas. Espere alguns minutos.'
      : 'Não foi possível entrar. Verifique a conexão e tente de novo.', true);
  } finally {
    $('#entrar').disabled = false;
  }
});

$('#sair').addEventListener('click', async () => {
  try { await api('/auth/v1/logout?scope=local', { metodo: 'POST' }); } catch { /* sai mesmo sem conexao */ }
  mostrarLogin('Você saiu.');
});

async function abrirPainel() {
  if (!await api('/rest/v1/rpc/eh_admin', { metodo: 'POST', corpo: {} })) {
    mostrarLogin('Esta conta não tem acesso à administração.', true);
    return;
  }
  avisar($('#status-login'), '');
  $('#tela-login').hidden = true;
  $('#tela-painel').hidden = false;
  $('#sair').hidden = false;
  await carregar();
}

// ---------------------------------------------------------------- dados

async function carregar() {
  const st = $('#status');
  avisar(st, 'Carregando…');
  $('#atualizar').disabled = true;
  try {
    const todos = [];
    for (;;) {   // o Supabase devolve no maximo 1000 linhas por vez
      const parte = await api(`/rest/v1/envios?select=*&order=criado_em.desc,id&limit=1000&offset=${todos.length}`);
      todos.push(...parte);
      if (parte.length < 1000) break;
    }
    envios = todos;
    // a importacao com --limpar apaga a foto do servidor: confere de novo as importadas
    for (const e of envios) if (e.importado_em) links.delete(e.arquivo);
    avisar(st, '');
    await desenhar();
    await mostrarEspaco();
  } catch (e) {
    tratarErro(e, st);
  } finally {
    $('#atualizar').disabled = false;
  }
}

async function mostrarEspaco() {
  const bytes = await api('/rest/v1/rpc/espaco_usado', { metodo: 'POST', corpo: {} });
  const mb = (bytes / 1048576).toLocaleString('pt-BR', { maximumFractionDigits: 1 });
  const cheio = bytes >= LIMITE_BYTES * 0.9;
  avisar($('#espaco'), `${mb} de 800 MB usados${cheio ? '. Importe e limpe as fotos: ao encher, o portal para de receber.' : ''}`, cheio);
}

// Links temporarios: o bucket e privado, entao cada foto precisa de um endereco assinado.
async function assinar(lista) {
  const faltam = lista.map((e) => e.arquivo).filter((a) => !(links.get(a)?.ate > Date.now()));
  if (!faltam.length) return;
  const r = await api(`/storage/v1/object/sign/${BUCKET}`, { metodo: 'POST', corpo: { expiresIn: VALIDADE_LINK, paths: faltam } });
  const ate = Date.now() + (VALIDADE_LINK - 120) * 1000;
  for (const x of r) links.set(x.path, { url: x.signedURL ? `${BASE}/storage/v1${x.signedURL}` : '', ate });
}

async function existeFoto(arquivo) {
  const r = await api(`/storage/v1/object/sign/${BUCKET}`, { metodo: 'POST', corpo: { expiresIn: 60, paths: [arquivo] } });
  return Boolean(r[0]?.signedURL);
}

async function apagar(e) {
  // Primeiro a foto, depois o registro: se algo falhar no meio, ela continua visivel aqui.
  try {
    await api(`/storage/v1/object/${BUCKET}/${e.arquivo}`, { metodo: 'DELETE' });
  } catch (erro) {
    // pode ja ter sido apagada do servidor pela importacao com --limpar
    if (erro instanceof SemSessao || await existeFoto(e.arquivo)) throw erro;
  }
  const r = await api(`/rest/v1/envios?id=eq.${e.id}`, { metodo: 'DELETE', cab: { Prefer: 'return=representation' } });
  if (!r?.length) throw new Error(`registro ${e.id} nao foi apagado`);
  envios = envios.filter((x) => x.id !== e.id);
  links.delete(e.arquivo);
  metas.delete(e.arquivo);
}

// ---------------------------------------------------------------- metadados da foto (EXIF)
// Aparelho, data, GPS etc. ficam no EXIF da propria foto (quem envia autoriza no portal).
// Basta o comeco do arquivo: o EXIF vem antes dos pixels.

const LEITURA_EXIF = 256 * 1024;
const metas = new Map();   // arquivo -> Promise<metadados | null (sem EXIF) | undefined (sem foto)>
let lendo = 0;
const fila = [];

async function naVez(fn) {   // no maximo 4 leituras ao mesmo tempo
  if (lendo < 4) lendo++; else await new Promise((ok) => fila.push(ok));
  try { return await fn(); } finally { const prox = fila.shift(); if (prox) prox(); else lendo--; }
}

function metadados(e) {
  if (metas.has(e.arquivo)) return metas.get(e.arquivo);
  const url = links.get(e.arquivo)?.url;
  if (!url) return Promise.resolve(undefined);
  const p = naVez(async () => {
    let r;
    try { r = await fetch(url, { headers: { Range: `bytes=0-${LEITURA_EXIF - 1}` } }); }
    catch { r = await fetch(url); }   // se o pedido parcial for barrado, baixa a foto inteira
    if (!r.ok) throw new Error(`foto ${r.status}`);
    return window.EXIF.lerExif(new Uint8Array(await r.arrayBuffer()).subarray(0, LEITURA_EXIF));
  });
  metas.set(e.arquivo, p);
  p.catch(() => metas.delete(e.arquivo));   // tenta de novo na proxima vez
  return p;
}

const num = (x, casas = 0) => x.toLocaleString('pt-BR', { maximumFractionDigits: casas });
const RUMOS = ['N', 'NE', 'L', 'SE', 'S', 'SO', 'O', 'NO'];
const rumo = (graus) => RUMOS[Math.round((((graus % 360) + 360) % 360) / 45) % 8];
const coordenadas = (g) => `${g.lat.toFixed(6)}, ${g.lon.toFixed(6)}`;

function resumoMeta(m) {
  if (m === undefined) return '';
  if (!m) return 'Sem metadados';
  return [window.EXIF.aparelho(m) || 'Aparelho não informado', m.gps ? 'com GPS' : 'sem GPS'].join(' · ');
}

function linkMapa(texto, url) {
  const a = document.createElement('a');
  a.href = url;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  a.textContent = texto;
  return a;
}

function linhasMeta(m) {
  if (m === undefined) return [['Metadados', 'A foto não está mais no servidor']];
  if (!m) return [['Metadados', 'Nenhum (enviada antes da autorização ou sem EXIF)']];
  const g = m.gps;
  let local = 'Sem GPS';
  if (g) {
    local = document.createDocumentFragment();
    local.append(coordenadas(g),
      linkMapa('Google Maps', `https://www.google.com/maps/search/?api=1&query=${g.lat},${g.lon}`),
      linkMapa('OpenStreetMap', `https://www.openstreetmap.org/?mlat=${g.lat}&mlon=${g.lon}#map=19/${g.lat}/${g.lon}`));
  }
  const exp = m.exposicao && (m.exposicao < 1 ? `1/${Math.round(1 / m.exposicao)} s` : `${num(m.exposicao, 1)} s`);
  const camera = [m.abertura && `f/${num(m.abertura, 1)}`, exp, m.iso && `ISO ${m.iso}`, m.focal && `${num(m.focal, 1)} mm`]
    .filter(Boolean).join(' · ');
  return [
    ['Aparelho', window.EXIF.aparelho(m) || 'Não informado'],
    ['Tirada em', m.tiradaEm ? formatoData.format(m.tiradaEm) + (m.fuso ? ` (UTC${m.fuso})` : '') : 'Não informado'],
    ['Localização', local],
    g?.precisao != null && ['Precisão', `± ${num(g.precisao)} m`],
    g?.altitude != null && ['Altitude', `${num(g.altitude)} m`],
    g?.direcao != null && ['Direção', `${num(g.direcao)}° (${rumo(g.direcao)})`],
    camera && ['Câmera', camera],
    m.lente && ['Lente', m.lente],
    m.software && ['Software', m.software],
  ].filter(Boolean);
}

function preencherLista(dl, linhas) {
  dl.replaceChildren(...linhas.flatMap(([a, b]) => {
    const dt = document.createElement('dt'), dd = document.createElement('dd');
    dt.textContent = a;
    dd.append(b);
    return [dt, dd];
  }));
}

// ---------------------------------------------------------------- relatorio (CSV)

// Texto vindo do publico: impede que o Excel execute como formula um valor iniciado por = + - @.
const celula = (v) => {
  let s = String(v ?? '').replace(/[\r\n\t]+/g, ' ').trim();
  if (/^[=+\-@]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
  return /[";]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const dataIso = (d) => {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

$('#relatorio').addEventListener('click', async () => {
  const lista = filtrados();
  const st = $('#status');
  if (!lista.length) { avisar(st, 'Nenhuma foto neste filtro.', true); return; }
  $('#relatorio').disabled = true;
  try {
    for (let i = 0; i < lista.length; i += 100) await assinar(lista.slice(i, i + 100));
    let prontas = 0;
    const lidos = await Promise.all(lista.map((e) => metadados(e)
      .catch(() => 'erro')
      .finally(() => avisar(st, `Lendo metadados: ${++prontas} de ${lista.length}…`))));
    const cab = ['codigo', 'id', 'situacao', 'recebida_em', 'sinais', 'regiao', 'bairro', 'obs_triagem',
      'metadados', 'aparelho', 'tirada_em', 'fuso', 'latitude', 'longitude', 'precisao_m', 'altitude_m',
      'direcao_graus', 'abertura', 'exposicao_s', 'iso', 'focal_mm', 'lente', 'software'];
    const linhas = lista.map((e, i) => {
      const m = lidos[i], g = m?.gps;
      const estado = m === 'erro' ? 'erro ao ler' : m === undefined ? 'sem foto' : m ? 'sim' : 'nao';
      const ok = m && m !== 'erro';
      return [codigo(e), e.id, situacao(e), dataIso(new Date(e.criado_em)), e.sinais.join(','), ZONAS[e.zona] || '',
        e.bairro, e.obs_triagem, estado,
        ok ? window.EXIF.aparelho(m) : '', ok && m.tiradaEm ? dataIso(m.tiradaEm) : '', ok ? m.fuso : '',
        g ? g.lat.toFixed(6) : '', g ? g.lon.toFixed(6) : '', g?.precisao?.toFixed(1) ?? '',
        g?.altitude?.toFixed(1) ?? '', g?.direcao?.toFixed(0) ?? '',
        ok ? m.abertura ?? '' : '', ok ? m.exposicao ?? '' : '', ok ? m.iso ?? '' : '', ok ? m.focal ?? '' : '',
        ok ? m.lente : '', ok ? m.software : ''].map(celula).join(';');
    });
    // ";" e BOM: o Excel em portugues abre direto, com acentos
    const csv = '\ufeff' + [cab.join(';'), ...linhas].join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    a.download = `clapr-envios-${dataIso(new Date()).slice(0, 10)}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    const erros = lidos.filter((m) => m === 'erro').length;
    avisar(st, `Relatório com ${fotos(lista.length)} baixado.${erros ? ` Não foi possível ler os metadados de ${fotos(erros)}.` : ''}`, Boolean(erros));
  } catch (e) {
    tratarErro(e, st);
  } finally {
    $('#relatorio').disabled = false;
  }
});

// ---------------------------------------------------------------- lista

function filtrados() {
  const cod = $('#f-codigo').value.trim().toUpperCase();
  const sinal = $('#f-sinal').value;
  // a busca por codigo olha todas as situacoes
  return envios.filter((e) => (cod ? codigo(e).startsWith(cod) : situacao(e) === filtro)
    && (!sinal || e.sinais.includes(sinal)));
}

function cartao(e) {
  const li = document.createElement('li');
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'cartao';
  b.dataset.id = e.id;
  const quadro = document.createElement('span');
  quadro.className = 'quadro';
  const url = links.get(e.arquivo)?.url;
  if (url) {
    const img = document.createElement('img');
    img.loading = 'lazy';
    img.alt = '';
    img.addEventListener('error', () => { quadro.textContent = 'Não foi possível carregar'; });
    img.src = url;
    quadro.append(img);
  } else {
    quadro.textContent = 'Sem foto no servidor';
  }
  const titulo = document.createElement('strong');
  titulo.textContent = nomesSinais(e);
  const nota = document.createElement('span');
  nota.className = 'nota';
  const local = [ZONAS[e.zona], e.bairro].filter(Boolean).join(', ');
  nota.textContent = [formatoData.format(new Date(e.criado_em)), local, codigo(e),
    $('#f-codigo').value.trim() ? SITUACOES[situacao(e)] : ''].filter(Boolean).join(' · ');
  const meta = document.createElement('span');
  meta.className = 'nota meta';
  metadados(e).then((m) => { meta.textContent = resumoMeta(m); }).catch(() => { /* fica sem a linha */ });
  b.append(quadro, titulo, nota, meta);
  b.addEventListener('click', () => abrir(e));
  li.append(b);
  return li;
}

async function desenhar() {
  $('#filtros').replaceChildren(...Object.entries(SITUACOES).map(([k, nome]) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('aria-pressed', String(k === filtro && !$('#f-codigo').value.trim()));
    const n = document.createElement('span');
    n.textContent = envios.filter((e) => situacao(e) === k).length;
    b.append(nome, n);
    b.addEventListener('click', () => {
      filtro = k;
      $('#f-codigo').value = '';
      redesenhar().then(() => $('#filtros [aria-pressed="true"]')?.focus());
    });
    return b;
  }));
  const lista = filtrados();
  const pagina = lista.slice(0, visiveis);
  await assinar(pagina);
  $('#grade').replaceChildren(...pagina.map(cartao));
  $('#mais').hidden = lista.length <= visiveis;
  $('#vazio').hidden = lista.length > 0;
  $('#vazio').textContent = $('#f-codigo').value.trim() || $('#f-sinal').value
    ? 'Nenhuma foto com esse filtro.' : `Nenhuma foto em “${SITUACOES[filtro]}”.`;
  const descartadas = envios.filter((e) => situacao(e) === 'descartada').length;
  $('#esvaziar').hidden = !(filtro === 'descartada' && descartadas && !$('#f-codigo').value.trim());
  $('#esvaziar').textContent = `Apagar de vez todas as descartadas (${descartadas})`;
}

async function redesenhar() {
  visiveis = POR_PAGINA;
  try { await desenhar(); } catch (e) { tratarErro(e, $('#status')); }
}

$('#f-sinal').addEventListener('change', redesenhar);
let espera;
$('#f-codigo').addEventListener('input', () => { clearTimeout(espera); espera = setTimeout(redesenhar, 250); });
$('#atualizar').addEventListener('click', carregar);
$('#mais').addEventListener('click', async () => {
  visiveis += POR_PAGINA;
  try { await desenhar(); } catch (e) { tratarErro(e, $('#status')); }
});

$('#esvaziar').addEventListener('click', async () => {
  const lista = envios.filter((e) => situacao(e) === 'descartada');
  if (!confirm(`Apagar de vez ${fotos(lista.length)} em “Descartadas”? Isso não pode ser desfeito.`)) return;
  const st = $('#status');
  $('#esvaziar').disabled = true;
  try {
    for (const [i, e] of lista.entries()) {
      avisar(st, `Apagando ${i + 1} de ${lista.length}…`);
      await apagar(e);
    }
    await carregar();
    avisar(st, `${fotos(lista.length)} apagada${lista.length === 1 ? '' : 's'}.`);
  } catch (e) {
    tratarErro(e, st);
    if (!(e instanceof SemSessao)) await desenhar().catch(console.error);
  } finally {
    $('#esvaziar').disabled = false;
  }
});

// ---------------------------------------------------------------- detalhe

async function abrir(e) {
  atual = e;
  avisar($('#d-status'), '');
  $('#d-titulo').textContent = codigo(e);
  const info = [['Situação', SITUACOES[situacao(e)].replace(/s$/, '')],
    ['Recebida em', formatoData.format(new Date(e.criado_em))],
    ['Região', ZONAS[e.zona] || 'Não informada'], ['Bairro', e.bairro || 'Não informado'],
    ['Tamanho', e.largura && e.altura ? `${e.largura} × ${e.altura} px` : 'Não informado']];
  preencherLista($('#d-info'), info);
  preencherLista($('#d-exif'), [['Metadados', 'Lendo…']]);
  for (const c of document.querySelectorAll('[name="d-sinais"]')) c.checked = e.sinais.includes(c.value);
  $('#d-obs').value = e.obs_triagem || '';
  const importada = situacao(e) === 'importada';
  $('#d-importada').hidden = !importada;
  for (const b of document.querySelectorAll('[data-triagem]')) b.hidden = importada || b.dataset.triagem === e.triagem;
  const doLote = envios.filter((x) => x.lote === e.lote).length;
  $('#d-apagar-lote').hidden = doLote < 2;
  $('#d-apagar-lote').textContent = `Apagar o envio inteiro (${fotos(doLote)})`;
  const lista = filtrados(), i = lista.indexOf(e);
  $('#d-anterior').disabled = i <= 0;
  $('#d-proxima').disabled = i < 0 || i >= lista.length - 1;

  const img = $('#d-img');
  img.hidden = true;
  img.removeAttribute('src');
  $('#d-sem-foto').hidden = true;
  if (!detalhe.open) detalhe.showModal();
  try {
    await assinar([e]);
    if (atual !== e) return;   // a pessoa ja passou para outra
    const url = links.get(e.arquivo)?.url;
    if (url) {
      img.alt = `Foto do envio ${codigo(e)}`;
      img.src = url;
    }
    img.hidden = !url;
    $('#d-sem-foto').hidden = Boolean(url);
    metadados(e).then((m) => { if (atual === e) preencherLista($('#d-exif'), linhasMeta(m)); })
      .catch((erro) => {
        console.error(erro);
        if (atual === e) preencherLista($('#d-exif'), [['Metadados', 'Não foi possível ler']]);
      });
  } catch (erro) {
    tratarErro(erro, $('#d-status'));
  }
}

const marcados = () => [...document.querySelectorAll('[name="d-sinais"]:checked')].map((c) => c.value);
function alterado() {
  return Boolean(atual) && (($('#d-obs').value.trim() || null) !== (atual.obs_triagem || null)
    || [...marcados()].sort().join() !== [...atual.sinais].sort().join());
}
const podeSair = () => !ocupado && (!alterado() || confirm('Sair sem salvar as mudanças desta foto?'));

function travar(sim) {
  ocupado = sim;
  for (const c of detalhe.querySelectorAll('button, input, textarea')) c.disabled = sim;
}

// Depois de uma acao, segue para a foto que ocupou a mesma posicao na lista.
async function seguir(posicao) {
  const lista = filtrados();
  if (posicao >= visiveis) visiveis += POR_PAGINA;
  await desenhar();
  const proxima = lista[Math.max(0, Math.min(posicao, lista.length - 1))];
  if (proxima) await abrir(proxima);
  else { atual = null; detalhe.close(); }
}

// acao() faz a mudanca no servidor e devolve o que atualizar na tela depois.
async function agir(texto, acao) {
  if (ocupado) return;
  const st = $('#d-status');
  travar(true);
  avisar(st, texto);
  let erro = null;
  let depois = null;
  try { depois = await acao(); } catch (e) { erro = e; }
  travar(false);
  if (!erro) { try { await depois(); } catch (e) { erro = e; } }
  if (erro) {
    tratarErro(erro, st);
    if (!(erro instanceof SemSessao)) desenhar().catch(console.error);
  }
}

async function salvar(triagem) {
  const e = atual;
  const posicao = filtrados().indexOf(e);
  await agir('Salvando…', async () => {
    const corpo = { sinais: marcados(), obs_triagem: $('#d-obs').value.trim() || null };
    if (triagem) corpo.triagem = triagem;
    const r = await api(`/rest/v1/envios?id=eq.${e.id}`, { metodo: 'PATCH', corpo, cab: { Prefer: 'return=representation' } });
    if (!r?.length) throw new Error(`envio ${e.id} nao foi alterado`);
    Object.assign(e, r[0]);
    return async () => {
      if (filtrados().includes(e)) {
        await desenhar();
        await abrir(e);
        avisar($('#d-status'), 'Salvo.');
      } else {
        await seguir(posicao);
      }
    };
  });
}

$('#d-form').addEventListener('submit', (ev) => { ev.preventDefault(); salvar(null); });
for (const b of document.querySelectorAll('[data-triagem]')) b.addEventListener('click', () => salvar(b.dataset.triagem));

async function apagarVarias(lista, pergunta) {
  const aviso = lista.some((e) => e.importado_em)
    ? `\n\nAs cópias já importadas no computador continuam lá. Para apagá-las, use: importar_envios.py --remover ${codigo(lista[0])}` : '';
  if (!confirm(`${pergunta} Isso não pode ser desfeito.${aviso}`)) return;
  const posicao = filtrados().indexOf(atual);
  await agir('Apagando…', async () => {
    for (const e of lista) await apagar(e);
    return async () => { await seguir(posicao); await mostrarEspaco(); };
  });
}
$('#d-apagar').addEventListener('click', () => apagarVarias([atual], 'Apagar esta foto de vez?'));
$('#d-apagar-lote').addEventListener('click', () => {
  const lista = envios.filter((x) => x.lote === atual.lote);
  apagarVarias(lista, `Apagar de vez as ${fotos(lista.length)} do envio ${codigo(atual)}?`);
});

function mover(passo) {
  const lista = filtrados();
  const e = lista[lista.indexOf(atual) + passo];
  if (e && podeSair()) abrir(e);
}
$('#d-anterior').addEventListener('click', () => mover(-1));
$('#d-proxima').addEventListener('click', () => mover(1));
$('#d-fechar').addEventListener('click', () => { if (podeSair()) detalhe.close(); });
detalhe.addEventListener('cancel', (ev) => { if (!podeSair()) ev.preventDefault(); });
detalhe.addEventListener('close', () => {
  const id = atual?.id;
  atual = null;
  if (id) document.querySelector(`.cartao[data-id="${id}"]`)?.focus();
});

// ---------------------------------------------------------------- inicio

if (window.top !== window.self) {
  // Dentro de outro site (iframe) nada aparece: evita cliques induzidos.
  // O GitHub Pages nao permite enviar o cabecalho frame-ancestors.
} else if (!BASE || !CFG.supabaseKey) {
  mostrarLogin('A página não está configurada (config.js).', true);
  $('#entrar').disabled = true;
} else if (lerSessao()) {
  abrirPainel().catch((e) => {
    if (e instanceof SemSessao) mostrarLogin('Sua sessão terminou. Entre de novo.', true);
    else { console.error(e); mostrarLogin('Não foi possível abrir. Verifique a conexão e entre de novo.', true); }
  });
} else {
  mostrarLogin();
}
