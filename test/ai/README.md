# Avaliação da IA

- `fixtures/demands.json`: 24 demandas fictícias com o resultado esperado de cada uma. O gabarito é uma proposta e falta conferência humana.
- `GABARITO.md`: os mesmos casos em texto corrido, para o PO conferir. Depois de mudar o JSON, rode `npm run ai:review` para gerar o arquivo de novo.
- Os casos com `set: "reservado"` (um terço) não são usados para ajustar prompt. Servem para medir se o ajuste feito nos outros vale para casos novos.
