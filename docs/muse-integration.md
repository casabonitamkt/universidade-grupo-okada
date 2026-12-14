# Integração Muse → CRM Master

Contrato da versão `1.0`, preparado em 12/12/2026. Este documento descreve o código desta integração; não comprova, por si só, que uma publicação ou configuração de produção já foi concluída.

## 1. O que a integração faz

A Muse envia a qualificação de um contato ao CRM. O servidor valida a credencial, os campos, a identidade externa e a consultora, grava o lead e seu resumo no Supabase e devolve o identificador do lead e de sua responsável. Uma foto pode ser enviada antes e vinculada ao lead pelo `upload_id`.

O lead aparece com origem Muse no CRM. A consulta da qualificação e das fotos usa a sessão humana da consultora responsável ou de um dos dois diretores autorizados no Master. O token de envio da Muse não concede acesso de leitura a esses dados.

Esta versão aceita a loja `casa_bonita` e as quatro pessoas da tabela de roteamento. Outra loja, inclusive Móveis Modernos, exige configuração e validação próprias antes de ser aceita pela API.

O envio deste evento **não envia mensagem ao cliente**, não abre uma conversa na Meta e não sincroniza o histórico do WhatsApp ou Instagram. A Muse continua responsável pelo pré-atendimento nos seus próprios canais; o CRM recebe a qualificação para atendimento humano. Os controles de envio e Copiloto desses registros não disparam mensagens por esta integração.

## 2. Endereços e credenciais

Base configurada para esta instalação:

```text
https://universidade-grupo-okada.vercel.app
```

| Operação | Método e caminho | Credencial |
| --- | --- | --- |
| Criar ou atualizar a qualificação | `POST /api/muse-leads` | Bearer exclusivo da Muse |
| Enviar uma foto privada | `POST /api/muse-upload` | Bearer exclusivo da Muse |
| Consultar a qualificação no CRM | `GET /api/muse-leads?lead_id=<UUID>` | Access token da sessão humana Supabase |
| Consultar os bytes de uma foto | `GET /api/muse-photo?upload_id=<UUID>` | Access token da sessão humana Supabase |

Nas duas operações de envio:

```http
Authorization: Bearer <TOKEN_EXCLUSIVO_DA_MUSE>
```

A Muse deve guardar o token em seu gerenciador de segredos e fazer a chamada pelo seu servidor. Não inserir o token no HTML, no JavaScript público, em parâmetros da URL ou no repositório. A Muse não recebe a chave `service_role` do Supabase.

### Configuração do servidor

| Variável no servidor | Conteúdo |
| --- | --- |
| `SUPABASE_URL` | `https://mjtphztvjnfjlhtxtwjz.supabase.co` |
| `SUPABASE_SERVICE_ROLE_KEY` | Chave de serviço do projeto, somente no servidor |
| `MUSE_API_TOKEN_SHA256` | SHA-256 hexadecimal, 64 caracteres minúsculos, do token exclusivo |

O token deve ter pelo menos 32 bytes de entropia criptográfica. O servidor guarda seu hash e compara hashes de tamanho fixo com `timingSafeEqual`. Enviar o hash no lugar do token não autentica a Muse.

Para calcular o hash de um token já carregado em `MUSE_TOKEN`, sem imprimir o token:

```bash
node -e 'if (!process.env.MUSE_TOKEN) throw new Error("MUSE_TOKEN ausente"); console.log(require("node:crypto").createHash("sha256").update(process.env.MUSE_TOKEN).digest("hex"))'
```

Trocar a credencial exige atualizar o segredo da Muse e o hash na configuração do servidor, publicando a configuração correspondente. Há uma credencial de integração ativa por vez. Configuração ausente ou URL de projeto inesperada faz a API responder `503`.

O banco precisa da migration `supabase/migrations/20261212052604_muse_lead_integration.sql`. Ela cria as tabelas auxiliares, a função transacional e o bucket privado. A API não cria buckets durante uma requisição.

## 3. `POST /api/muse-leads`

### Cabeçalhos obrigatórios

