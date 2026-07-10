# PedidoGo (V1)

Sistema SaaS genérico de automação de pedidos internos para lanchonetes e restaurantes de pequeno porte. Front-end estático (HTML/CSS/JS) integrado ao **Supabase** (Auth, Postgres, Realtime).

---

## 🚀 Funcionalidades Atuais do Sistema

O **PedidoGo** centraliza e otimiza toda a jornada de pedidos de ponta a ponta, oferecendo:

### 📱 Para o Cliente (Módulo Público)
*   **Cardápio Interativo**: Visualização dinâmica e rápida de produtos ativos, categorias e tamanhos (Inteira/Meia para porções e Grande/Junior para lanches) com ingredientes detalhados.
*   **Carrinho de Compras Autônomo**: Montagem fácil do carrinho, seleção de adicionais pagos (acréscimos) e observações de remoção por item.
*   **Autocompletar de CEP (ViaCEP)**: Busca de CEP em tempo real para preenchimento imediato de logradouro e bairro na finalização.
*   **Integração WhatsApp**: Disparo do resumo completo do pedido no padrão estruturado para o WhatsApp do estabelecimento comercial, registrando simultaneamente o pedido no Supabase.

### 💼 Para a Operação e Atendentes (Painel Interno)
*   **PDV Mobile-First**: Cadastro ultra-rápido de pedidos manuais pelo balcão ou telefone.
*   **Histórico de Clientes por Telefone**: Busca reativa em tempo real. Digitando o telefone do cliente, o sistema auto-completa o nome, endereço, CEP e última taxa de entrega.
*   **Taxa de Entrega Dinâmica**: Se um bairro não possuir taxa de entrega cadastrada, o atendente insere o valor manualmente na hora do pedido e o sistema o **salva permanentemente** para automatizar as próximas entregas.
*   **Impressão Térmica (ESC/POS)**: Geração instantânea de cupons em texto puro estruturado no padrão universal ESC/POS (adequado para impressoras térmicas de 58mm/80mm).

### 🍳 Para a Cozinha
*   **Painel da Cozinha Realtime**: Fila de pedidos atualizada instantaneamente via **Supabase Realtime** (WebSockets) sem necessidade de recarregar a página.
*   **Gestão de Fluxo**: Troca rápida de status do pedido em um clique (Pendente, Em Preparação, Pronto, Saiu para Entrega, Concluído ou Cancelado).

### ⚙️ Para a Administração e Donos (Configurações)
*   **Gestão de Menu**: CRUD completo de produtos, acréscimos adicionais pagos e ajuste fino de taxas por bairro.
*   **Segurança de Perfis**: Controle de cargos (`admin`, `atendente`, `funcionario`, `cliente`).
*   **Reivindicação de Conta**: Se um cliente físico do PDV decidir criar uma conta online, a plataforma migra todo o histórico de compras antigo vinculado ao telefone dele automaticamente para a nova conta.
*   **Mesclagem de Perfis**: Ferramenta administrativa para mesclar históricos de clientes duplicados ou unificar registros de balcão.

---

## 📂 Estrutura do Projeto

```
index.html      -> Interface completa (Tailwind CDN, Lucide Icons, Mobile-First)
app.js          -> Lógica central do sistema (Supabase, PDV, Cozinha realtime, WhatsApp, ESC/POS)
config.js       -> Configurações de API do Supabase e Whatsapp Destino
sql/schema.sql  -> Estrutura completa de banco de dados (tabelas, triggers, RLS, RPCs e seeds do cardápio)
logo.png        -> Logo da marca
```

---

## 🛠️ Como colocar para rodar

1. **Crie um projeto no [Supabase](https://supabase.com)**.
2. Abra o **SQL Editor** no painel do Supabase e execute todo o conteúdo de [sql/schema.sql](sql/schema.sql). Isso criará os ENUMs, as tabelas com índices otimizados, as políticas de segurança RLS, a função de criação automática de perfil e a publicação em tempo real para a tabela de pedidos.
3. Copie a **Project URL** e a **anon public key** em **Project Settings > API** e cole em [config.js](config.js):
   ```js
   window.PEDIDOGO_CONFIG = {
     SUPABASE_URL: "https://SEU_PROJETO.supabase.co",
     SUPABASE_ANON_KEY: "SUA_CHAVE_ANON_PUBLICA_AQUI",
     WHATSAPP_DESTINO: "5516999999999" // Número com DDI + DDD
   };
   ```
4. **Crie os usuários da sua equipe** em Authentication > Users (e-mail + senha). Cada nova conta criada inicia com a permissão `role = 'cliente'`. Para liberar acesso ao painel do PDV/Cozinha, altere a coluna `role` para `admin` ou `atendente` na tabela `profiles` (usando o SQL Editor ou Table Editor do Supabase).
5. Sirva os arquivos localmente ou faça o deploy em plataformas de hospedagem estática gratuita (como GitHub Pages, Vercel, Netlify).
