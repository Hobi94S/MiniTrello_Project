# Mini Trello

Aplicação Kanban em React, Vite e TypeScript, com API Hono, PostgreSQL, autenticação Neon, anexos privados e sincronização ao vivo. A configuração de infraestrutura está versionada em `neon.ts`; instalar ou compilar não provisiona recursos remotos.

## Requisitos

- Node.js 20.19+ ou 22.12+.
- Neon em região compatível com Functions, Object Storage e Realtime (`aws-us-east-1`, `aws-us-east-2`, `aws-eu-central-1` ou `aws-ap-southeast-1`).
- Realtime requer PostgreSQL 18.

## Executar

```sh
npm install
npm test
npm run build
```

Para executar conectado à branch Neon:

1. Configure `APP_ORIGINS` em `.env.local` e inclua as origens em `preview.realtime.allowedOrigins` no `neon.ts`. Revise `neon config plan` e aplique com `neon deploy --env .env.local`.
2. Execute `neon env pull` para obter as variáveis da branch, incluindo `NEON_REALTIME_SECRET`, `NEON_REALTIME_URL` e as credenciais `AWS_*`. Aplique novamente com `neon deploy --env .env.local` para enviar o segredo à Function como `REALTIME_SECRET`.
3. Revise e aplique o schema com `npm run db:migrate`; ele exige `DATABASE_URL_UNPOOLED` (conexão direta).
4. Configure `VITE_NEON_AUTH_URL`, `VITE_NEON_REALTIME_URL` e `VITE_NEON_API_URL` em `.env.local`. A URL da API é a base da Function `minitrello`, sem `/api/v1`.
5. Execute `neon dev` e `npm run dev`. Para desenvolvimento local, o frontend usa a URL da Function local apresentada pelo CLI.

Nunca exponha `DATABASE_URL`, `DATABASE_URL_UNPOOLED`, credenciais `AWS_*` ou `NEON_REALTIME_SECRET` em variáveis `VITE_*`. `.env.local` e `.neon` são arquivos locais ignorados pelo Git; `.env.example` contém apenas nomes de variáveis.

O schema Prisma está em `prisma/schema.prisma`; gere o client com `npm run db:generate` (também executado no build). `DATABASE_URL` é usada pela aplicação e `DATABASE_URL_UNPOOLED` pelo Prisma em operações de schema. As migrations SQL existentes continuam sendo aplicadas pelo runner `db:migrate` para preservar o histórico já implantado; não use `prisma db push` neste banco.

## Funcionalidades

- Cadastro, login, restauração de sessão e rotas protegidas pelo Neon Auth.
- Projetos com descrição, quadro Kanban, membros e importação do estado legado do navegador.
- Colunas e cartões persistidos no PostgreSQL e sincronizados entre clientes pelo Neon Realtime.
- Anexos privados de até 5 MB por URL assinada.
- Painel de detalhes de cartões, comentários, autoria, histórico de atividades e anexos.
- Responsável por cartão: qualquer membro do projeto pode atribuir uma tarefa a outro membro (ou a si mesmo). Ao remover um membro, as tarefas dele ficam sem responsável.
- Visão geral (`/inicio`) com todos os projetos do usuário e as tarefas atribuídas a ele, com link direto para o cartão no quadro.
- Criação rápida de tarefas pela página de projetos, com escolha de coluna e responsável.
- Comentários e histórico continuam armazenados no `localStorage` por compatibilidade; o estado legado também sincroniza entre abas da mesma origem.
- Temas claro/escuro, navegação responsiva, estados de carregamento/vazio e suporte a movimento reduzido.

### Importar dados locais

Após entrar, abra **Projetos**. Se este navegador tiver dados antigos na chave `mini-trello:state`, será oferecida a importação. Projetos, quadros, colunas e cartões são gravados em uma transação; anexos Base64 são enviados depois ao bucket privado. A operação pode ser repetida após falha e preserva os dados locais originais.

## Estrutura

- `backend/index.ts`: entrada da Function, configuração HTTP, autenticação e rotas de recursos que ainda serão migradas para módulos.
- `backend/infrastructure/database.ts`: pool compartilhado com Prisma Client e Neon Functions.
- `backend/modules/projects/`: rotas, validação, casos de uso e repositório Prisma de projetos.
- `backend/shared/http.ts`: parsing e validação comuns da API.
- `prisma/schema.prisma`: mapeamento Prisma das tabelas PostgreSQL.
- `backend/migrations/`: migrations relacionais.
- `backend/migrate.ts`: aplica migrations pendentes usando a conexão direta.
- `src/contexts/`: sessão, estado de detalhes e mutações remotas do quadro.
- `src/pages/`: autenticação, projetos, quadro e perfil.
- `src/lib/legacyImport.ts`: normalização do estado antigo do navegador.

O frontend usa `BrowserRouter`; em hospedagem estática, configure o fallback de rotas para `index.html`.
