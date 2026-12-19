export interface SendMailOptions {
  to: string | string[];
  subject: string;
  html: string;
  text: string;
}

/**
 * Contrato de envio de e-mail. Quem precisa enviar (códigos de verificação,
 * avisos) depende desta classe, nunca do provedor. É abstrata, e não
 * `interface`, porque o Nest precisa de um valor em tempo de execução como
 * token de injeção.
 */
export abstract class EmailSender {
  abstract send(options: SendMailOptions): Promise<void>;
}