```http
Authorization: Bearer <TOKEN_EXCLUSIVO_DA_MUSE>
Content-Type: application/json
Idempotency-Key: <MESMO_VALOR_DE_external_event_id>
```

O corpo completo tem limite de **32 KiB (32.768 bytes)**. Enviar JSON em UTF-8. O servidor não aceita corpo comprimido com `Content-Encoding: gzip` ou campos desconhecidos.

### Exemplo de lead totalmente fictício

```json
{
  "schema_version": "1.0",
  "external_event_id": "test-muse-casa-bonita-20261212-001",
  "is_test": true,
  "channel": "instagram",
  "channel_account_id": "test-conta-muse",
  "external_contact_id": "test-contato-ficticio-001",
  "external_conversation_id": "test-conversa-ficticia-001",
  "contact": {
    "name": "[TESTE MUSE] Cliente fictício",
    "phone": null,
    "city": "Umuarama",
    "state": "PR"
  },
  "qualification": {
    "product_interest": "Sofá de demonstração",
    "room": "Sala fictícia",
    "summary": "Teste técnico da integração. Contato e ambiente fictícios, sem cliente real e sem envio de mensagens.",
    "budget_range": "Valor fictício, sem proposta comercial",
    "purchase_timing": "Sem intenção real de compra",
    "architect_involved": false
  },
  "routing": {
    "store_id": "casa_bonita",
    "consultant": "aline"
  },
  "handoff": {
    "status": "ready_for_human"
  },
  "attachments": []
}
```

### Campos e limites

| Campo | Regra |
| --- | --- |
| `schema_version` | Obrigatório. String exata `"1.0"`. |
| `external_event_id` | Obrigatório. De 1 a 160 caracteres. Começa com letra ou número; os demais podem ser letras, números, `_`, `.`, `:`, `/` e `-`. Deve coincidir com `Idempotency-Key`. |
| `is_test` | Booleano opcional, padrão `false`. Para qualquer demonstração, usar `true`. |
| `channel` | Obrigatório: `"whatsapp"` ou `"instagram"`. Indica de onde veio o pré-atendimento. |
| `channel_account_id` | Obrigatório, até 160 caracteres. Identifica de forma estável a conta do canal. |
| `external_contact_id` | Obrigatório, até 200 caracteres. Identifica de forma estável o contato dentro daquela conta. |
| `external_conversation_id` | Opcional ou `null`, até 200 caracteres. Identifica a conversa. |
| `contact` | Objeto obrigatório. |
| `contact.name` | Obrigatório, de 1 a 160 caracteres após remover espaços das pontas. |
| `contact.phone` | String opcional ou `null`. Quando informado, deve resultar em 10 a 15 dígitos. A API remove `+`, espaços, parênteses, pontos e hífens. Para contato real, enviar DDI e DDD. Em testes, deve ser `null` ou ausente. |
| `contact.city` | Opcional ou `null`, até 160 caracteres. |
| `contact.state` | Opcional ou `null`, duas letras. A API converte para maiúsculas. |
| `qualification` | Objeto obrigatório. |
| `qualification.product_interest` | Opcional ou `null`, até 500 caracteres. |
| `qualification.room` | Opcional ou `null`, até 160 caracteres. |
| `qualification.summary` | Obrigatório, de 1 a 5.000 caracteres. Deve conter o resumo útil para a consultora. |
| `qualification.budget_range` | Opcional ou `null`, até 160 caracteres. |
| `qualification.purchase_timing` | Opcional ou `null`, até 160 caracteres. |
| `qualification.architect_involved` | Booleano ou `null`; não usar strings como `"sim"`. |
| `routing` | Objeto obrigatório. |
| `routing.store_id` | Obrigatório: `"casa_bonita"`. |
| `routing.consultant` | Opcional ou `null`. Um dos quatro aliases abaixo. Ausente, permite rodízio. |
| `routing.requested_consultant_id` | Opcional ou `null`. Um dos quatro UUIDs abaixo. Se enviado junto com alias, ambos devem apontar para a mesma pessoa. |
| `handoff` | Opcional; quando informado, deve ser objeto com `status: "ready_for_human"`. Esse também é o padrão. |
| `attachments` | Opcional; padrão `[]`. Até 5 objetos por requisição, cada um contendo somente `upload_id`, um UUID retornado por upload confirmado. UUIDs repetidos são rejeitados. |

