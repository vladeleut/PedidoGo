# ESPECIFICAÇÃO DE ENGENHARIA DE SOFTWARE: PROJETO PEDIDOGO (V1)

Você atuará como Arquiteto de Software Sênior e Engenheiro Full-Stack Especialista em Supabase/PostgreSQL. 
Objetivo: Desenvolver do zero absoluto a Arquitetura de Banco de Dados e o Front-end Completo (Mobile-First) para a V1 do "PedidoGo", um sistema SaaS genérico de automação de pedidos internos para lanchonetes e restaurantes de pequeno porte. 

O sistema será hospedado de forma estática (HTML/CSS/JS sem servidor próprio) e delegará 100% da inteligência, autenticação e persistência de dados para o Supabase.

---

## 1. DIRETRIZES DE DESIGN E INTERFACE (MOBILE-FIRST)

O sistema deve ser construído focado estritamente na experiência mobile (atendentes operando de smartphones no balcão). O layout deve ser limpo, moderno, intuitivo e rápido, evitando excesso de telas e cliques.

*   **Estrutura de Arquivos Única:** Para facilitar o protótipo e deploy imediato, entregue uma estrutura limpa (pode ser um `index.html` robusto contendo CSS embutido ou estruturado, e o arquivo `app.js` concentrando as regras). Você pode usar bibliotecas via CDN (como TailwindCSS para estilização e Lucide Icons para os ícones).
*   **Navegação por Abas (Menu Inferior Fixo):** A tela do aplicativo terá uma barra de navegação persistente na parte inferior da tela, contendo:
    1.  `Cardápio`: Área pública que lista os produtos do banco dinamicamente. É a tela inicial do sistema, visível para qualquer cliente ou visitante sem necessidade de login. O conteúdo rola por trás do menu fixo.
    2.  `Entrar`: Tela de login tradicional por e-mail e senha usando o Supabase Auth (exclusivo para funcionários/gerentes nesta fase).
    3.  `Painel Interno`: Área protegida (acessível apenas após login). Dentro desta área, haverá sub-abas para:
        *   **Módulo PDV (Novo Pedido Manual):** Onde a operação acontece.
        *   **Módulo Cozinha (Gerenciador de Pedidos):** Painel em tempo real de controle de status.
        *   **Módulo Configurações (Admin):** Onde o dono altera preços, gerencia itens, adicionais pagos, categorias e taxas de bairros.
*   **Diretriz de Feedback Instantâneo (UX Reativa):** O sistema nunca deve dar a impressão de travado ou inerte ("cliquei e não aconteceu nada"). 
    *   Todos os botões clicáveis devem possuir estados visuais ativos imediatos (ex: `active:scale-95 transition-transform` ou mudanças de opacidade ao toque).
    *   Sempre que houver uma requisição assíncrona (buscar telefone no banco, consultar CEP na API ViaCEP, submeter pedido para o Supabase), o botão correspondente deve exibir um indicador de carregamento (*spinner/loading*) e ser **desativado temporariamente** para impedir múltiplos cliques acidentais.
    *   Ao transicionar de abas ou concluir um pedido, garanta animações sutis ou mensagens de sucesso (*toasts* temporários na tela) para confirmar a ação imediatamente ao usuário.

---

## 2. REGRAS DE NEGÓCIO E REQUISITOS DO SISTEMA

### A) Controle de Acessos e Usuários Avulsos
*   O sistema gerencia perfis de usuários na tabela `profiles`, prevendo 3 níveis de acesso através da role: `admin`, `atendente` e `cliente`.
*   **A Chave do Cliente é o Telefone:** No módulo de pedidos manuais, o atendente digita o telefone do cliente. Se o cliente já tiver registro, o sistema puxa os dados. Se for um cliente novo, o atendente preenche o Nome e Endereço ali na hora, gerando um registro automático com a flag `is_registrado = false` (indicando que é um cliente físico de balcão, sem conta web criada ainda).

### B) Logística de Entrega Dinâmica por Bairro e CEP
*   Ao digitar o endereço do cliente no pedido manual, o atendente informará o CEP. O sistema fará uma requisição HTTP para a API pública do `ViaCEP` para capturar automaticamente o nome do **Bairro**.
*   O sistema consultará a tabela `taxas_entrega` buscando por aquele bairro:
    *   *Caso o bairro já possua taxa cadastrada:* O valor é aplicado automaticamente ao total do carrinho.
    *   *Caso o bairro NÃO possua taxa:* O sistema abrirá um campo para o atendente definir o valor da taxa de entrega daquele bairro manualmente na hora. Ao finalizar o pedido, esse novo valor de taxa **deve ser salvo permanentemente no banco**, automatizando as próximas entregas para aquele mesmo bairro.

