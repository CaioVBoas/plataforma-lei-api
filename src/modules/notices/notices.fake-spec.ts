/** Fila falsa para os testes dos services. Métodos simples resistem ao reset. */
export const fakeNotices = () => ({
  project: jest.fn(),
  questionAsked: jest.fn(),
  questionAnswered: jest.fn(),
  triageQuestion: jest.fn(),
  demandPublished: jest.fn(),
  demandReturned: jest.fn(),
  seatsOpened: jest.fn(),
  invited: jest.fn(),
});