Os três identificadores de conta, contato e conversa começam com letra ou número e aceitam apenas letras, números, `_`, `:`, `@`, `.`, `/` e `-`. Textos são normalizados em Unicode NFC e têm espaços das pontas removidos. Campos opcionais vazios passam a `null`. Caracteres de controle inválidos são rejeitados.

Cidade, produto e ambiente devem ser enviados sempre que a Muse os tiver apurado; a API permite ausência quando a informação ainda não foi obtida. Orçamento, prazo e participação de arquiteto são armazenados no objeto de qualificação; o painel mínimo exibe canal, cidade, produto, ambiente, resumo e fotos. Coloque no resumo qualquer informação adicional que precise ficar visível imediatamente à consultora.

### Regras específicas de teste

Com `is_test: true`, o telefone fica sem valor e `external_event_id`, `channel_account_id`, `external_contact_id` e, se presente, `external_conversation_id` começam com `test-`. O banco acrescenta o prefixo `[TESTE MUSE]` ao nome caso ele não esteja presente. Use uma identidade fictícia nova para uma nova demonstração, preservando a identidade quando estiver testando a atualização do mesmo lead.

Quando todos esses identificadores começam com `test-`, a API exige `is_test: true`. Com a marcação ausente ou falsa, o retorno é HTTP `422` com `invalid_test_contact` e `field: is_test` antes de registrar o lead.

O lead de teste é persistido e pode ser conferido na carteira. Seu rodízio é separado do rodízio de clientes reais. Não usar número de um cliente, de um funcionário ou um número aleatório como telefone de teste.

### Resposta de criação: HTTP `201`

Exemplo ilustrativo; use os UUIDs devolvidos pela sua requisição:

```json
{
  "lead_id": "b2a03fa1-aac1-45a1-9d9d-03f096c47efa",
  "owner_consultant_id": "b3ccd23e-905b-49fa-b9f2-a8679f031a58",
  "consultant": "aline",
  "consultant_name": "Aline",
  "store_id": "casa_bonita",
  "status": "assigned",
  "event_id": "test-muse-casa-bonita-20261212-001",
  "duplicate": false,
  "created": true,
  "is_test": true
}
```

`consultant_name` vem do perfil cadastrado e pode conter o nome completo. Uma atualização retorna `200`, `created: false` e `duplicate: false`. Uma repetição idempotente retorna `200`, `created: false` e `duplicate: true`.

## 4. Idempotência, identidade e atualização

`Idempotency-Key` e `external_event_id` identificam um evento, não apenas um cliente. A Muse deve gerar e guardar o ID antes de enviar, para poder repetir exatamente a mesma operação quando perder a resposta HTTP.

| Situação | Resultado |
| --- | --- |
| Mesmo evento e mesmo conteúdo normalizado | Retorna o comprovante do evento já gravado; não duplica o lead. |
| Mesmo evento e conteúdo diferente | `409 idempotency_conflict`; não altera o registro. |
| Novo evento e nova identidade de contato | Cria um lead, com responsável validado. |
| Novo evento e mesma identidade de contato | Atualiza a qualificação existente e preserva o responsável e a etapa comercial. |
| Novo evento exige outra responsável para contato existente | `409 assignment_conflict`; não reatribui a carteira. |
| Outra identidade Muse já usa o mesmo telefone | `409 contact_phone_conflict`; não funde clientes automaticamente. |

A identidade usada para localizar o lead é o conjunto `store_id + channel + channel_account_id + external_contact_id + is_test`. O número da conversa não faz parte desse conjunto. Contatos de canais ou contas diferentes não são fundidos automaticamente. A unicidade de telefone vale para leads de origem Muse; registros anteriores de outras origens não são convertidos por esse fluxo.