### C) Cardápio, Adicionais e Observações
*   **Itens Principais:** Lanches, Bebidas e Porções possuem preço base fixo e gerenciável pelo painel administrativo de forma simples.
*   **Acréscimos Pagos (Adicionais):** Itens que envolvem dinheiro (ex: Bacon extra, Queijo duplo) devem ter um componente ou modal de seleção rápida na montagem do pedido. O valor desses adicionais deve ser somado dinamicamente ao valor do item principal e salvo de forma estruturada.
*   **Remoções e Alterações (Texto Livre):** Para agilizar a operação na correria do balcão, remoções de ingredientes (ex: "sem cebola, sem tomate") não devem ser selecionadas via botões. O atendente terá um campo de texto aberto de "Observações" por item para digitar essas especificações livremente.

### D) Fechamento e Preparação para Impressão Térmica
*   O pedido não possui transação financeira online (o cliente/atendente seleciona se o pagamento será via Pix, Dinheiro ou Cartão na Entrega).
*   Ao salvar o pedido com sucesso, o sistema deve gerar e exibir na tela uma string formatada em texto puro no padrão universal **ESC/POS** (com separadores de linha, espaçamentos e tabulações) simulando o cupom que será enviado via Bluetooth para uma impressora térmica de 58mm/80mm na cozinha.

---

## 3. ARQUITETURA DO BANCO DE DADOS (SQL SUPABASE)

Gere o script SQL para rodar no SQL Editor do Supabase contendo a seguinte estrutura relacional. Inclua a criação de tipos ENUM, chaves primárias/estrangeiras, índices de performance e habilitação de recursos Realtime para a tabela de pedidos:

1.  **`profiles`:** id (uuid, fk auth.users), nome (text), telefone (text, único, indexado), endereco_padrao (text), bairro (text), role (enum: admin, atendente, cliente), is_registrado (boolean, default false), criado_em (timestamp).
2.  **`produtos`:** id (serial), nome (text), preco_base (numeric), categoria (enum: 'Lanches', 'Bebidas', 'Porcoes'), ativo (boolean, default true).
3.  **`adicionais`:** id (serial), nome (text), preco (numeric), ativo (boolean, default true).
4.  **`taxas_entrega`:** bairro (text, primary key), valor_taxa (numeric), atualizado_em (timestamp).
5.  **`pedidos`:** id (serial), cliente_id (fk profiles), tipo_origem (default 'MANUAL'), tipo_entrega (enum: ENTREGA, RETIRADA), status (enum: PENDENTE, EM_PREPARACAO, SAIU_PARA_ENTREGA, PRONTO_PARA_RETIRADA, CONCLUIDO, CANCELADO), taxa_entrega (numeric), valor_total (numeric), forma_pagamento (text), criado_em (timestamp).
6.  **`itens_pedido`:** id (serial), pedido_id (fk pedidos), produto_id (fk produtos), quantidade (integer), preco_unitario (numeric - preço base do item no momento da compra), adicionais_selecionados (jsonb - array estruturado com os IDs, nomes e preços dos adicionais escolhidos para somar ao total), observacoes (text - campo aberto para digitação de remoções como "sem cebola").

---

## 4. CÓDIGO FONTE REQUERIDO

Não simplifique, abrevie ou resuma as linhas de código com comentários placeholder. Forneça a implementação completa e robusta:

1.  **Script SQL:** Todo o banco de dados documentado com a criação das tabelas e comandos de habilitação Realtime.
2.  **HTML/JS (Interface do App):** O layout completo da aplicação mobile-first usando Tailwind CSS, com a barra de navegação inferior funcional fazendo o chaveamento limpo das abas e sub-abas. Garanta animações visuais e estados de clique/carregamento imediatos em todos os elementos interativos.
3.  **Funções Core de Integração do Supabase (`app.js`):**
    *   Lógica de Login do funcionário (`supabase.auth.signInWithPassword`).
    *   Lógica do Módulo PDV: Input de Telefone (com busca em tempo real no banco e feedback visual de loading), Input de CEP (com integração com a API ViaCEP e checagem/salvamento dinâmico da nova taxa de bairro se ela não existir na tabela `taxas_entrega`).
    *   Lógica de Inserção do Pedido (Salvando de forma transacional em `pedidos` e `itens_pedido`, bloqueando o botão de envio durante o processamento).
    *   **Listener Realtime:** Configuração do canal do Supabase para escutar a tabela `pedidos` e atualizar a lista do Módulo Cozinha instantaneamente na tela sem recarregar a página.
4.  **Gerador de Cupom:** A função em JavaScript que recebe o objeto do pedido finalizado e retorna a string estruturada em texto puro formatado para impressora térmica ESC/POS de balcão.