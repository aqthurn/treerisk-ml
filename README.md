# CLaP-R — sinais de risco em árvores urbanas

Dataset aberto de fotos de árvores urbanas de São Paulo, anotadas com caixas em
quatro classes, e o código para treinar um detector com elas (YOLO). O nome vem
das classes: **C**avidade, **L**evantamento de pavimento, **P**oda e **R**aiz exposta.

Projeto de pesquisa da Universidade Paulista (UNIP) e da Universidade São Judas
Tadeu (USJT).

- **Enviar fotos:** <https://aqthurn.github.io/treerisk-ml/> (português e inglês)
- **Situação (dez/2026):** 229 fotos anotadas, crescendo com os envios do público.

> **In English.** CLaP-R is an open dataset of urban tree photos from São Paulo,
> Brazil, annotated with bounding boxes for four signs (cavity, pavement uplift,
> pruning, exposed root), plus the code to train a YOLO detector on it. Code under
> MIT, images and labels under CC BY 4.0. Anyone can contribute photos through
> the [portal](https://aqthurn.github.io/treerisk-ml/?lang=en).

O detector é uma ferramenta de pesquisa: não substitui a avaliação de um
profissional habilitado.

## Equipe

Arthur Nascimento Nabas de Oliveira, Bruno Galvani Thezolin, Brunno Nepomuceno,
Danilo Maranha, Gustavo Milano de Souza, Igor de Souza Bueno, Mariana Lopes
Francisco e Sidny de Almeida Molina Pereira.

## Licenças

| o quê | licença |
|---|---|
| Código (`scripts/`, `portal/`, `notebooks/`, `supabase/`, `config.py`) | [MIT](LICENSE) |
| Fotos e anotações (`dataset/`, `mapeamento.csv`) | [CC BY 4.0](LICENSE-DATASET) |
| Fonte Barlow (`portal/fonts/`) | SIL Open Font License ([OFL-Barlow.txt](portal/fonts/OFL-Barlow.txt)) |

Para usar o dataset, cite a fonte, por exemplo: *CLaP-R Dataset, Universidade
Paulista (UNIP) e Universidade São Judas Tadeu (USJT), 2026,
https://github.com/aqthurn/treerisk-ml*.

**Origem das fotos.** Todas as fotos foram tiradas pela equipe ou enviadas pelo
portal, por quem as tirou, sob a licença CC BY 4.0. Fotos baixadas da internet não
entram no dataset, porque a licença delas é dos autores. Em dez/2026, 36 fotos
nessa situação foram retiradas (marcadas como `REMOVIDA` no `mapeamento.csv`).

**Metadados.** As fotos mantêm o EXIF original, inclusive a localização GPS e o
modelo do aparelho. Quem envia pelo portal autoriza isso de forma explícita.

**Ultralytics.** O treino usa a biblioteca Ultralytics YOLO, que é AGPL-3.0. Os
modelos treinados com ela seguem os termos da Ultralytics, e não a licença MIT
deste código.

---

# Manual de uso

Este manual explica como **rodar o pipeline** (preparar dados, treinar, testar)
usando Docker, e **onde colocar as imagens e labels**.

---

## 1. Pré-requisitos

- **Docker Desktop** instalado e **rodando** (o ícone da baleia precisa estar ativo
  na bandeja). Em Windows, precisa de WSL2 habilitado.
- A pasta do projeto (`treerisk-ml/`) na sua máquina.

> Você **não precisa** instalar Python, YOLO ou nada disso. Tudo já está dentro da
> imagem Docker. Só o Docker Desktop é necessário.

---

## 2. Estrutura de pastas (IMPORTANTE)

Todos os comandos são rodados **de dentro da pasta `treerisk-ml/`**. A estrutura é:

```
treerisk-ml/                  ← rode os comandos AQUI
├── dockerfile
├── config.py
├── requirements.txt
├── configs/
│   └── data.yaml             ← lista de classes (NÃO edite sem necessidade)
├── scripts/                  ← os scripts do pipeline
├── dataset/                  ← OS DADOS (imagens e labels)
│   ├── images/
│   │   ├── all/              ← TODAS as imagens vão AQUI
│   │   ├── treino/           ← gerado automaticamente (não mexer)
│   │   ├── validacao/        ← gerado automaticamente (não mexer)
│   │   └── teste/            ← gerado automaticamente (não mexer)
│   └── labels/
│       ├── all/              ← TODOS os labels (.txt) vão AQUI
│       ├── treino/           ← gerado automaticamente (não mexer)
│       ├── validacao/        ← gerado automaticamente (não mexer)
│       └── teste/            ← gerado automaticamente (não mexer)
├── modelos/                  ← onde o modelo treinado (.pt) é salvo
└── resultados/               ← onde ficam gráficos e métricas do treino
```

**Regra de ouro:** você só coloca arquivos em `dataset/images/all/` e
`dataset/labels/all/`. As pastas `treino/`, `validacao/` e `teste/` são
**geradas pelo script** — nunca coloque nada nelas na mão.

---

## 3. Onde e como colocar imagens e labels

### Imagens → `dataset/images/all/`
- **Só fotos tiradas pela equipe ou recebidas pelo portal.** Nada baixado da internet
  (Google Imagens, iNaturalist, bancos de imagem): o dataset é publicado como CC BY 4.0
  e essas fotos têm licença dos autores.
- Formato: **`.jpg`** (preferencial), `.jpeg` ou `.png`.
- **HEIC (iPhone) NÃO funciona direto** — precisa ser convertido para `.jpg` antes.
- Nome no padrão sequencial: `img_0001.jpg`, `img_0002.jpg`, … Continue a numeração
  a partir do último número que já existe (não repita nem reinicie).

### Labels → `dataset/labels/all/`
- Um arquivo **`.txt`** por imagem, com **o mesmo nome** da imagem.
  Ex: `img_0060.jpg` → `img_0060.txt`.
- Formato **YOLO**, uma linha por caixa:
  ```
  <classe> <x_centro> <y_centro> <largura> <altura>
  ```
  Todos os valores de 0 a 1 (normalizados). Exemplo:
  ```
  0 0.514609 0.708705 0.158398 0.155010
  ```
- Imagem sem defeito pode ter um `.txt` vazio (vira "imagem de fundo").

### ORDEM DAS CLASSES — SEGUIR A RISCA
Ao anotar (ex: no makesense.ai), a ordem das classes **TEM** que ser exatamente:

| índice | classe |
|---|---|
| 0 | cavidade |
| 1 | levantamento_pavimento |
| 2 | poda |
| 3 | raiz_exposta |

Se você anotar com a ordem trocada, os números saem errados e o modelo aprende
associação errada — **sem dar nenhum aviso**. Confira essa ordem antes de cada
sessão de anotação.

### Nome de imagem e label têm que casar
Toda imagem precisa do seu `.txt` de mesmo nome, e vice-versa. Imagem sem label é
ignorada; label sem imagem dá erro.

---

## 4. Baixar a imagem Docker (só na primeira vez)

```powershell
docker pull aqthurn/treerisk-ml:1.0
```

Isso baixa o ambiente pronto (Python + YOLO + scripts). Não precisa buildar nada.

---

## 5. Rodar o pipeline (na ordem)

> **Rode sempre de dentro da pasta `treerisk-ml/`** (a que contém `dataset/`).
> Confira com: `Test-Path .\dataset\images\all` — deve retornar `True`.

> **NÃO use o botão de "play" do Docker Desktop.** Ele roda o container **sem** o
> dataset e você verá `0 imagens`. O dataset precisa ser "montado" com `-v` (volume),
> e isso só é possível pela linha de comando abaixo.

### Passo 1 — Preparar os dados (dividir em treino/validação/teste)

```powershell
docker run --rm `
  -v ${PWD}\dataset:/app/dataset `
  aqthurn/treerisk-ml:1.0 python scripts/preparar_dados.py
```

Ele imprime a distribuição por classe. Confira que **nenhuma classe fica com 0 no
treino**. Rode este passo sempre que adicionar imagens/labels novos.

### Passo 2 — Treinar

```powershell
docker run --rm `
  -v ${PWD}\dataset:/app/dataset `
  -v ${PWD}\modelos:/app/modelos `
  -v ${PWD}\resultados:/app/resultados `
  aqthurn/treerisk-ml:1.0 python scripts/treinar_otimizado.py
```

O modelo treinado (`.pt`) aparece em `modelos/` e os gráficos/métricas em
`resultados/`. Em CPU o treino é **lento** (pode levar horas dependendo do número
de épocas).

### Treinar no Google Colab (GPU de graça)

Sem placa de vídeo, o caminho mais rápido é o Colab (cerca de 1 a 2 h numa T4).

1. No PC, depois do Passo 1: `python scripts/empacotar_colab.py`. Ele cria
   `dataset_colab.zip`, com as fotos reduzidas para 1600 px.
2. Suba o zip para a pasta **treerisk** do Google Drive (Meu Drive/treerisk/).
3. No Colab: **Arquivo → Fazer upload de notebook** → `notebooks/treinar_colab.ipynb`,
   escolha a GPU **T4** e clique em **Executar tudo**.

Os resultados ficam em `treerisk/resultados/<NOME>/` no Drive, época a época. Se o
Colab desconectar, rode **Executar tudo** de novo com o mesmo `NOME`: o treino
continua de onde parou. No final, copie o `best.pt` para `modelos/modelo_arvores.pt`.

### Passo 3 — Testar o modelo numa imagem

```powershell
docker run --rm `
  -v ${PWD}\dataset:/app/dataset `
  -v ${PWD}\modelos:/app/modelos `
  -v ${PWD}\resultados:/app/resultados `
  aqthurn/treerisk-ml:1.0 python scripts/testar_imagem.py
```

---

## 6. Sobre os volumes (`-v`) — por que são obrigatórios

A imagem Docker contém **só o código e o ambiente** — de propósito, **não** contém
o dataset. Por isso todo comando que usa dados precisa dos `-v`:

- `-v ${PWD}\dataset:/app/dataset` → deixa o container **ler** suas imagens/labels.
- `-v ${PWD}\modelos:/app/modelos` → salva o modelo treinado na sua máquina.
- `-v ${PWD}\resultados:/app/resultados` → salva gráficos e métricas na sua máquina.

**Sem os `-v`, o container não enxerga nada e o que ele gerar é perdido** quando ele
termina. No Linux/Mac, troque `${PWD}\dataset` por `$(pwd)/dataset`.

---

## 7. Problemas comuns

| Sintoma | Causa | Solução |
|---|---|---|
| `0 imagens` / `NENHUMA IMAGEM ENCONTRADA` | Rodou sem `-v` (ou pelo botão play) | Use o comando com `-v ${PWD}\dataset:/app/dataset` |
| `error during connect ... docker daemon` | Docker Desktop não está rodando | Abra o Docker Desktop e espere a baleia ficar ativa |
| Caminho de dataset vazio | Rodou da pasta errada | `cd` para `treerisk-ml/`; confira com `Test-Path .\dataset` |
| Label sem efeito / classe errada | Ordem de classes trocada na anotação | Reanote com a ordem da seção 3 (0=cavidade...) |
| Imagem HEIC não carrega | HEIC não é suportado | Converta para `.jpg` antes de colocar em `all/` |
| Modelo não encontrado no teste | Nome do `.pt` diferente do esperado | Aponte o script para o `.pt` real em `modelos/` |

---

## 8. Fluxo resumido para adicionar dados novos

1. Converta as fotos para `.jpg` e renomeie continuando a numeração (`img_00NN.jpg`).
2. Anote (respeitando a **ordem das classes** da seção 3) e gere os `.txt`.
3. Copie as imagens para `dataset/images/all/` e os labels para `dataset/labels/all/`.
4. Rode o **Passo 1** (`preparar_dados.py`) para re-dividir os splits.
5. Rode o **Passo 2** (`treinar_otimizado.py`) para treinar.

---

## 9. Classes do modelo (referência)

| índice | classe | descrição |
|---|---|---|
| 0 | cavidade | oco, buraco ou cavidade no tronco |
| 1 | levantamento_pavimento | calçada levantada/rachada por raiz |
| 2 | poda | marcas/necessidade de poda |
| 3 | raiz_exposta | raízes expostas ou superficiais |

---

## 10. Portal de envio de fotos pelo público

Página estática (`portal/`, publicada no GitHub Pages) onde qualquer pessoa envia
fotos de árvores. As fotos vão para um armazenamento **privado** no Supabase
(plano gratuito) e só a equipe as baixa, com `scripts/importar_envios.py`.

```
portal/                       ← o site (HTML/CSS/JS, sem build)
  config.js                   ← URL do Supabase + chave PUBLICÁVEL
  admin.html                  ← triagem dos envios (pede login)
supabase/setup.sql            ← bucket, tabela e regras de segurança
scripts/importar_envios.py    ← baixa os envios para triagem
.github/workflows/portal.yml  ← publica portal/ no GitHub Pages
scripts/verificar_portal.py   ← confere se o site e o banco respondem
.github/workflows/verificar-portal.yml  ← roda essa verificação todo dia
```

O navegador reduz cada foto (maior lado 2048 px) e a recodifica em JPEG antes de
enviar, já entregando JPG mesmo quando a foto veio de iPhone. Os blocos **EXIF e
XMP do original, incluindo o GPS**, são copiados para o JPEG novo (só a orientação
vira 1, porque os pixels já saem girados). Quem envia precisa marcar duas caixas
obrigatórias: o termo de uso e a autorização para enviar e publicar os metadados
(registradas juntas como `versao_termo = v2-2026-12`). O `importar_envios.py` e o
`formatar_imagens.py` também mantêm os metadados, então **as fotos entram no dataset
público com a localização**. Fotos que não são JPEG (PNG, HEIC aberto no Safari do
Mac) seguem sem metadados. O público só consegue **enviar**: não lê, não lista e
não apaga nada.

### Configuração (uma vez)

1. Crie um projeto em <https://supabase.com> (região São Paulo).
2. **SQL Editor** → cole `supabase/setup.sql` → **Run**.
3. **Project Settings → API Keys**: copie a *Project URL* e a chave **publicável**
   (`sb_publishable_...` ou `anon`) para `portal/config.js`. Preencha também `contato`.
   A página se recusa a funcionar se receber a chave secreta por engano.
4. Na raiz do projeto, crie um arquivo `.env` (já está no `.gitignore`):
   ```
   SUPABASE_URL=https://xxxx.supabase.co
   SUPABASE_SECRET_KEY=sb_secret_...
   ```
5. GitHub → **Settings → Pages → Source: GitHub Actions**. Faça push. O site sai em
   `https://aqthurn.github.io/treerisk-ml/` (o repositório precisa ser público).

Teste local: `python -m http.server 8000 -d portal` e abra <http://localhost:8000>.

### Administração

`https://aqthurn.github.io/treerisk-ml/admin.html` mostra as fotos recebidas para
aprovar, descartar, corrigir os sinais, anotar observações e apagar. O endereço é
público, mas o banco só responde a contas da tabela `admins`.

Para liberar uma pessoa:

1. Supabase → **Authentication → Users → Add user → Create new user**: e-mail, senha
   forte e **Auto Confirm User** marcado.
2. **SQL Editor**, trocando o e-mail:
   ```sql
   insert into public.admins (user_id)
   select id from auth.users where email = 'pessoa@exemplo.com';
   ```
3. Uma vez só: em **Authentication → Sign In / Providers**, desligue *Allow new users
   to sign up*. O portal não usa cadastro.

### Importar os envios

```powershell
python scripts/importar_envios.py --listar                # o que está pendente
python scripts/importar_envios.py --pre-anotar --limpar   # baixa as aprovadas, sugere caixas, libera espaço
python scripts/importar_envios.py --todas                 # inclui as que ainda não passaram pela triagem
```

Saída em `dataset/entrada_publico/` (fora do git):

| pasta/arquivo | conteúdo |
|---|---|
| `fotos/` | fotos novas, `pub_<id>.jpg` |
| `duplicatas/` | fotos que já existem no pool (mesmo dHash do `formatar_imagens.py`) |
| `pre_anotacoes/` | sugestões do modelo + `labels.txt` para importar no makesense.ai |
| `envios_publico.csv` | sinais marcados, região, bairro, data e código do envio |

Depois: faça a triagem em `fotos/`, anote (as pré-anotações são só **sugestões**)
e exporte as labels para dentro de `fotos/`. Por fim:
`python scripts/formatar_imagens.py dataset/entrada_publico/fotos --mover`.
O `mapeamento.csv` registra `pub_<id>` → `img_NNNN`, o que preserva a origem de
cada foto.

**Pedido de remoção (LGPD):** a pessoa informa o código de 8 letras mostrado ao
concluir o envio. O comando abaixo mostra o que existe desse envio; com `--confirmar`, apaga do
Supabase e de `dataset/entrada_publico/`. Fotos que já entraram no dataset são
apenas listadas, para você conferir e apagar à mão.

```powershell
python scripts/importar_envios.py --remover A1B2C3D4
python scripts/importar_envios.py --remover A1B2C3D4 --confirmar
```

**Limites contra spam:** 300 fotos por hora e 800 MB guardados, somando todos os
envios (função `envio_liberado` em `supabase/setup.sql`). Antes de uma ação com
muita gente, aumente o limite por hora e rode o arquivo de novo no SQL Editor.
