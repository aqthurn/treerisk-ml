// CLaP-R — portal de envio de fotos.
// Fluxo: le as fotos -> redimensiona e recodifica em JPEG no navegador, copiando
// para o JPEG novo o EXIF e o XMP do original (GPS incluido, com autorizacao de
// quem envia) -> envia cada uma ao bucket privado -> registra os metadados.
'use strict';

const CFG = window.PORTAL_CONFIG || {};
const LADO_MAX = 2048;       // px do maior lado depois da reducao
const QUALIDADE = 0.88;      // JPEG
const MAX_FOTOS = 10;
const LADO_MIN_AVISO = 640;  // abaixo disso a foto ajuda pouco no treino
const VERSAO_TERMO = 'v2-2026-12';   // v2: inclui a autorizacao dos metadados/GPS
const BUCKET = 'envios';
const TABELA = 'envios';

const $ = (sel) => document.querySelector(sel);
// Textos na lingua escolhida (i18n.js). Sem ele, cai no portugues embutido abaixo.
const t = (chave, valores) => (window.I18N ? window.I18N.t(chave, valores) : chave);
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
  document.querySelectorAll('.email-contato').forEach((a) => {
    a.href = `mailto:${CFG.contato}`;
    a.textContent = CFG.contato;
  });
  document.querySelectorAll('.contato').forEach((el) => { el.hidden = false; });
}
if (CFG.repositorio) document.querySelectorAll('#link-repo, .link-repo').forEach((a) => { a.href = CFG.repositorio; });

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

// O canvas descarta o EXIF. Para manter a localizacao e os demais metadados, os
// blocos EXIF e XMP (segmentos APP1) do JPEG original sao copiados para o novo.
const ASSINATURAS = ['Exif\0\0', 'http://ns.adobe.com/xap/1.0/\0', 'http://ns.adobe.com/xmp/extension/\0'];
const latin1 = new TextDecoder('latin1');   // um byte = um caractere: os indices batem

function blocosDeMetadados(bytes) {
  if (bytes[0] !== 0xFF || bytes[1] !== 0xD8) return [];   // nao e JPEG (PNG, HEIC...)
  const blocos = [];
  let i = 2;
  while (i + 4 <= bytes.length && bytes[i] === 0xFF) {
    const tipo = bytes[i + 1];
    if (tipo === 0xFF) { i++; continue; }                    // byte de preenchimento
    if (tipo === 0xDA || tipo === 0xD9) break;               // comecam os pixels
    if (tipo === 0x01 || (tipo >= 0xD0 && tipo <= 0xD7)) { i += 2; continue; }
    const tam = (bytes[i + 2] << 8) | bytes[i + 3];
    if (tam < 2 || i + 2 + tam > bytes.length) break;
    if (tipo === 0xE1) {
      const seg = bytes.slice(i, i + 2 + tam);
      const cab = latin1.decode(seg.subarray(4, 4 + 40));
      if (ASSINATURAS.some((a) => cab.startsWith(a))) blocos.push(seg);
    }
    i += 2 + tam;
  }
  blocos.forEach(semOrientacao);
  return blocos;
}

