# Integração financeira da Global

O webhook da Hotmart registra vendas de produtos próprios vinculados a um anúncio `hotmart:<product.id>` no CRM. O valor vem da oferta na compra e a data vem da aprovação. Reenvios da mesma transação mantêm um único lançamento. Estornos e cancelamentos saem do total de vendas confirmadas. Reembolsos parciais aguardam a conferência do saldo.

## Configuração para homologação

1. Aplique as migrações `2026-12-11-gdv-financeiro.sql` e `2026-12-11-gdv-hotmart.sql` ao banco autorizado para o teste.
2. Configure `GDV_HOTMART_HOTTOK` como segredo do ambiente. Use o token fornecido pela conta da Global na Hotmart.
3. Configure o webhook Hotmart 2.0 para `/api/gdv-hotmart-webhook`. Selecione aprovação, conclusão, cancelamento, reembolso e chargeback das compras dos produtos da Global.
4. Confira no CRM Master o lançamento de um evento válido, o reenvio da mesma transação e o tratamento do estorno. Verifique no catálogo o vínculo com o produto antes de habilitar o fluxo oficial.

Itens adicionais que chegam com `parent_purchase_transaction` precisam de um vínculo próprio com a oferta. O webhook atual registra apenas o produto principal. A comissão informada no evento de compra não confirma um repasse recebido. Para lançar o recebimento automaticamente, a integração de afiliados precisa do relatório de pagamentos efetivos da conta da Global e da referência que identifique a origem do valor.

[Documentação oficial do webhook da Hotmart](https://developers.hotmart.com/docs/en/2.0.0/webhook/purchase-webhook/)