O hash do evento usa o corpo normalizado e uma representação canônica. Trocar a ordem das chaves JSON ou a ordem dos anexos não cria outro conteúdo. Alterar resumo, rota ou anexos requer um novo evento.

Uma atualização é um novo retrato completo da qualificação: envie novamente nome, cidade, produto, ambiente e resumo que devem permanecer. Campos opcionais de qualificação omitidos podem ficar `null`. O telefone existente é preservado quando a atualização não traz telefone; o identificador de conversa existente também é preservado quando não informado. Anexos enviados são vinculados ao mesmo lead; omitir anexos não apaga os anteriores.

Gravação do lead, qualificação, vínculo dos anexos, atribuição e comprovante do evento ocorre em uma transação. Erro de validação ou conflito desfaz a operação. Eventos concorrentes da mesma identidade são serializados no banco. Se houver timeout, repetir o mesmo evento e o mesmo corpo permite recuperar uma operação que tenha sido concluída.

## 5. Roteamento e carteira

| Pessoa | `routing.consultant` | `routing.requested_consultant_id` |
| --- | --- | --- |
| Aline | `aline` | `b3ccd23e-905b-49fa-b9f2-a8679f031a58` |
| Juliana | `juliana` | `26a3b44c-39ad-44c7-a053-4a22043f9ece` |
| Grasiele | `grasiele` | `af95dee3-e9fe-44d3-b599-ce6a771992fe` |
| Thiago | `thiago` | `c6e732c0-30d8-4d70-85b1-573a853f71e8` |

Usar somente o alias é suficiente. O banco verifica novamente se a pessoa está ativa na lista da integração, continua com papel `consultant` e pertence à loja `Casa Bonita Móveis`. Não basta enviar qualquer UUID válido. Conta fora dessas condições resulta em `422 consultant_unavailable`.

Para rodízio, enviar apenas:

```json
{"routing":{"store_id":"casa_bonita"}}
```

Após a migração de rodízio, novos contatos seguem Aline → Juliana → Grasiele. O banco escolhe entre pessoas ativas com `round_robin_enabled`, a partir do cursor anterior. Thiago continua habilitado para atribuição explícita. Uma atribuição explícita não consome posição do rodízio. Atualizações de contatos existentes conservam o responsável. Testes e clientes reais têm cursores separados. Sem pessoas elegíveis, a API retorna `422 consultant_unavailable`.

Esta API não é um comando de reatribuição de carteira. Uma mudança de responsável exige o fluxo administrativo apropriado; tentar forçá-la mediante outro evento Muse produz conflito.

## 6. `POST /api/muse-upload`

Enviar o arquivo **diretamente no corpo binário**, antes de enviar o lead. Não usar `multipart/form-data`, JSON, base64 no corpo ou URL externa da imagem.

```http
Authorization: Bearer <TOKEN_EXCLUSIVO_DA_MUSE>
Content-Type: image/png
X-File-Name: ambiente-ficticio.png
```

| Regra | Valor |
| --- | --- |
| Tipos aceitos | `image/jpeg`, `image/png`, `image/webp` |
| Tamanho de cada arquivo | De 1 byte a **3 MiB (3.145.728 bytes)**; assinatura compatível é obrigatória |
| Nome opcional | Cabeçalho `X-File-Name`, até 120 caracteres, sem controles; o servidor normaliza o nome |
| Armazenamento | Bucket privado `crm-muse-photos`, caminho aleatório por UUID |
| Prazo para vincular upload ainda sem lead | **24 horas**, conforme `expires_at` |
| Identificador para o lead | `upload_id` de uma resposta HTTP `201` |

O servidor verifica MIME, assinatura do formato e tamanho efetivamente recebido, sem confiar somente em `Content-Length`. A verificação de assinatura não é uma análise visual do ambiente nem um antivírus.

Exemplo de resposta `201`:

```json
{
  "upload_id": "c2a03fa1-aac1-45a1-9d9d-03f096c47efa",
  "filename": "ambiente-ficticio.png",
  "mime_type": "image/png",
  "byte_size": 69,
  "expires_at": "2026-12-13T12:00:00.000Z"
}
```

