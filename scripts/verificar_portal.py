"""
Verifica se o portal de envio de fotos esta no ar. Nao envia nem altera nada.

Confere:
  1. a pagina publicada no GitHub Pages
  2. o armazenamento de fotos do Supabase
  3. o banco, com uma consulta de leitura pela mesma chave publica que o site usa

Termina com codigo 1 se algo falhar. O workflow .github/workflows/verificar-portal.yml
roda este script todo dia; quando ele falha, o GitHub avisa por e-mail.

Uso:
  python scripts/verificar_portal.py
"""

import re, sys, json, time
import urllib.request, urllib.error
from pathlib import Path

SITE       = 'https://aqthurn.github.io/treerisk-ml/'
CONFIG_JS  = Path(__file__).resolve().parent.parent / 'portal' / 'config.js'
TENTATIVAS = 3
ESPERA     = 20   # segundos entre tentativas


def _config(campo: str) -> str:
    m = re.search(rf"^\s*{campo}:\s*'([^']+)'", CONFIG_JS.read_text(encoding='utf-8'), re.M)
    if not m:
        print(f"ERRO: {campo} nao encontrado em {CONFIG_JS}")
        sys.exit(1)
    return m.group(1)


def _pedir(url: str, cab: dict | None = None, corpo: dict | None = None) -> str:
    dados = json.dumps(corpo).encode() if corpo is not None else None
    req = urllib.request.Request(url, data=dados,
                                 headers={'User-Agent': 'clapr-verificador/1.0', **(cab or {})})
    with urllib.request.urlopen(req, timeout=30) as r:
        return r.read().decode('utf-8', 'replace')


def _site() -> None:
    if 'id="form"' not in _pedir(SITE):
        raise RuntimeError('a pagina abriu, mas sem o formulario de envio')


def _armazenamento() -> None:
    _pedir(f"{_config('supabaseUrl')}/storage/v1/status")


def _banco() -> None:
    chave = _config('supabaseKey')
    cab = {'apikey': chave, 'Content-Type': 'application/json'}
    if chave.startswith('eyJ'):
        cab['Authorization'] = f'Bearer {chave}'
    # foto_enviada() so responde se a foto existe; com um nome inexistente, deve dar false
    r = _pedir(f"{_config('supabaseUrl')}/rest/v1/rpc/foto_enviada", cab,
               {'caminho': 'verificacao/inexistente.jpg'})
    if r.strip() != 'false':
        raise RuntimeError(f'resposta inesperada: {r[:200]}')


def _verificar(nome: str, teste) -> bool:
    for i in range(1, TENTATIVAS + 1):
        try:
            teste()
            print(f"OK     {nome}")
            return True
        except (urllib.error.URLError, RuntimeError, OSError) as e:
            print(f"FALHA  {nome} (tentativa {i}/{TENTATIVAS}): {e}")
            if i < TENTATIVAS:
                time.sleep(ESPERA)
    return False


if __name__ == '__main__':
    resultados = [_verificar('pagina', _site),
                  _verificar('armazenamento', _armazenamento),
                  _verificar('banco', _banco)]
    if not all(resultados):
        print("\nPortal com problema. Veja o painel do Supabase (projeto pausado?) e o GitHub Pages.")
        sys.exit(1)
    print("\nPortal no ar.")
