# CongelaFit Premium

App web (PWA) para organizar marmitas congeladas: **Meu Freezer** com validade, **Planner** da semana, **Lista de compras** automática e **506 receitas** (396 low carb, 19 de café da manhã para congelar, 30 de almoço para congelar, 16 lanches para congelar, 22 lanches para levar no trabalho, 18 doces saudáveis e 5 marinadas rápidas) com foto, calorias e modo de preparo. Pode ser instalado na tela inicial do celular. Precisa de internet para entrar: o login e o catálogo de receitas vêm do servidor (se a conexão cair, o app avisa e tenta de novo, sem deslogar).

Site: [www.congelafit.com.br](https://www.congelafit.com.br)

## O que tem

| Tela | O que faz |
| --- | --- |
| **Início** | Painel do dia: o que consumir primeiro no freezer, cardápio de hoje, itens que faltam comprar e sugestões de receitas. |
| **Receitas** | As 506 receitas em 25 categorias (inclui **Café da Manhã para Congelar**, **Almoço para Congelar**, **Molhos, Marinadas e Temperos para Congelar**, **Lanches para Congelar**, **Lanches para Levar no Trabalho**, **Marinadas Rápidas e Saudáveis** e **Doces Saudáveis e Funcionais**, com validade, congelamento e reaquecimento próprios de cada receita), busca, favoritas, ajuste de porções (½×, 2×, 3×), tela sempre acesa. Cada receita tem os botões **Congelar**, **Planejar** e **Lista de compras**, além de um cartão com o prazo de congelamento. |
| **Meu Freezer** | Registro do que foi congelado, validade calculada por categoria (ajustável), ordem PEPS (o que vence primeiro sai primeiro), alertas de "consumir logo" e "passou do prazo", botões "Comi 1" e "+1", compartilhar lista e **etiqueta imprimível** (2 por linha na A4). |
| **Planner** | Semana de segunda a domingo com café, almoço, lanche e jantar. **Montar cardápio** sugere receitas (equilibrado, leve ou rápido), sem repetir na semana e priorizando as favoritas, preenchendo só as refeições vazias. Calorias estimadas por dia e compartilhamento. |
| **Compras** | Soma os ingredientes das receitas (só entre unidades iguais), agrupa por seção do mercado, aceita itens digitados e marca o que já foi comprado. |
| **Guias** | Congelar com segurança, descongelar e reaquecer, validade por categoria (com fontes), embalagens e porcionamento, rotina de marmitas da semana e o que não vai bem no freezer. |
| **Mais** | Favoritas, busca, **backup** (salvar, restaurar e apagar dados) e sobre o app. |

## Contas e dados

- **Login e acesso** pela compra na Kiwify (e-mail + senha enviada por e-mail), com painel de **Admin** (membros, e-mails, Kiwify, ativação e IA).
- Freezer, planner, favoritas, lista de compras e preferências ficam **no aparelho** (`localStorage`) e numa **cópia na conta** do membro, no servidor (`/api/user/data`, banco `user-app-data.sqlite`). Quem entra em outro celular com a mesma conta recupera tudo. **Mais → Backup** continua servindo para salvar e restaurar um arquivo.
- Tudo que o servidor grava (usuários, fila de e-mails, configurações do Admin, chave de IA criptografada, imagens enviadas) fica numa **pasta de dados**. Veja "Publicar" abaixo: ela precisa ser **permanente**.

## Marmitas, ativação e e-mails (dez/2026)

Vale para **todos os perfis** (admin e membros); só o painel de e-mails e a métrica de ativação ficam no Admin.

- **Marmitas da semana** (`src/lib/marmitas.ts`, `MarmitasSheet.tsx`): a pessoa escolhe 1 a 5 pratos que congelam bem, o app repete cada um pelos almoços e jantares, calcula **quantas vezes cozinhar** (`batchesFor`, com "quantas pessoas comem", padrão 2) e manda **uma lista de compras só**. "Montar cardápio" tem a caixa "Só receitas que congelam bem" (ligada por padrão).
- **Primeiro acesso guiado** (`/comecar`, `Start.tsx`) e card "Comece por aqui" na Home até a primeira semana existir. O Admin mostra a **ativação**: quem montou a primeira semana e quantos em até 7 dias (`server/activation.ts`).
- **Home enxuta**: um "Agora" com a ação que mais ajuda, **Sua semana** (cardápio, compras e freezer), sequência de semanas e 4 conquistas, tudo calculado em `src/lib/progress.ts` a partir dos dados que a pessoa já guarda.
- **Lista de compras**: abobrinha, alface, parmesão, frango/peito/filé e "legumes" que apareciam duplicados viram uma linha (`ALIASES` em `shopping.ts`); coxa, sobrecoxa e frango moído continuam separados.
- **Estabilidade**: tela de erro por rota (`ErrorBoundary`), aviso de "sem internet", sincronização ao voltar a conexão e tela "Sem conexão" na abertura (não vira login). Servidor com compressão e logo leve.
- **Fila de e-mails** (Admin → Kiwify/E-mail): até **90 por dia** (padrão; teto 500), janela 8h–20h, espalhado, com pausa, 3 tentativas e cota por dia de Brasília (`server/emailQueue.ts`). **Ativação automática** (dia 1, 3 e 6) vem **desligada**; só liga no painel. Os e-mails de aviso e ativação têm **link de descadastro** assinado (`server/unsubscribe.ts`, rota pública `/email/descadastrar`) e cabeçalho `List-Unsubscribe`. Sem Resend/SMTP configurado a fila fica parada e nada é enviado.
- Variáveis: `EMAIL_QUEUE_DISABLED=true` desliga o ciclo de envio (útil em testes).

## Assistente "Pergunte ao CongelaFit" e IA configurável (dez/2026)

Vale para **todos os perfis**: assim que o Admin liga e configura uma IA, membros e admin veem o atalho **Perguntar** na Home e o item no menu **Mais** (`/assistente`). Desligado, ninguém vê nada.

- **Admin → Inteligência artificial**: liga/desliga o assistente, escolhe a IA (**Gemini, OpenAI, Anthropic** ou qualquer **compatível com OpenAI**: OpenRouter, Groq, DeepSeek…), cola a chave, define o modelo, limites por dia e tem o botão **Testar conexão**. Os nomes de modelo mudam com o tempo, então o modelo é um campo editável (Gemini vem com `gemini-3.5-flash-lite` como sugestão).
- **A chave fica só no servidor**, criptografada (mesmo mecanismo do segredo da Kiwify/Resend). A tela só recebe "tem chave" e os 4 últimos caracteres; a chave vai ao provedor em cabeçalho, nunca no endereço. Também pode vir de variável de ambiente (`GEMINI_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `AI_COMPATIBLE_API_KEY`), que tem prioridade.
- **Controle de custo**: perguntas por pessoa por dia (padrão 20) e total por dia (padrão 500), contadas pelo dia de Brasília. Se a IA falhar, a pergunta é devolvida ao limite. Mais um limite de 8 perguntas por minuto por pessoa.
- **Privacidade**: o aparelho monta um resumo curto (freezer, cardápio da semana e receitas citadas na pergunta: nome, kcal e como congelar, **sem o passo a passo**) e envia junto da pergunta. E-mail e dados da conta não vão. O servidor **não guarda perguntas nem respostas**, só o contador do dia. No plano gratuito do Gemini o Google pode usar o conteúdo para melhorar produtos; para uso com clientes, ative o faturamento no AI Studio.
- Endereço da IA "compatível" aceita só `https://` de site público (sem localhost, IP ou rede interna), porque quem chama é o servidor.
- Código: `server/ai.ts` (provedores, chave, cota), `server/assistant.ts` (regras da conversa e instruções da IA), rotas `GET/PUT /api/admin/ai`, `POST /api/admin/ai/test`, `GET /api/assistant/status`, `POST /api/assistant/ask`; no app `src/lib/assistantContext.ts`, `src/screens/Assistant.tsx` e `src/screens/AdminAi.tsx`.

## Validade no freezer: estimativas a validar

Os prazos são de **qualidade** (sabor e textura) a −18 °C, não de segurança. Para cada categoria foi usado o **menor limite superior** entre as tabelas do USDA FSIS, do FoodSafety.gov e de extensões universitárias, ou seja, de propósito conservador. Exceções por nome de receita (maionese, vinagrete, pesto, patês…) estão em `src/lib/freezer.ts`. **São estimativas a validar com a nutricionista**; cada item do freezer permite ajustar o prazo. As fontes estão listadas em **Guias → Validade no freezer**.

## Rodar localmente

Requer Node 22+.

```bash
npm install
npm run dev        # servidor de desenvolvimento
npm test           # testes (vitest)
npm run build      # confere os tipos e gera dist/
npm run preview    # serve o dist/ para conferir o PWA e o modo offline
npm start          # servidor de produção: serve o dist/ e a API (rode o build antes)
```

## Publicar (servidor Node + pasta permanente)

O app é um **servidor Node** (`server.ts`): login, catálogo, Admin, fila de e-mails e IA ficam na API (`/api/...`, mesma origem do site). Ele precisa de uma hospedagem que rode Node, não de hospedagem só de arquivos.

1. `npm ci && npm run build`, depois `npm start`. Porta em `PORT` (padrão 3000).
2. Primeiro administrador: `ADMIN_EMAIL` e `ADMIN_PASSWORD`. O resto (Kiwify, Resend/SMTP, endereço público do app, IA e chaves) se configura no **Admin**.
3. **Pasta permanente de dados.** O servidor grava em `.congelafit-data`, dentro da pasta onde roda (em container padrão, `/app/.congelafit-data`): `db.json`, `session.key`, `user-app-data.sqlite` e `uploads/`. Em hospedagens que trocam o container a cada deploy, **defina essa pasta como permanente** (campo "Pasta permanente / Volume" do painel, ou o comando `set_data_dir`) apontando para o mesmo caminho. Sem isso o deploy apagaria os usuários e as configurações; algumas hospedagens bloqueiam o deploy com o aviso "o app no ar tem banco SQLite gravado dentro dele".
   - Para usar outro caminho, defina a variável **`DATA_DIR`** (ou `CONGELAFIT_DATA_DIR`) com ele.
   - Ao iniciar com a pasta nova **sem `db.json`**, o app copia os dados de `.congelafit-data` para ela, sem sobrescrever nada que já exista no destino.
   - O caminho que o servidor está usando aparece em **Admin → Kiwify → "Pasta permanente onde o app grava os dados"**, com o botão "Copiar caminho".

**GitHub Pages não serve para este app.** Ele só entrega arquivos estáticos e não roda a API, então o app abriria sem conseguir entrar. O fluxo `.github/workflows/deploy.yml` (publica no Pages) falha no passo de publicar enquanto o Pages não estiver ativado; o passo de testes e build dele continua valendo, e o resto pode ser ignorado ou desligado.

## Proteção do conteúdo e compartilhamento

- **Marca d'água** com o e-mail do membro sobre todas as telas (o administrador fica de fora). É a peça que torna um vazamento rastreável.
- **Bloqueios no navegador**: seleção, cópia (o que for copiado vira um aviso com o link da página de vendas), arrastar, menu de contexto, salvar página e impressão (o CSS esconde tudo no papel; só a etiqueta do freezer imprime). A tela é coberta quando o app vai para o segundo plano (celular) e ao apertar PrintScreen.
- **Limite honesto**: nenhum site consegue impedir o print do sistema nem a foto da tela por outro aparelho. Proteção forte exige o conteúdo fora do repositório e do pacote do app (servidor com login) e, no celular, um aplicativo nativo.
- **Único compartilhamento**: a Lista de compras, em texto + PDF com a logo e o QR code do site (`src/lib/shoppingPdf.ts`, `src/lib/share.ts`). A copy e os links com UTM ficam em `src/lib/invite.ts`.
- Código: `src/lib/protect.ts`, `src/components/Shield.tsx` e o bloco "proteção do conteúdo" em `src/styles.css`.

## Estrutura

```
src/
  data/recipes.json     449 receitas (fonte única), data/index.ts (busca e categorias)
  data/guides.ts        textos dos guias
  lib/                  regras de negócio, puras e testadas
    dates.ts            datas ISO (AAAA-MM-DD), semana começando na segunda
    freezer.ts          prazos por categoria, status, ordem PEPS
    shopping.ts         leitura dos ingredientes, soma por unidade, seções do mercado
    planner.ts          plano semanal e geração do cardápio (aleatório com semente)
    backup.ts           formato e validação do arquivo de backup
    store.ts            armazenamento local (prefixo cfc:) + hooks
  screens/              telas (Início, Receitas, Freezer, Planner, Compras, Guias…)
  components/           layout, ícones, janelas (Sheet), avisos rápidos, seletor de receitas
public/img/             fotos das receitas
```

Chaves salvas no navegador (prefixo `cfc:`): `fav`, `fz` (freezer), `plan`, `shop.rec`, `shop.man`, `shop.chk`, `ing:<id>`, `step:<id>`, `prefs`.

## Stack

React 19, React Router 7 (HashRouter), TypeScript estrito, Vite 8, vite-plugin-pwa (service worker com atualização automática e cache das fotos conforme são vistas) e Vitest. Fontes (Plus Jakarta Sans, Inter e Barlow Condensed) incluídas no projeto, sem depender de CDN.

## Aviso

Os valores nutricionais e os prazos de validade são estimativas e não substituem a orientação de um nutricionista.