Vincular no evento do lead:

```json
{"attachments":[{"upload_id":"c2a03fa1-aac1-45a1-9d9d-03f096c47efa"}]}
```

Cada upload só pode pertencer a um lead. Um upload já vinculado ao mesmo lead pode reaparecer em uma atualização. O prazo de 24 horas impede a primeira vinculação de um upload antigo; uma foto já vinculada continua privada e disponível ao seu lead depois desse prazo.

**Não existe limpeza automática nesta versão.** Metadados e objetos sem vínculo podem permanecer armazenados após o prazo. Uma futura rotina administrativa pode removê-los depois de verificar vínculo e estado. Não presumir que `expires_at` apaga o objeto.

### Falha ou timeout no upload

O servidor reserva uma linha `pending`, grava os bytes no Storage e só confirma `201` depois de verificar a linha `ready`. Se a gravação ou confirmação ficar incerta, pode devolver:

```json
{
  "error": "upload_not_confirmed",
  "upload_id": "c2a03fa1-aac1-45a1-9d9d-03f096c47efa",
  "retry": "upload_again"
}
```

Nesse erro `503`, o UUID serve para diagnóstico. **Não anexá-lo ao lead.** Repetir o upload e usar somente o UUID de uma resposta `201`. O endpoint de upload não tem idempotência: repetir pode criar outro objeto. O servidor mantém o registro rastreável e não apaga cegamente um objeto cuja gravação possa ter sido concluída.

## 7. Consultas privadas do CRM

As consultas exigem `Authorization: Bearer <ACCESS_TOKEN_DA_SESSAO_HUMANA>`. O servidor verifica o usuário no Supabase Auth. Para o lead solicitado, autoriza sua responsável atual ou um dos dois IDs de diretores previstos no backend, desde que o perfil continue com papel `admin`. Um administrador genérico fora dessa lista não recebe acesso por estas rotas.

`GET /api/muse-leads?lead_id=<UUID>` devolve os campos de qualificação visíveis e os metadados dos anexos: `upload_id`, `filename`, `mime_type` e `byte_size`. Não devolve o caminho interno de Storage, chave de serviço ou URL pública. A lista de anexos é limitada aos 20 primeiros em ordem de criação.

`GET /api/muse-photo?upload_id=<UUID>` devolve os bytes da imagem, após verificar vínculo com o lead, autorização, tamanho e SHA-256. Não devolve URL assinada ou redirecionamento. Responde com `Cache-Control: private, no-store`, tipo de imagem validado e `X-Content-Type-Options: nosniff`.

Ausência de sessão válida resulta em `401`. Lead ou foto inexistente, sem vínculo, de outra origem ou fora da carteira autorizada resulta em `404`, sem confirmar sua existência. Sessão de outra consultora não permite baixar o objeto por este endpoint. O bucket privado não possui uma policy pública de leitura.

## 8. Teste com `curl`, sem cliente real

Os exemplos abaixo são para Bash com Node.js e `curl`. Executá-los somente quando a publicação, variáveis e migration tiverem sido concluídas. O teste persiste um lead fictício na carteira da Aline e, se a etapa opcional de upload for utilizada, uma imagem sintética de 1×1 pixel.

### Preparar variável de segredo e payload

```bash
export MUSE_BASE_URL="https://universidade-grupo-okada.vercel.app"
read -rsp "Token exclusivo da Muse: " MUSE_TOKEN
printf '\n'
export MUSE_TOKEN
export MUSE_LEAD_FILE="./muse-lead-ficticio.json"

cat > "$MUSE_LEAD_FILE" <<'JSON'
{
  "schema_version": "1.0",
  "external_event_id": "test-muse-casa-bonita-20261212-001",
  "is_test": true,
  "channel": "instagram",
  "channel_account_id": "test-conta-muse",
  "external_contact_id": "test-contato-ficticio-001",
  "external_conversation_id": "test-conversa-ficticia-001",
  "contact": {
    "name": "[TESTE MUSE] Cliente fictício",
    "phone": null,
    "city": "Umuarama",
    "state": "PR"
  },
  "qualification": {
    "product_interest": "Sofá de demonstração",
    "room": "Sala fictícia",
    "summary": "Teste técnico, sem cliente real e sem envio de mensagens."
  },
  "routing": {"store_id": "casa_bonita", "consultant": "aline"},
  "handoff": {"status": "ready_for_human"},
  "attachments": []
}
JSON
```

