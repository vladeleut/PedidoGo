# PedidoGo (V1)

Sistema SaaS genérico de automação de pedidos internos para lanchonetes e
restaurantes de pequeno porte. Front-end estático (HTML/CSS/JS) + Supabase
(Auth, Postgres, Realtime).

## Estrutura

```
index.html      -> Interface completa (mobile-first, Tailwind CDN)
app.js          -> Toda a lógica (Supabase, PDV, Cozinha realtime, Config, cupom ESC/POS)
config.js       -> Credenciais do projeto Supabase (URL + anon key)
sql/schema.sql  -> Script completo do banco de dados (rodar no SQL Editor do Supabase)
```

## Como colocar para rodar

1. **Crie um projeto no [Supabase](https://supabase.com)**.
2. Abra **SQL Editor** no painel do Supabase e execute todo o conteúdo de
   [sql/schema.sql](sql/schema.sql). Isso cria os ENUMs, tabelas, índices,
   políticas de RLS, a função de trigger de perfil e habilita o Realtime na
   tabela `pedidos`.
3. Em **Project Settings > API**, copie a **Project URL** e a **anon public
   key** e cole em [config.js](config.js):
   ```js
   window.PEDIDOGO_CONFIG = {
     SUPABASE_URL: "https://SEU_PROJETO.supabase.co",
     SUPABASE_ANON_KEY: "SUA_CHAVE_ANON_PUBLICA_AQUI"
   };
   ```
4. **Crie os usuários de funcionário/gerente** em Authentication > Users no
   painel do Supabase (e-mail + senha). Um perfil em `profiles` é criado
   automaticamente com `role = 'cliente'` via trigger — depois, atualize a
   `role` manualmente para `admin` ou `atendente` direto na tabela `profiles`
   (SQL Editor ou Table Editor) para liberar o acesso ao Painel Interno.
5. Sirva os arquivos estáticos (qualquer servidor HTTP simples, ex.
   `npx serve`, GitHub Pages, Netlify, Vercel estático) — não é necessário
   backend próprio.

## Módulos

- **Cardápio**: leitura pública dos produtos ativos (sem necessidade de login).
  Cada produto exibe categoria, ingredientes e o(s) preço(s) cadastrado(s)
  (Grande e, quando existir, Junior).
- **Entrar**: login de funcionários via `supabase.auth.signInWithPassword`.
- **Painel Interno** (requer login com `role` admin/atendente):
  - **PDV**: busca de cliente por telefone, CEP → ViaCEP → taxa por bairro
    (com salvamento automático de taxas novas), seleção de tamanho
    (Grande/Junior) quando o produto tiver as duas opções, adicionais pagos
    e observações livres, finalização transacional do pedido e geração do
    cupom em texto ESC/POS.
  - **Cozinha**: lista de pedidos ativos atualizada em tempo real via
    Supabase Realtime, com troca de status.
  - **Configurações**: CRUD de produtos (categoria livre com sugestão via
    autocomplete, ingredientes, preço Grande obrigatório e Junior opcional),
    adicionais e taxas de bairro.

## Estrutura de `produtos`

O cardápio real (ver [sql/schema.sql](sql/schema.sql), seção 12) já vem
populado com os itens de `assets/data/menu.csv` e `assets/data/acrescimos.csv`:
categoria em texto livre (ex. "Lanches de Hambúrguer", "Bauru", "Hot Dog"),
`ingredientes` como texto livre exibido no cardápio, `preco_grande`
(obrigatório) e `preco_junior` (opcional — `null` para itens sem versão
Junior, como Hot Dog, Bauru e Bebidas).

