"""
Baixa as fotos enviadas pelo publico no portal (Supabase) para triagem.

O que faz:
  1. Lista os envios APROVADOS na pagina de administracao (portal/admin.html) e
     ainda nao importados. Com --todas, inclui os que ainda nao passaram pela triagem;
     os descartados nunca sao baixados
  2. Baixa cada foto do bucket privado para dataset/entrada_publico/fotos/
  3. Separa em duplicatas/ as que ja existem no pool (mesmo dHash do formatar_imagens.py)
  4. Registra os metadados (sinais marcados, regiao, bairro, data) em
     dataset/entrada_publico/envios_publico.csv
  5. Marca o envio como importado no Supabase (nao baixa de novo)
  6. Opcional (--pre-anotar): roda o modelo atual e grava sugestoes de caixas em
     dataset/entrada_publico/pre_anotacoes/, no formato que o makesense.ai importa.
     Ficam FORA de fotos/ de proposito: o formatar_imagens.py trata qualquer .txt
     ao lado da imagem como label definitiva.
  7. Opcional (--limpar): apaga do bucket as fotos ja baixadas (o plano gratuito
     do Supabase tem 1 GB)

Credenciais (NUNCA versione): variaveis de ambiente ou arquivo .env na raiz
  SUPABASE_URL=https://xxxx.supabase.co
  SUPABASE_SECRET_KEY=sb_secret_...   (ou a chave legada service_role)

Uso:
  python scripts/importar_envios.py --listar          (so mostra o que ha pendente)
  python scripts/importar_envios.py
  python scripts/importar_envios.py --pre-anotar --limpar
  python scripts/importar_envios.py --remover A1B2C3D4              (so mostra o que seria apagado)
  python scripts/importar_envios.py --remover A1B2C3D4 --confirmar  (apaga de verdade)

Depois da importacao:
  1. Triagem: apague de fotos/ o que nao servir (sem sinal, pessoas, placas, borrada)
  2. Anote no makesense.ai (opcional: importe as pre-anotacoes como ponto de partida)
     e exporte as labels YOLO para dentro de fotos/, com o mesmo nome da imagem
  3. python scripts/formatar_imagens.py dataset/entrada_publico/fotos --mover
"""

import os, re, sys, csv, json, argparse, shutil
import urllib.request, urllib.error, urllib.parse
from datetime import datetime, timezone
from pathlib import Path
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
sys.path.insert(0, str(Path(__file__).resolve().parent))
from config import ROOT, IMAGES_DIR, LABELS_DIR, CLASSES, MODEL_PATH
from formatar_imagens import _carregar_mapeamento_existente, _dhash, _hashes_existentes, _duplicata, _abrir_e_orientar, LIMIAR_DHASH

BUCKET   = 'envios'
TABELA   = 'envios'
DESTINO  = ROOT / 'dataset' / 'entrada_publico'
CAMPOS_CSV = ['nome_local', 'id', 'lote', 'codigo_envio', 'criado_em', 'sinais', 'zona',
              'bairro', 'largura', 'altura', 'versao_termo', 'importado_em', 'obs']


# ---------------------------------------------------------------- credenciais

def _carregar_env() -> None:
    env = ROOT / '.env'
    if not env.exists():
        return
    for linha in env.read_text(encoding='utf-8').splitlines():
        linha = linha.strip()
        if linha and not linha.startswith('#') and '=' in linha:
            k, v = linha.split('=', 1)
            os.environ.setdefault(k.strip(), v.strip().strip('"\''))


def _credenciais() -> tuple[str, str]:
    _carregar_env()
    url = os.environ.get('SUPABASE_URL', '').strip().rstrip('/')
    for sufixo in ('/rest/v1', '/storage/v1'):   # aceita a URL copiada com o caminho da API
        url = url.removesuffix(sufixo)
    chave = os.environ.get('SUPABASE_SECRET_KEY') or os.environ.get('SUPABASE_SERVICE_ROLE_KEY', '')
    if not url or not chave:
        print("ERRO: defina SUPABASE_URL e SUPABASE_SECRET_KEY (variaveis de ambiente ou .env na raiz).")
        print("      A chave secreta fica em Supabase -> Project Settings -> API Keys.")
        sys.exit(1)
    return url, chave


