import { Injectable } from '@nestjs/common';

/**
 * Até quando o provedor não deve ser chamado por causa do limite. A cota é da
 * chave, então a pausa vale para todas as filas do processo, não só para a que
 * levou o erro.
 */
@Injectable()
export class AiQuota {
  private resetAt = 0;

  /** Horário, em ms desde a época, a partir do qual o provedor volta a ser chamado. */
  get resetAtMs(): number {
    return this.resetAt;
  }

  /** Só alonga a pausa: um prazo menor que o atual não a encurta. */
  pauseUntil(ms: number): void {
    this.resetAt = Math.max(this.resetAt, ms);
  }
}
