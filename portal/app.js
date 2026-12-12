// CLaP-R — portal de envio de fotos.
// Fluxo: le as fotos -> redimensiona e recodifica em JPEG no navegador (o que
// apaga EXIF/GPS) -> envia cada uma ao bucket privado -> registra os metadados.
'use strict';

const CFG = window.PORTAL_CONFIG || {};
const LADO_MAX = 2048;       // px do maior lado depois da reducao
const QUALIDADE = 0.88;      // JPEG
const MAX_FOTOS = 10;
const LADO_MIN_AVISO = 640;  // abaixo disso a foto ajuda pouco no treino
const VERSAO_TERMO = 'v1-2026-12';
const BUCKET = 'envios';
const TABELA = 'envios';

const $ = (sel) => document.querySelector(sel);
const form = $('#form');
const inputFotos = $('#fotos');
const listaPrevias = $('#previas');
const status = $('#status');
const botao = $('#enviar-btn');

/** @type {{id: string, blob: Blob|null, largura: number, altura: number, url: string, erro?: string, subiu?: boolean}[]} */
let fotos = [];
let carregando = 0;     // fotos escolhidas que ainda estao sendo processadas
let enviando = false;
let recebidas = 0;      // fotos do lote atual ja registradas no servidor

// ---------------------------------------------------------------- configuracao