# ---------------------------------------------------------------- HTTP

class Supabase:
    def __init__(self, url: str, chave: str):
        self.url = url
        self.base = {'apikey': chave, 'User-Agent': 'clapr-importador/1.0'}
        if chave.startswith('eyJ'):          # chave legada (JWT)
            self.base['Authorization'] = f'Bearer {chave}'

    def _req(self, metodo: str, caminho: str, corpo: bytes | None = None,
             cab: dict | None = None) -> bytes:
        req = urllib.request.Request(f'{self.url}{caminho}', data=corpo, method=metodo,
                                     headers={**self.base, **(cab or {})})
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            detalhe = e.read().decode('utf-8', 'replace')[:300]
            raise RuntimeError(f'{metodo} {caminho} -> HTTP {e.code}: {detalhe}') from None
        except urllib.error.URLError as e:
            raise RuntimeError(f'sem conexao com {self.url}: {e.reason}') from None

    def pendentes(self, triagem: tuple[str, ...]) -> list[dict]:
        q = urllib.parse.urlencode({'select': '*', 'importado_em': 'is.null',
                                    'triagem': f"in.({','.join(triagem)})",
                                    'order': 'criado_em.asc', 'limit': '1000'})
        try:
            return json.loads(self._req('GET', f'/rest/v1/{TABELA}?{q}'))
        except RuntimeError as ex:
            if '42703' in str(ex):   # coluna inexistente
                raise RuntimeError('o banco esta desatualizado; rode supabase/setup.sql '
                                   'de novo no SQL Editor do Supabase') from None
            raise

    def do_codigo(self, codigo: str) -> list[dict]:
        # o codigo sao os 8 primeiros digitos do lote (uuid): busca pela faixa correspondente
        c = codigo.lower()
        q = urllib.parse.urlencode([('select', '*'),
                                    ('lote', f'gte.{c}-0000-0000-0000-000000000000'),
                                    ('lote', f'lte.{c}-ffff-ffff-ffff-ffffffffffff')])
        return json.loads(self._req('GET', f'/rest/v1/{TABELA}?{q}'))

    def apagar_registro(self, id_: str) -> None:
        self._req('DELETE', f'/rest/v1/{TABELA}?id=eq.{id_}', cab={'Prefer': 'return=minimal'})

    def baixar(self, arquivo: str) -> bytes:
        return self._req('GET', f'/storage/v1/object/authenticated/{BUCKET}/{urllib.parse.quote(arquivo)}')

    def marcar_importado(self, id_: str, quando: str) -> None:
        self._req('PATCH', f'/rest/v1/{TABELA}?id=eq.{id_}',
                  json.dumps({'importado_em': quando}).encode(),
                  {'Content-Type': 'application/json', 'Prefer': 'return=minimal'})

    def apagar(self, arquivo: str) -> None:
        self._req('DELETE', f'/storage/v1/object/{BUCKET}/{urllib.parse.quote(arquivo)}')


# ---------------------------------------------------------------- CSV

def _registrar(linhas: list[dict]) -> Path:
    csv_path = DESTINO / 'envios_publico.csv'
    novo = not csv_path.exists()
    with open(csv_path, 'a', newline='', encoding='utf-8') as f:
        w = csv.DictWriter(f, fieldnames=CAMPOS_CSV)
        if novo:
            w.writeheader()
        w.writerows(linhas)
    return csv_path


def _texto_seguro(s: str | None) -> str:
    """Texto digitado pelo publico: tira caracteres de controle e impede que o Excel
    execute como formula um valor iniciado por = + - @."""
    s = ''.join(c for c in (s or '') if c.isprintable()).strip()
    return f"'{s}" if s[:1] in ('=', '+', '-', '@') else s