Antes de uma nova demonstração independente, altere os IDs fictícios do arquivo. Para testar repetição idempotente, mantenha o arquivo exatamente igual. O `Idempotency-Key` do comando abaixo é extraído do próprio arquivo.

### Opcional: enviar e anexar uma imagem sintética

Fazer esta etapa **antes da primeira requisição do lead**, para que o evento já tenha seu conteúdo definitivo. Para testar a inclusão de foto em um lead já recebido, gere outro `external_event_id` e preserve os IDs da conta e do contato.

```bash
export MUSE_PHOTO_FILE="./ambiente-ficticio.png"
export MUSE_UPLOAD_RESULT="./muse-upload-resposta.json"

node -e 'require("node:fs").writeFileSync(process.env.MUSE_PHOTO_FILE, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMQ0bABAADMAHm9FcOvAAAAAElFTkSuQmCC", "base64"))'

curl --fail-with-body --silent --show-error \
  --request POST "$MUSE_BASE_URL/api/muse-upload" \
  --header "Authorization: Bearer $MUSE_TOKEN" \
  --header "Content-Type: image/png" \
  --header "X-File-Name: ambiente-ficticio.png" \
  --data-binary "@$MUSE_PHOTO_FILE" \
  --output "$MUSE_UPLOAD_RESULT" \
  --write-out 'HTTP %{http_code}\n'
```

Somente após confirmar `HTTP 201`, acrescentar o UUID ao payload:

```bash
node <<'JS'
const fs = require('node:fs');
const upload = JSON.parse(fs.readFileSync(process.env.MUSE_UPLOAD_RESULT, 'utf8'));
if (upload.error || !upload.upload_id || !upload.expires_at) {
  throw new Error('Upload sem confirmação; não anexar');
}
const file = process.env.MUSE_LEAD_FILE;
const lead = JSON.parse(fs.readFileSync(file, 'utf8'));
lead.attachments = [{ upload_id: upload.upload_id }];
fs.writeFileSync(file, JSON.stringify(lead, null, 2) + '\n');
JS
```

### Enviar o lead

```bash
MUSE_EVENT_ID="$(node -e 'const fs=require("node:fs"); console.log(JSON.parse(fs.readFileSync(process.env.MUSE_LEAD_FILE,"utf8")).external_event_id)')"

curl --fail-with-body --silent --show-error \
  --request POST "$MUSE_BASE_URL/api/muse-leads" \
  --header "Authorization: Bearer $MUSE_TOKEN" \
  --header "Content-Type: application/json" \
  --header "Idempotency-Key: $MUSE_EVENT_ID" \
  --data-binary "@$MUSE_LEAD_FILE" \
  --output ./muse-lead-resposta.json \
  --write-out 'HTTP %{http_code}\n'

cat ./muse-lead-resposta.json
```

Na primeira execução, esperar `201`, `created: true`, `is_test: true` e `consultant: "aline"`. Repetir somente o comando de envio do lead com o mesmo arquivo deve produzir `200`, o mesmo `lead_id` e `duplicate: true`. Não repetir o upload nesse teste de idempotência.

No CRM Master, localizar `[TESTE MUSE] Cliente fictício`, conferir a responsável, cidade, produto, ambiente, resumo e a foto privada, se adicionada. A consultora responsável também pode consultar pela própria sessão. O teste não exige conexão com WhatsApp, Instagram nem disparo de mensagem.

## 9. Respostas de erro e tratamento

Formato usual:

```json
{"error":"invalid_field","field":"contact.state"}
```