// Os pixels ja saem do canvas na posicao certa: a orientacao copiada vira 1
// ("normal"), senao quem abrir a foto a giraria de novo.
function semOrientacao(seg) {
  if (latin1.decode(seg.subarray(4, 10)) !== 'Exif\0\0') {
    const xmp = latin1.decode(seg);
    for (const m of xmp.matchAll(/tiff:Orientation(?:="|>)[2-8]/g)) seg[m.index + m[0].length - 1] = 0x31;
    return;
  }
  const v = new DataView(seg.buffer, seg.byteOffset, seg.byteLength);
  const t = 10;                                              // inicio do TIFF
  if (seg.length < t + 8) return;
  const ordem = v.getUint16(t);
  if (ordem !== 0x4949 && ordem !== 0x4D4D) return;
  const le = ordem === 0x4949;
  const ifd = t + v.getUint32(t + 4, le);
  if (ifd + 2 > seg.length) return;
  const n = v.getUint16(ifd, le);
  for (let k = 0; k < n; k++) {
    const e = ifd + 2 + 12 * k;
    if (e + 12 > seg.length) return;
    if (v.getUint16(e, le) === 0x0112) { v.setUint16(e + 8, 1, le); return; }
  }
}

async function comMetadados(blob, blocos) {
  if (!blocos.length) return blob;
  const novo = new Uint8Array(await blob.arrayBuffer());
  let i = 2;                                                 // depois do SOI...
  if (novo[2] === 0xFF && novo[3] === 0xE0) i = 4 + ((novo[4] << 8) | novo[5]);   // ...e do JFIF
  return new Blob([novo.subarray(0, i), ...blocos, novo.subarray(i)], { type: 'image/jpeg' });
}

async function processar(arquivo) {
  const id = crypto.randomUUID();
  let fonte;
  try {
    fonte = await decodificar(arquivo);
  } catch {
    const heic = /\.hei[cf]$/i.test(arquivo.name) || /hei[cf]/i.test(arquivo.type);
    return { id, blob: null, largura: 0, altura: 0, url: '',
      erro: heic ? 'heic' : 'formato' };   // chave do texto: a mensagem segue o idioma
  }
  const w0 = fonte.width, h0 = fonte.height;
  const escala = Math.min(1, LADO_MAX / Math.max(w0, h0));
  const w = Math.round(w0 * escala), h = Math.round(h0 * escala);

  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  canvas.getContext('2d').drawImage(fonte, 0, 0, w, h);
  if (fonte.close) fonte.close();

  const reduzida = await new Promise((ok) => canvas.toBlob(ok, 'image/jpeg', QUALIDADE));
  if (!reduzida) return { id, blob: null, largura: 0, altura: 0, url: '', erro: 'falha' };
  let blob = reduzida;
  try {
    blob = await comMetadados(reduzida, blocosDeMetadados(new Uint8Array(await arquivo.arrayBuffer())));
  } catch (e) {
    console.error('metadados nao copiados', e);   // a foto segue, so sem os metadados
  }
  return { id, blob, largura: w, altura: h, url: URL.createObjectURL(blob) };
}

function desenharPrevias() {
  listaPrevias.replaceChildren(...fotos.map((f) => {
    const li = document.createElement('li');
    if (f.erro) {
      li.className = 'falhou';
      li.textContent = t(`erro.${f.erro}`);
    } else {
      const img = document.createElement('img');
      img.src = f.url;
      img.alt = t('previa.alt');
      li.append(img);
      if (Math.min(f.largura, f.altura) < LADO_MIN_AVISO) {
        const nota = document.createElement('span');
        nota.className = 'nota';
        nota.textContent = t('previa.baixa');
        li.append(nota);
      }
    }
    const rm = document.createElement('button');
    rm.type = 'button';
    rm.className = 'remover';
    rm.textContent = '×';
    rm.setAttribute('aria-label', t('previa.remover'));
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
  erroCampo('fotos', novos.length > vagas ? () => t('campo.limite', { max: MAX_FOTOS }) : '');
  const aceitos = novos.slice(0, vagas);
  if (!aceitos.length) return;
  carregando += aceitos.length;
  atualizarBotao();
  for (const arq of aceitos) {
    try {
      fotos.push(await processar(arq));
    } catch (e) {
      console.error(e);
      fotos.push({ id: '', blob: null, largura: 0, altura: 0, url: '', erro: 'falha' });
    }
    carregando--;
    atualizarBotao();
    desenharPrevias();
  }
});

// ---------------------------------------------------------------- envio

// Status e erros guardam uma funcao que monta o texto: ao trocar de idioma eles
// sao montados de novo, ja traduzidos.
let statusAtual = { texto: () => '', erro: false };
function mostrarStatus(texto, erro = false) {
  statusAtual = { texto: typeof texto === 'function' ? texto : () => texto, erro };
  status.textContent = statusAtual.texto();
  status.classList.toggle('erro', erro);
}

// Enquanto ha foto carregando ou envio em curso, nao da para enviar: antes, quem
// clicava cedo demais mandava so as fotos que ja tinham ficado prontas.
function atualizarBotao() {
  botao.disabled = !configurado || chaveInsegura || enviando || carregando > 0;
  botao.textContent = carregando > 0 ? t('botao.carregando') : t('botao.enviar');
  inputFotos.disabled = enviando;
}

const CONTROLES = { fotos: inputFotos, termo: $('#consentimento'), metadados: $('#autoriza-metadados') };

const errosAtuais = {};

// Erro exibido logo abaixo do campo a que se refere ('fotos', 'termo' ou 'metadados').
// texto: '' para limpar, ou uma funcao que devolve a mensagem na lingua atual.
function erroCampo(campo, texto) {
  errosAtuais[campo] = texto;
  if (typeof texto === 'function') texto = texto();
  const el = $(`#erro-${campo}`);
  el.textContent = texto;
  el.hidden = !texto;
  const controle = CONTROLES[campo];
  if (texto) controle.setAttribute('aria-invalid', 'true');
  else controle.removeAttribute('aria-invalid');
  if (campo === 'fotos') $('.soltar').classList.toggle('invalido', Boolean(texto));
}

for (const campo of ['termo', 'metadados']) {
  CONTROLES[campo].addEventListener('change', (e) => { if (e.target.checked) erroCampo(campo, ''); });
}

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
      versao_termo: VERSAO_TERMO, consentimento: true,   // v2: termo e metadados aceitos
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
  const semTermo = !CONTROLES.termo.checked;
  const semMetadados = !CONTROLES.metadados.checked;
  erroCampo('fotos', semFoto ? () => t('campo.semfoto') : '');
  erroCampo('termo', semTermo ? () => t('campo.termo') : '');
  erroCampo('metadados', semMetadados ? () => t('campo.metadados') : '');
  if (semFoto || semTermo || semMetadados) {
    mostrarStatus('');
    CONTROLES[semFoto ? 'fotos' : semTermo ? 'termo' : 'metadados'].focus();   // foca o primeiro erro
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
    mostrarStatus(() => t('status.enviando', { i: i + 1, n: validas.length }));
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
    const chegaramAgora = recebidas;
    mostrarStatus(() => {
      const quantas = falhas === 1 ? t('status.falha1') : t('status.falhaN', { n: falhas });
      const conselho = recusadas ? t('status.recusado') : t('status.conexao');
      // As que chegaram ja estao com a equipe: a pessoa precisa do codigo mesmo se desistir das outras.
      const chegaram = !chegaramAgora ? ''
        : ` ${chegaramAgora === 1 ? t('status.chegou1') : t('status.chegouN', { n: chegaramAgora })}. ${t('status.guarde', { codigo })}`;
      return `${quantas}. ${conselho}${chegaram}`;
    }, true);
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

// Troca de idioma com a pagina em uso: redesenha o que o app.js escreveu.
if (window.I18N) {
  window.I18N.aoMudar(() => {
    atualizarBotao();
    desenharPrevias();
    for (const [campo, texto] of Object.entries(errosAtuais)) erroCampo(campo, texto);
    mostrarStatus(statusAtual.texto, statusAtual.erro);
  });
}
atualizarBotao();   // texto do botao ja na lingua escolhida