def _tirar_localizacao(arquivo: Path, img: Image.Image) -> bool:
    """A pagina ja apaga o GPS no navegador, mas quem envia direto pela API pode burla-la."""
    with Image.open(arquivo) as im:
        tem = bool(im.getexif().get_ifd(0x8825)) or 'xmp' in im.info
    if tem:   # regrava so os pixels, ja orientados
        Image.frombytes(img.mode, img.size, img.tobytes()).save(arquivo, 'JPEG', quality=95)
    return tem


def _nome_local(id_: str) -> str:
    return f"pub_{id_.replace('-', '')[:12]}.jpg"


# ---------------------------------------------------------------- remocao a pedido (LGPD)

def remover(codigo: str, confirmar: bool) -> None:
    codigo = codigo.strip().upper()
    if not re.fullmatch(r'[0-9A-F]{8}', codigo):
        print("ERRO: o codigo do envio tem 8 caracteres, de 0 a 9 e de A a F (ex.: 7DDA4C98).")
        sys.exit(1)

    sb = Supabase(*_credenciais())
    try:
        remotos = sb.do_codigo(codigo)
    except RuntimeError as ex:
        print(f"ERRO ao consultar os envios: {ex}")
        sys.exit(1)

    csv_path = DESTINO / 'envios_publico.csv'
    linhas = []
    if csv_path.exists():
        with open(csv_path, newline='', encoding='utf-8') as f:
            linhas = list(csv.DictReader(f))
    do_lote = [l for l in linhas if l['codigo_envio'] == codigo]

    ids = sorted({e['id'] for e in remotos} | {l['id'] for l in do_lote})
    if not ids:
        print(f"Nenhum envio com o codigo {codigo}.")
        return

    nomes = {_nome_local(i) for i in ids}
    locais = []
    for nome in sorted(nomes):
        txt = Path(nome).with_suffix('.txt').name
        locais += [p for p in (DESTINO / 'fotos' / nome, DESTINO / 'fotos' / txt,
                               DESTINO / 'duplicatas' / nome, DESTINO / 'pre_anotacoes' / txt)
                   if p.exists()]
    # numa DUPLICATA, nome_novo e a foto que ja existia no pool, e nao a desta pessoa
    no_pool = sorted({m['nome_novo'] for m in _carregar_mapeamento_existente()
                      if m['nome_anterior'] in nomes and not m['obs'].startswith('DUPLICATA')})

    print(f"Envio {codigo}: {len(ids)} foto(s)")
    print(f"  no Supabase        : {len(remotos)}")
    print(f"  arquivos importados: {len(locais)}")
    for p in locais:
        print(f"    {p.relative_to(ROOT)}")

    if not confirmar:
        print("\nNada foi apagado. Para apagar, repita o comando com --confirmar.")
    else:
        erros = presos = 0
        for e in remotos:
            try:
                try:
                    sb.apagar(e['arquivo'])
                except RuntimeError as ex:
                    if not re.search(r'HTTP 404|"statusCode":\s*"?404', str(ex)):   # ja apagada com --limpar
                        raise
                sb.apagar_registro(e['id'])
            except RuntimeError as ex:
                print(f"  ERRO {e['id'][:8]}: {ex}")
                erros += 1
        for p in locais:
            try:
                p.unlink()
            except OSError as ex:   # no Windows, foto aberta em outro programa
                print(f"  ERRO {p.name}: {ex.strerror}")
                presos += 1
        if do_lote and not (erros or presos):
            hoje = datetime.now().strftime('%Y-%m-%d')
            for l in do_lote:
                l.update(zona='', bairro='', obs=f'removido a pedido em {hoje}')
            tmp = csv_path.with_suffix('.tmp')
            with open(tmp, 'w', newline='', encoding='utf-8') as f:
                w = csv.DictWriter(f, fieldnames=CAMPOS_CSV)
                w.writeheader()
                w.writerows(linhas)
            tmp.replace(csv_path)
        print(f"\nApagadas do Supabase: {len(remotos) - erros}   Arquivos locais apagados: {len(locais) - presos}")
        if erros or presos:
            print("A remocao ficou incompleta. Feche as fotos abertas, se houver, e rode o comando de novo.")

    if no_pool:
        print("\nATENCAO: estas fotos ja entraram no dataset e NAO sao apagadas por este script.")
        print("Confira cada uma e apague a imagem e a label de todas as pastas abaixo:")
        for nome in no_pool:
            stem = Path(nome).stem
            achados = sorted(IMAGES_DIR.glob(f'*/{stem}.jpg')) + sorted(LABELS_DIR.glob(f'*/{stem}.txt'))
            print(f"  {nome}: " + (', '.join(str(p.relative_to(ROOT)) for p in achados) or 'nao encontrada'))
        print("Se ja foram publicadas, continuam no historico do git e em copias do dataset.")

    if confirmar and (erros or presos):
        sys.exit(1)