O campo `field` aparece somente quando ajuda a localizar a falha. O erro `upload_not_confirmed` tem os campos extras descritos na seção de upload.

| HTTP | Códigos principais | Ação da Muse |
| --- | --- | --- |
| `400` | `invalid_json`, `invalid_lead_id`, `invalid_upload_id` | Corrigir JSON ou identificador antes de reenviar. |
| `401` | `authentication_required` | Conferir a credencial apropriada; o token Muse não é sessão humana. |
| `404` | `lead_not_found`, `photo_not_found` | Conferir identidade e autorização; não tentar outra carteira. |
| `405` | `method_not_allowed` | Usar o método documentado. |
| `409` | `idempotency_conflict`, `assignment_conflict`, `contact_phone_conflict`, `upload_already_assigned` | Tratar o conflito; não mudar IDs para contornar uma colisão de cliente ou carteira. |
| `413` | `payload_too_large`, `invalid_photo_size`, `photo_too_large` | Reduzir o corpo ou a imagem. |
| `415` | `json_required`, `unsupported_image_type`, `content_encoding_not_supported` | Corrigir tipo de conteúdo ou codificação. |
| `422` | `invalid_schema_version`, `invalid_idempotency_key`, `event_id_mismatch`, `required_field`, `invalid_field`, `unknown_field`, `invalid_phone`, `invalid_channel`, `invalid_handoff`, `invalid_routing`, `invalid_attachments`, `invalid_test_contact`, `invalid_filename`, `invalid_image_signature`, `invalid_photo_size`, `consultant_unavailable`, `upload_unavailable`, `invalid_payload`, `invalid_contact`, `invalid_qualification` | Corrigir os dados; arquivo vazio usa `invalid_photo_size`. Upload expirado, ausente ou não confirmado exige novo upload. |
| `503` | `integration_not_configured`, `temporarily_unavailable`, `upload_not_confirmed`, `photo_temporarily_unavailable`, `photo_integrity_error` | Aguardar/corrigir configuração e tentar novamente conforme a operação. Não presumir sucesso. |

Para instabilidade ou timeout na criação do lead, repetir o mesmo evento e corpo, com espera progressiva entre tentativas. Para upload não confirmado, enviar novamente o arquivo e obter outro `upload_id` confirmado. Não gerar um novo evento apenas porque houve timeout do POST de lead: o evento anterior pode ter sido gravado.

## 10. Implementação e verificação local

| Arquivo ou objeto | Responsabilidade |
| --- | --- |
| `api/muse-leads.js` | Ingestão Muse e leitura humana de qualificação |
| `api/muse-upload.js` | Reserva, gravação privada e confirmação do upload |
| `api/muse-photo.js` | Autorização por carteira e retorno privado da foto |
| `lib/muse-integration.cjs` | Autenticação, validação, limites, hash e chamadas ao Supabase |
| `public.crm_pilot_leads` | Lead de origem `muse`, responsável e etapa |
| `public.crm_muse_lead_details` | Identidade externa e qualificação |
| `public.crm_muse_events` | Comprovantes de idempotência |
| `public.crm_muse_uploads` | Metadados, estado e vínculo de fotos |
| `public.crm_muse_consultants` | Lista de responsáveis habilitados e elegibilidade para atribuição automática |
| `public.crm_muse_routing_state` | Cursores de rodízio, separados por teste/real |
| `public.crm_muse_ingest` | Transação de ingestão, acessível somente pelo serviço |

As tabelas auxiliares têm RLS e não concedem acesso direto a `anon` ou `authenticated`; o servidor usa a chave de serviço somente após suas verificações de autenticação e autorização.

Executar os testes locais de contrato e segurança:

```bash
node --test tests/muse-integration.test.cjs
```

Esses testes usam credenciais fictícias e `fetch` simulado. Cobrem autenticação, limites, validação, idempotência, conflitos, privacidade por carteira, fotos privadas, integridade e falhas ambíguas no upload. Não chamam Supabase, Vercel, WhatsApp ou Instagram reais. Testes unitários não substituem a aplicação da migration e a confirmação do fluxo publicado com um lead fictício.
