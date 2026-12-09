"""
Baixa as fotos enviadas pelo publico no portal (Supabase) para triagem.

O que faz:
  1. Lista os envios ainda nao importados (tabela public.envios)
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

Depois da importacao:
  1. Triagem: apague de fotos/ o que nao servir (sem sinal, pessoas, placas, borrada)
  2. Anote no makesense.ai (opcional: importe as pre-anotacoes como ponto de partida)
     e exporte as labels YOLO para dentro de fotos/, com o mesmo nome da imagem
  3. python scripts/formatar_imagens.py dataset/entrada_publico/fotos --mover
"""

import os, sys, csv, json, argparse, shutil
import urllib.request, urllib.error, urllib.parse
from datetime import datetime, timezone
from pathlib import Path
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
sys.path.insert(0, str(Path(__file__).resolve().parent))
from config import ROOT, IMAGES_DIR, CLASSES, MODEL_PATH
from formatar_imagens import _dhash, _hashes_existentes, _duplicata, _abrir_e_orientar, LIMIAR_DHASH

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

    def pendentes(self) -> list[dict]:
        q = urllib.parse.urlencode({'select': '*', 'importado_em': 'is.null',
                                    'order': 'criado_em.asc', 'limit': '1000'})
        return json.loads(self._req('GET', f'/rest/v1/{TABELA}?{q}'))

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

def importar(listar: bool, limpar: bool, pre_anotar: bool, conf: float, limiar: int) -> None:
    sb = Supabase(*_credenciais())
    try:
        envios = sb.pendentes()
    except RuntimeError as ex:
        print(f"ERRO ao consultar os envios: {ex}")
        sys.exit(1)
    print(f"Envios pendentes: {len(envios)}")
    if not envios:
        return

    if listar:
        for e in envios:
            print(f"  {e['criado_em'][:16]}  lote {e['lote'][:8].upper()}  "
                  f"{','.join(e['sinais']) or '-':<35} {e.get('zona') or '-':<8} {e.get('bairro') or ''}")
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
        nome = f"pub_{e['id'].replace('-', '')[:12]}.jpg"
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
            'zona': e.get('zona') or '', 'bairro': e.get('bairro') or '',
            'largura': e.get('largura') or '', 'altura': e.get('altura') or '',
            'versao_termo': e['versao_termo'], 'importado_em': quando, 'obs': obs,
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
    p.add_argument('--limpar', action='store_true', help='Apaga do Supabase as fotos ja baixadas')
    p.add_argument('--pre-anotar', action='store_true', help='Gera sugestoes de caixas com o modelo atual')
    p.add_argument('--conf', type=float, default=0.25, help='Confianca minima da pre-anotacao (padrao 0.25)')
    p.add_argument('--limiar', type=int, default=LIMIAR_DHASH,
                   help=f'Distancia maxima do dHash para considerar duplicata (padrao {LIMIAR_DHASH})')
    a = p.parse_args()
    importar(a.listar, a.limpar, a.pre_anotar, a.conf, a.limiar)