# ---------------------------------------------------------------- pre-anotacao

def _pre_anotar(imagens: list[Path], conf: float) -> None:
    if not imagens:
        return
    if not MODEL_PATH.exists():
        print(f"AVISO: modelo nao encontrado em {MODEL_PATH}; pre-anotacao ignorada.")
        return
    try:
        from ultralytics import YOLO
    except ImportError:
        print("AVISO: ultralytics nao instalado neste ambiente; pre-anotacao ignorada.")
        return

    pasta = DESTINO / 'pre_anotacoes'
    pasta.mkdir(parents=True, exist_ok=True)
    # makesense.ai: "Import Annotations" -> YOLO pede labels.txt com as classes na ordem
    (pasta / 'labels.txt').write_text('\n'.join(CLASSES) + '\n', encoding='utf-8')

    modelo = YOLO(str(MODEL_PATH))
    print(f"\nPre-anotando {len(imagens)} imagem(ns) com {MODEL_PATH.name} (conf >= {conf})...")
    for img in imagens:
        r = modelo(str(img), conf=conf, verbose=False)[0]
        linhas = [f"{int(c)} {x:.6f} {y:.6f} {w:.6f} {h:.6f}"
                  for c, (x, y, w, h) in zip(r.boxes.cls.tolist(), r.boxes.xywhn.tolist())]
        (pasta / f'{img.stem}.txt').write_text('\n'.join(linhas) + ('\n' if linhas else ''), encoding='utf-8')
        print(f"  {img.name}: {len(linhas)} caixa(s)")
    print("  Lembrete: sao SUGESTOES do modelo (mAP50 baixo). Revise tudo antes de usar como label.")


# ---------------------------------------------------------------- principal