function chaveSecreta(chave) {
  if (chave.startsWith('sb_secret_')) return true;
  try {
    const payload = JSON.parse(atob(chave.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    return payload.role === 'service_role';
  } catch { return false; }
}

const configurado = Boolean(CFG.supabaseUrl && CFG.supabaseKey);
const chaveInsegura = configurado && chaveSecreta(CFG.supabaseKey);

if (!configurado || chaveInsegura) {
  $('#aviso-config').hidden = false;
  botao.disabled = true;
  if (chaveInsegura) {
    // Nunca use a chave secreta no navegador: ela daria acesso total ao projeto.
    console.error('config.js contem a chave SECRETA do Supabase. Troque pela publicavel (anon/sb_publishable_) e revogue a secreta.');
  }
}
if (CFG.contato) {
  const dd = $('#remocao');
  const a = document.createElement('a');
  a.href = `mailto:${CFG.contato}`;
  a.textContent = CFG.contato;
  dd.append(' Escreva para ', a, '.');
}
if (CFG.repositorio) $('#link-repo').href = CFG.repositorio;

function cabecalhos(extra = {}) {
  const h = { apikey: CFG.supabaseKey, ...extra };
  // chaves legadas (JWT) tambem vao no Authorization; as novas (sb_publishable_) nao
  if (CFG.supabaseKey.startsWith('eyJ')) h.Authorization = `Bearer ${CFG.supabaseKey}`;
  return h;
}

// ---------------------------------------------------------------- processamento

async function decodificar(arquivo) {
  if ('createImageBitmap' in window) {
    try { return await createImageBitmap(arquivo, { imageOrientation: 'from-image' }); }
    catch { /* tenta pelo <img> abaixo */ }
  }
  const url = URL.createObjectURL(arquivo);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function processar(arquivo) {
  const id = crypto.randomUUID();
  let fonte;
  try {
    fonte = await decodificar(arquivo);
  } catch {
    const heic = /\.hei[cf]$/i.test(arquivo.name) || /hei[cf]/i.test(arquivo.type);
    return { id, blob: null, largura: 0, altura: 0, url: '',
      erro: heic ? 'HEIC não suportado neste navegador. Exporte como JPG.' : 'Formato não reconhecido.' };
  }
  const w0 = fonte.width, h0 = fonte.height;
  const escala = Math.min(1, LADO_MAX / Math.max(w0, h0));
  const w = Math.round(w0 * escala), h = Math.round(h0 * escala);

  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  canvas.getContext('2d').drawImage(fonte, 0, 0, w, h);
  if (fonte.close) fonte.close();

  // Recodificar pelo canvas descarta todo o EXIF (inclusive GPS).
  const blob = await new Promise((ok) => canvas.toBlob(ok, 'image/jpeg', QUALIDADE));
  if (!blob) return { id, blob: null, largura: 0, altura: 0, url: '', erro: 'Falha ao processar a foto.' };
  return { id, blob, largura: w, altura: h, url: URL.createObjectURL(blob) };
}

function desenharPrevias() {
  listaPrevias.replaceChildren(...fotos.map((f) => {
    const li = document.createElement('li');
    if (f.erro) {
      li.className = 'falhou';
      li.textContent = f.erro;
    } else {
      const img = document.createElement('img');
      img.src = f.url;
      img.alt = 'Prévia da foto selecionada';
      li.append(img);
      if (Math.min(f.largura, f.altura) < LADO_MIN_AVISO) {
        const nota = document.createElement('span');
        nota.className = 'nota';
        nota.textContent = 'baixa resolução';
        li.append(nota);
      }
    }
    const rm = document.createElement('button');
    rm.type = 'button';
    rm.className = 'remover';
    rm.textContent = '×';
    rm.setAttribute('aria-label', 'Remover esta foto');
    rm.disabled = enviando;
    rm.addEventListener('click', () => {
      if (f.url) URL.revokeObjectURL(f.url);
      fotos = fotos.filter((x) => x !== f);
      desenharPrevias();
    });
    li.append(rm);
    return li;
  }));
}

inputFotos.addEventListener('change', async () => {
  const novos = [...inputFotos.files];
  inputFotos.value = '';
  const vagas = Math.max(0, MAX_FOTOS - fotos.length - carregando);
  if (novos.length > vagas) erroCampo('fotos', `O limite é de ${MAX_FOTOS} fotos por envio. As excedentes ficaram de fora; envie-as num segundo envio.`);
  else erroCampo('fotos', '');
  const aceitos = novos.slice(0, vagas);
  if (!aceitos.length) return;
  carregando += aceitos.length;
  atualizarBotao();
  for (const arq of aceitos) {
    try {
      fotos.push(await processar(arq));
    } catch (e) {
      console.error(e);
      fotos.push({ id: '', blob: null, largura: 0, altura: 0, url: '', erro: 'Falha ao processar a foto.' });
    }
    carregando--;
    atualizarBotao();
    desenharPrevias();
  }
});

// ---------------------------------------------------------------- envio

function mostrarStatus(texto, erro = false) {
  status.textContent = texto;
  status.classList.toggle('erro', erro);
}

// Enquanto ha foto carregando ou envio em curso, nao da para enviar: antes, quem
// clicava cedo demais mandava so as fotos que ja tinham ficado prontas.
function atualizarBotao() {
  botao.disabled = !configurado || chaveInsegura || enviando || carregando > 0;
  botao.textContent = carregando > 0 ? 'Carregando fotos…' : 'Enviar fotos';
  inputFotos.disabled = enviando;
}

// Erro exibido logo abaixo do campo a que se refere ('fotos' ou 'termo').
function erroCampo(campo, texto) {
  const el = $(`#erro-${campo}`);
  el.textContent = texto;
  el.hidden = !texto;
  const controle = campo === 'fotos' ? inputFotos : $('#consentimento');
  if (texto) controle.setAttribute('aria-invalid', 'true');
  else controle.removeAttribute('aria-invalid');
  if (campo === 'fotos') $('.soltar').classList.toggle('invalido', Boolean(texto));
}

$('#consentimento').addEventListener('change', (e) => { if (e.target.checked) erroCampo('termo', ''); });

// Avisa antes de sair da pagina com fotos escolhidas e ainda nao enviadas.
window.addEventListener('beforeunload', (e) => {
  if (fotos.some((f) => f.blob)) { e.preventDefault(); e.returnValue = ''; }
});

// O servidor responde "duplicado" quando a tentativa anterior chegou mas a resposta
// se perdeu. O id e aleatorio e so desta foto, entao duplicado = ja recebido.
async function lerErro(resp) {
  let corpo = {};
  try { corpo = await resp.json(); } catch { /* resposta sem JSON */ }
  // o Storage pode responder HTTP 400 com o codigo real em statusCode
  const codigo = Number(corpo.statusCode) || resp.status;
  return { codigo, duplicado: codigo === 409 || corpo.code === '23505' };
}

async function enviarFoto(f, meta) {
  const caminho = `pendentes/${f.id}.jpg`;
  // aceita a URL colada com o caminho da API (ex.: .../rest/v1/)
  const base = CFG.supabaseUrl.trim().replace(/\/+$/, '').replace(/\/(rest|storage)\/v1$/, '');

  if (!f.subiu) {   // num reenvio, a foto que ja subiu so precisa do registro
    const up = await fetch(`${base}/storage/v1/object/${BUCKET}/${caminho}`, {
      method: 'POST',
      headers: cabecalhos({ 'Content-Type': 'image/jpeg', 'x-upsert': 'false' }),
      body: f.blob,
    });
    if (!up.ok) {
      const erro = await lerErro(up);
      if (!erro.duplicado) throw Object.assign(new Error(`upload ${erro.codigo}`), { recusado: erro.codigo === 403 });
    }
    f.subiu = true;
  }

  const reg = await fetch(`${base}/rest/v1/${TABELA}`, {
    method: 'POST',
    headers: cabecalhos({ 'Content-Type': 'application/json', Prefer: 'return=minimal' }),
    body: JSON.stringify({
      id: f.id, lote: meta.lote, arquivo: caminho,
      sinais: meta.sinais, zona: meta.zona, bairro: meta.bairro,
      largura: f.largura, altura: f.altura,
      versao_termo: VERSAO_TERMO, consentimento: true,
    }),
  });
  if (!reg.ok) {
    const erro = await lerErro(reg);
    if (!erro.duplicado) throw new Error(`registro ${erro.codigo}`);
  }
}

form.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  if (!configurado || chaveInsegura || enviando || carregando > 0) return;

  const validas = fotos.filter((f) => f.blob);
  const semFoto = !validas.length;
  const semTermo = !$('#consentimento').checked;
  erroCampo('fotos', semFoto ? 'Escolha pelo menos uma foto em JPG, PNG ou outro formato de imagem comum.' : '');
  erroCampo('termo', semTermo ? 'Marque esta caixa para autorizar o uso das fotos.' : '');
  if (semFoto || semTermo) {
    mostrarStatus('');
    (semFoto ? inputFotos : $('#consentimento')).focus();   // foca o primeiro erro
    return;
  }

  const meta = {
    lote: form.dataset.lote || crypto.randomUUID(),   // mantem o lote se for reenvio apos falha
    sinais: [...form.querySelectorAll('input[name="sinais"]:checked')].map((c) => c.value),
    zona: $('#zona').value || null,
    bairro: $('#bairro').value.trim().slice(0, 60) || null,
  };
  form.dataset.lote = meta.lote;

  enviando = true;
  atualizarBotao();
  desenharPrevias();   // trava os botoes de remover durante o envio
  let falhas = 0, recusadas = 0;
  for (let i = 0; i < validas.length; i++) {
    mostrarStatus(`Enviando foto ${i + 1} de ${validas.length}…`);
    try {
      await enviarFoto(validas[i], meta);
      URL.revokeObjectURL(validas[i].url);
      fotos = fotos.filter((x) => x !== validas[i]);   // enviada: sai da lista
      recebidas++;
    } catch (e) {
      console.error(e);
      falhas++;
      if (e.recusado) recusadas++;
    }
  }
  enviando = false;
  atualizarBotao();
  desenharPrevias();
  const codigo = meta.lote.slice(0, 8).toUpperCase();

  if (falhas) {
    const quantas = falhas === 1 ? '1 foto não pôde ser enviada' : `${falhas} fotos não puderam ser enviadas`;
    const conselho = recusadas
      ? 'O portal não está aceitando novas fotos agora. Tente de novo mais tarde, sem fechar esta página.'
      : 'Verifique a conexão e toque em “Enviar fotos” de novo; as que já foram enviadas não serão repetidas.';
    // As que chegaram ja estao com a equipe: a pessoa precisa do codigo mesmo se desistir das outras.
    const chegaram = !recebidas ? ''
      : ` ${recebidas === 1 ? '1 foto já foi recebida' : `${recebidas} fotos já foram recebidas`}. Guarde o código do envio: ${codigo}.`;
    mostrarStatus(`${quantas}. ${conselho}${chegaram}`, true);
    return;
  }
  mostrarStatus('');
  $('#codigo').textContent = codigo;
  form.hidden = true;
  const ok = $('#sucesso');
  ok.hidden = false;
  ok.focus();
});

$('#novo-envio').addEventListener('click', () => {
  fotos.forEach((f) => f.url && URL.revokeObjectURL(f.url));
  fotos = [];
  recebidas = 0;
  form.reset();
  delete form.dataset.lote;
  desenharPrevias();
  $('#sucesso').hidden = true;
  form.hidden = false;
  inputFotos.focus();
});
