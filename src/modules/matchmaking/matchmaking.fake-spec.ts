/** Para os testes dos services. Métodos simples resistem ao reset. */
export const fakeSeats = () => ({
  track: () => Promise.resolve(() => Promise.resolve()),
});

export const fakeMatchQueue = () => ({
  courseChanged: jest.fn(),
  teacherJoined: jest.fn(),
  teachersLeft: jest.fn(),
  refillCourse: jest.fn(),
  eraseTeacher: jest.fn(),
  erasePartner: jest.fn(),
  wake: jest.fn(),
});