def importar(listar: bool, limpar: bool, pre_anotar: bool, conf: float, limiar: int,
             todas: bool = False) -> None:
    sb = Supabase(*_credenciais())
    try:
        envios = sb.pendentes(('pendente', 'aprovada'))
    except RuntimeError as ex:
        print(f"ERRO ao consultar os envios: {ex}")
        sys.exit(1)
    aprovados = [e for e in envios if e['triagem'] == 'aprovada']
    print(f"Fotos a importar: {len(aprovados)} aprovada(s), "
          f"{len(envios) - len(aprovados)} aguardando triagem")

    if listar:
        for e in envios:
            print(f"  {e['criado_em'][:16]}  lote {e['lote'][:8].upper()}  {e['triagem']:<9} "
                  f"{','.join(e['sinais']) or '-':<35} {e.get('zona') or '-':<8} {_texto_seguro(e.get('bairro'))}")
        return

    if not todas:
        envios = aprovados
    if not envios:
        print("Nada para importar. Aprove as fotos em admin.html ou use --todas.")
        return

    pasta_fotos = DESTINO / 'fotos'
    pasta_dup = DESTINO / 'duplicatas'
    pasta_fotos.mkdir(parents=True, exist_ok=True)

    print("Calculando hashes do pool e das fotos ja importadas...")
    hashes = _hashes_existentes(IMAGES_DIR / 'all')
    hashes.update(_hashes_existentes(pasta_fotos))
    print(f"  {len(hashes)} imagens de referencia\n")

    registros, novas = [], []
    ok = dup = erros = 0
    for e in envios:
        nome = _nome_local(e['id'])
        destino = pasta_fotos / nome
        try:
            dados = sb.baixar(e['arquivo'])
            tmp = DESTINO / f'.{nome}.tmp'
            tmp.write_bytes(dados)
            with Image.open(tmp) as im:
                im.verify()
            img = _abrir_e_orientar(tmp)
            if img is None:
                raise RuntimeError('imagem ilegivel')
            h = _dhash(img)
            _tirar_localizacao(tmp, img)

            igual = _duplicata(tmp, h, hashes, limiar)
            if igual is not None:
                pasta_dup.mkdir(exist_ok=True)
                destino = pasta_dup / nome
                obs = f'duplicata de {igual[0].name} (dist {igual[1]})'
                dup += 1
            else:
                obs = ''
                ok += 1
                novas.append(destino)
            shutil.move(tmp, destino)
            hashes[destino.resolve()] = h

            quando = datetime.now(timezone.utc).isoformat(timespec='seconds')
            sb.marcar_importado(e['id'], quando)
            if limpar:
                sb.apagar(e['arquivo'])
        except Exception as ex:
            print(f"  ERRO {e['id'][:8]}: {ex}")
            (DESTINO / f'.{nome}.tmp').unlink(missing_ok=True)
            erros += 1
            continue

        registros.append({
            'nome_local': str(destino.relative_to(DESTINO)).replace('\\', '/'),
            'id': e['id'], 'lote': e['lote'], 'codigo_envio': e['lote'][:8].upper(),
            'criado_em': e['criado_em'], 'sinais': ';'.join(e['sinais']),
            'zona': e.get('zona') or '', 'bairro': _texto_seguro(e.get('bairro')),
            'largura': e.get('largura') or '', 'altura': e.get('altura') or '',
            'versao_termo': e['versao_termo'], 'importado_em': quando,
            'obs': '; '.join(filter(None, [obs, _texto_seguro(e.get('obs_triagem'))])),
        })
        print(f"  {'DUP ' if obs else 'OK  '} {nome}  {';'.join(e['sinais']) or '-'}  {obs}")

    if registros:
        csv_path = _registrar(registros)
        print(f"\nMetadados: {csv_path}")
    if pre_anotar:
        _pre_anotar(novas, conf)

    print(f"\n{'='*50}")
    print(f"Novas      : {ok}  -> {pasta_fotos}")
    print(f"Duplicatas : {dup}" + (f"  -> {pasta_dup}" if dup else ''))
    print(f"Erros      : {erros}" + ('  (continuam pendentes; rode de novo)' if erros else ''))
    if ok:
        print("\nProximos passos: triagem em fotos/, anotacao no makesense.ai, depois")
        print("  python scripts/formatar_imagens.py dataset/entrada_publico/fotos --mover")


if __name__ == '__main__':
    p = argparse.ArgumentParser(description='Importa as fotos enviadas pelo publico no portal.')
    p.add_argument('--listar', action='store_true', help='So lista os envios pendentes, sem baixar')
    p.add_argument('--todas', action='store_true',
                   help='Importa tambem as fotos que ainda nao passaram pela triagem')
    p.add_argument('--limpar', action='store_true', help='Apaga do Supabase as fotos ja baixadas')
    p.add_argument('--pre-anotar', action='store_true', help='Gera sugestoes de caixas com o modelo atual')
    p.add_argument('--conf', type=float, default=0.25, help='Confianca minima da pre-anotacao (padrao 0.25)')
    p.add_argument('--limiar', type=int, default=LIMIAR_DHASH,
                   help=f'Distancia maxima do dHash para considerar duplicata (padrao {LIMIAR_DHASH})')
    p.add_argument('--remover', metavar='CODIGO',
                   help='Remove um envio a pedido da pessoa (sem --confirmar, so mostra o que seria apagado)')
    p.add_argument('--confirmar', action='store_true', help='Com --remover: apaga de verdade')
    a = p.parse_args()
    if a.confirmar and not a.remover:
        p.error('--confirmar so vale junto com --remover CODIGO')
    if a.remover:
        remover(a.remover, a.confirmar)
        sys.exit(0)
    importar(a.listar, a.limpar, a.pre_anotar, a.conf, a.limiar, a.todas)
