import { escapeHtml, renderBaseLayout } from './baseLayout';

export interface NoticePayload {
  /** Título da demanda. É texto de usuário; alguns avisos não o levam. */
  title?: string;
  /** Caminho da tela no site. */
  path: string;
  reason?: string;
  projectId?: number;
  demandId?: number;
  /** Envio da demanda a que o aviso se refere. */
  submittedAt?: string;
  answerId?: number;
  invitationId?: number;
  professorId?: number;
  milestoneId?: number;
  dueAt?: string;
  step?: string;
  due?: string;
  registered?: boolean;
}

interface Copy {
  subject: string;
  body: (payload: NoticePayload) => string;
  action: string;
}

// O assunto não leva texto de usuário: o `MailService` o registra em log.
const COPY = {
  proposal_received: {
    subject: 'Chegou uma proposta para uma demanda de vocês',
    body: ({ title }) =>
      `Uma turma enviou uma proposta para a demanda "${title}". Entrem na plataforma para aceitar ou recusar.`,
    action: 'Ver a proposta',
  },
  proposal_accepted: {
    subject: 'A organização aceitou sua proposta',
    body: ({ title }) =>
      `Sua proposta para a demanda "${title}" foi aceita. Agora é combinar o trabalho com a organização e registrar no SIGAA.`,
    action: 'Abrir a proposta',
  },
  proposal_refused: {
    subject: 'A organização recusou sua proposta',
    body: ({ title }) => `Sua proposta para a demanda "${title}" foi recusada.`,
    action: 'Abrir a proposta',
  },
  withdrawn_by_organization: {
    subject: 'A organização desistiu da proposta',
    body: ({ title }) =>
      `A organização desistiu da proposta para a demanda "${title}".`,
    action: 'Abrir a proposta',
  },
  withdrawn_by_teacher: {
    subject: 'Um docente desistiu da proposta',
    body: ({ title }) =>
      `O docente desistiu da proposta para a demanda "${title}".`,
    action: 'Ver a demanda',
  },
  organization_left: {
    subject: 'A organização saiu da plataforma',
    body: ({ title }) =>
      `A organização saiu da plataforma e a sua proposta para a demanda "${title}" foi encerrada.`,
    action: 'Abrir a proposta',
  },
  organization_left_project: {
    subject: 'A organização saiu da plataforma',
    body: ({ title, registered }) =>
      registered
        ? `A organização do projeto "${title}" saiu da plataforma. O projeto continua com a sua turma. Se precisar de ajuda, fale com o L.E.I.`
        : `A organização da demanda "${title}" saiu da plataforma. O trabalho com a sua turma pode continuar. Se o projeto ainda não está no SIGAA, você decide se registra ou desiste.`,
    action: 'Abrir o projeto',
  },
  project_paused: {
    subject: 'Um projeto de vocês foi pausado',
    body: ({ title }) =>
      `O docente do projeto "${title}" saiu da plataforma, e o projeto foi pausado. A demanda voltou ao cardápio para outra turma continuar.`,
    action: 'Ver a demanda',
  },
  question_asked: {
    subject: 'Um docente fez uma pergunta sobre uma demanda de vocês',
    body: ({ title }) =>
      `Há uma pergunta nova sobre a demanda "${title}". A resposta aparece para os docentes que abrirem a demanda.`,
    action: 'Responder',
  },
  question_answered: {
    subject: 'A organização respondeu sua pergunta',
    body: ({ title }) =>
      `A organização respondeu sua pergunta sobre a demanda "${title}".`,
    action: 'Ler a resposta',
  },
  triage_question: {
    subject: 'Falta uma informação em uma demanda de vocês',
    body: ({ title }) =>
      `Antes de publicar a demanda "${title}", temos uma pergunta. Respondam na plataforma.`,
    action: 'Responder',
  },
  demand_published: {
    subject: 'A demanda de vocês foi publicada',
    body: ({ title }) =>
      `A demanda "${title}" já está no cardápio. Os docentes podem ver e enviar propostas.`,
    action: 'Ver a demanda',
  },
  demand_returned: {
    subject: 'Uma demanda de vocês precisa de ajuste',
    body: () =>
      'Uma demanda de vocês não foi publicada. Abram a demanda para ver o motivo, mudar o texto e enviar de novo.',
    action: 'Ver a demanda',
  },
  invitation: {
    subject: 'O L.E.I. indicou uma demanda para você',
    body: ({ title }) =>
      `O L.E.I. indicou a demanda "${title}" para você. Veja se ela combina com alguma turma.`,
    action: 'Ver a demanda',
  },
  automatic_invitation: {
    subject: 'Uma demanda combina com a sua turma',
    body: ({ title }) =>
      `A demanda "${title}" combina com uma turma sua. É uma sugestão automática.`,
    action: 'Ver a demanda',
  },
  seat_opened: {
    subject: 'Uma demanda que você acompanha abriu lugar',
    body: ({ title }) =>
      `A demanda "${title}" voltou ao cardápio. Se quiser, envie uma proposta.`,
    action: 'Ver a demanda',
  },
  step_overdue: {
    subject: 'Uma etapa sua está atrasada',
    body: ({ title, step, due, registered }) =>
      `A etapa "${step}" ${registered ? 'do projeto' : 'da proposta'} "${title}" venceu em ${due}. Se ela já aconteceu, marque como concluída.`,
    action: 'Abrir as etapas',
  },
} satisfies Record<string, Copy>;

export type NoticeKind = keyof typeof COPY;

const FOOTER = 'Você recebeu este e-mail porque tem conta no PLEI.';

export function renderNotice(
  kind: string,
  payload: NoticePayload,
  siteUrl: string,
): { subject: string; html: string; text: string } {
  if (!Object.hasOwn(COPY, kind)) {
    throw new Error(`Aviso de tipo desconhecido: ${kind}.`);
  }
  const { subject, body, action } = COPY[kind as NoticeKind];
  const link = `${siteUrl}${payload.path}`;
  const paragraphs = [
    body(payload),
    ...(payload.reason ? [`Motivo: ${payload.reason}`] : []),
  ];

  const bodyHtml = `${paragraphs
    .map(
      (text) =>
        `<p style="margin:0 0 16px;font-size:16px;line-height:1.5;">${escapeHtml(text)}</p>`,
    )
    .join('\n')}
<p style="margin:0 0 16px;"><a href="${escapeHtml(link)}" style="display:inline-block;padding:12px 20px;background:#db1e2f;border-radius:8px;color:#ffffff;font-weight:bold;text-decoration:none;">${action}</a></p>
<p style="margin:0;font-size:14px;line-height:1.5;color:#555555;">${FOOTER}</p>`;

  const bodyText = `${paragraphs.join('\n\n')}\n\n${action}: ${link}\n\n${FOOTER}`;

  return {
    subject,
    ...renderBaseLayout({ title: subject, bodyHtml, bodyText }),
  };
}
