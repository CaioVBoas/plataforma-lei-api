# Avaliação da IA

- `fixtures/demands.json`: 24 demandas fictícias com o resultado esperado de cada uma. O gabarito é uma proposta e falta conferência humana.
- `GABARITO.md`: os mesmos casos em texto corrido, para o PO conferir. Depois de mudar o JSON, rode `npm run ai:review` para gerar o arquivo de novo.
- Os casos com `set: "reservado"` (um terço) não são usados para ajustar prompt. Servem para medir se o ajuste feito nos outros vale para casos novos.

## Medir a triagem

Precisa de `AI_PROVIDER=gemini` e `GEMINI_API_KEY`; não precisa de banco. Cada caso usa duas ou três chamadas, e a cota gratuita faz a rodada parar e esperar.

```bash
npm run ai:eval                          # conjunto de ajuste
npm run ai:eval -- --only D01,D12        # só alguns casos
npm run ai:eval -- --set reservado       # uma vez por versão do prompt
npm run ai:eval -- --compare             # tabela das rodadas salvas
```

- O resultado vai para `runs/`, fora do git, e é salvo a cada caso. Só compare rodadas com todos os casos e sem falhas.
- Cadeira fora das duas listas do gabarito não conta como erro.
- Um segundo prompt julga se a pergunta feita busca o que o gabarito pede.
- O caso com dados pessoais está como "publicar" no gabarito. Enquanto `PERSONAL_DATA_POLICY` for `RETURN`, a decisão esperada é barrar.

## Medir o match

Mesmas variáveis da triagem, uma chamada por demanda.

```bash
npm run ai:eval:match                        # conjunto de ajuste
npm run ai:eval:match -- --only D01,D12      # só alguns casos
npm run ai:eval:match -- --set reservado     # uma vez por versão do prompt
```

- Cada cadeira do gabarito vira uma turma, com a ementa do catálogo e as competências que essa ementa nomeia. O esperado é `strong` ou `good` nas aceitáveis e `weak` nas erradas.
- Ficam de fora as demandas a barrar e as que não têm cadeira no gabarito.
- A demanda entra com o texto da organização, sem o título e as competências que a triagem escreveria. Na plataforma, a IA recebe mais informação.
- O nível não é medido: a regra é da API e tem teste próprio.
- O resultado vai para `runs/match/`.
